import { prisma } from '@/configs';
import { AdjustPurchaseInterface, CreatePaymentDto, CreatePurchaseInterface, FindPurchasesQuery } from './interfaces';
import { Conditions, Currency, InstallmentStatus, MovementType, PaymentStatus, ProductType, PurchaseStatus } from '@prisma/client';
import { BusinessError, calculatePriceWithMarkup, resolveBusinessExchangeRate, updateRecursiveRecipeCosts, convertPaymentToUsd, computeRevertedBalanceAndStatus, computeInstallmentRebuildUpdates } from '@/utils';
import { Decimal } from '@prisma/client/runtime/client';

const NON_PERISHABLE_DATE = new Date('2099-12-31');
const IVA = 0.16; // 16% de IVA
const costTolerance = new Decimal(0.0001);


export class PurchaseService {

    private parseDateOnlyStart(value: string, tzOffsetMinutes: number) {
        const [year, month, day] = value.split('-').map(Number);
        if (!year || !month || !day) return new Date(value);

        const utcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000);
        return new Date(utcMs);
    }

    private parseDateOnlyEnd(value: string, tzOffsetMinutes: number) {
        const [year, month, day] = value.split('-').map(Number);
        if (!year || !month || !day) return new Date(value);

        const utcMs = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000) - 1;
        return new Date(utcMs);
    }

    async create(businessId: number, userId: number, data: CreatePurchaseInterface) {
        try {
            // =================================================================
            // Fase 0: AUTORIDAD DE TASA (LO NUEVO)
            // =================================================================

            // Obtenemos la tasa REAL que manda el servidor
            const currentRateRecord = await resolveBusinessExchangeRate(businessId, prisma);

            // Opcional: Validación estricta "Anti-Sorpresas"
            // Si el front mandó un ID viejo, lanzamos error para que refresquen.
            if (data.exchangeRateId && data.exchangeRateId !== currentRateRecord.id) {
                return {
                    status: 409, // Conflict
                    message: 'La tasa de cambio ha variado durante la operación. Por favor recargue.',
                    data: { newRate: currentRateRecord.rate }
                };
            }

            // =================================================================
            // FASE 1: VALIDACIONES PARALELAS
            // =================================================================

            // --- RECOLECCIÓN DE IDS ÚNICOS ---
            const productIds = [...new Set(data.items.map(i => i.productId))];
            const depotIds = [...new Set(data.items.map(i => i.depotId))];
            const paymentMethodIds = [...new Set(data.payments.map(p => p.paymentMethodId))];
            const presentationIds = [...new Set(
                data.items.map(i => i.productPresentationId).filter((id): id is number => id != null)
            )];

            // --- CONSULTAS PARALELAS ---
            const [tax, supplier, products, depots, validPaymentMethods, presentations] = await Promise.all([
                prisma.tax.findUnique({ where: { id: data.taxId } }),

                prisma.supplier.findUnique({ where: { id: data.supplierId } }),

                prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, isPerishable: true, profitMargin: true, type: true, costPrice: true } }),

                prisma.depot.findMany({ where: { id: { in: depotIds } }, select: { id: true } }),

                data.payments.length > 0
                    ? prisma.paymentMethod.findMany({ where: { id: { in: paymentMethodIds } }, select: { id: true, currency: true } })
                    : Promise.resolve([]),

                presentationIds.length > 0
                    ? prisma.productPresentation.findMany({ where: { id: { in: presentationIds } }, select: { id: true, factor: true } })
                    : Promise.resolve([]),
            ]);

            // --- VALIDACIONES DE EXISTENCIA ---
            if (!tax) return { message: 'Impuesto no encontrado', status: 404, data: null };

            if (!supplier) return { message: 'Proveedor no encontrado', status: 404, data: null };

            if (!supplier.isActive) return { message: 'Proveedor inactivo', status: 400, data: null };

            if (products.length !== productIds.length) return { message: 'Uno o más productos no existen', status: 404, data: null };

            if (depots.length !== depotIds.length) return { message: 'Uno o más almacenes no existen', status: 404, data: null };

            if (presentations.length !== presentationIds.length) return { message: 'Una o más presentaciones no existen', status: 404, data: null };

            if (data.payments.length > 0 && validPaymentMethods.length !== paymentMethodIds.length) {
                return { message: 'Método de pago inválido', status: 404, data: null };
            }

            if (data.payments.length === 0 && data.condition !== 'CREDIT') {
                return { message: 'Debe registrar al menos un pago para la compra', status: 400, data: null };
            }

            const compositeProduct = products.find(p => p.type === ProductType.COMPOSITE);
            if (compositeProduct) {
                return {
                    status: 400,
                    message: `No puedes comprar/ingresar stock directo del producto compuesto "${compositeProduct.name}". Debes comprar sus ingredientes.`
                };
            }

            // Constantes convertidas a Decimal para operaciones
            // La tasa se guarda como fracción (0.16) o porcentaje (16): normalizamos.
            let taxRate = new Decimal(tax.rate);
            if (taxRate.gte(1)) taxRate = taxRate.div(100);
            const zero = new Decimal(0);
            const tolerance = new Decimal(0.01); // Reemplazo de EPSILON para tolerar redondeos mínimos

            // ==========================================
            // 1. CÁLCULO DEL SUBTOTAL (Matemática Pura)
            // ==========================================
            let calculatedSubTotal = new Decimal(0);

            // 2. Perecederos
            for (const item of data.items) {
                const productInfo = products.find(p => p.id === item.productId);

                // Validar fecha de vencimiento
                if (productInfo?.isPerishable && !item.expirationDate) {
                    return { message: `El producto "${productInfo.name}" requiere fecha de vencimiento`, status: 400, data: null };
                }

                // Sumar al subtotal: (Cantidad * Costo Unitario)
                const qty = new Decimal(item.quantity);
                const cost = new Decimal(item.unitCost);

                calculatedSubTotal = calculatedSubTotal.add(qty.mul(cost));
            }

            // Convertimos los inputs del Frontend a Decimal para comparar
            const inputSubTotal = new Decimal(data.subTotal);
            const inputTax = new Decimal(data.taxAmount);
            const inputTotalCost = new Decimal(data.totalCost);

            // ==========================================
            // 2. VALIDACIONES DE INTEGRIDAD (Backend vs Frontend)
            // ==========================================

            // A. Validar Subtotal
            // Math.abs(calc - sent) > EPSILON  ===>  calc.sub(sent).abs().gt(tolerance)
            if (calculatedSubTotal.sub(inputSubTotal).abs().gt(tolerance)) {
                return {
                    message: `Error en montos del subtotal. Calculado: ${calculatedSubTotal}, Enviado: ${inputSubTotal}`,
                    status: 400,
                    data: null
                };
            }

            // B. Validar IVA
            // IMPORTANTE: Aplicamos redondeo fiscal (2 decimales) al resultado calculado
            const calculatedTax = calculatedSubTotal
                .mul(taxRate)
                .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

            // Ahora sí comparamos peras con peras
            if (calculatedTax.sub(inputTax).abs().gt(tolerance)) {
                return {
                    message: `Error en montos del IVA. Calculado: ${calculatedTax.toFixed(2)}, Enviado: ${inputTax}`,
                    status: 400,
                    data: null
                };
            }

            // C. Validar Total
            const calculatedTotal = calculatedSubTotal.add(calculatedTax); // Sumamos el Subtotal (puro) + el Impuesto (ya redondeado)

            if (calculatedTotal.sub(inputTotalCost).abs().gt(tolerance)) {
                return {
                    message: `Error en montos del costo total. Calculado: ${calculatedTotal.toFixed(2)}, Enviado: ${inputTotalCost}`,
                    status: 400,
                    data: null
                }
            }

            // ==========================================
            // 3. PROCESAMIENTO DE PAGOS
            // ==========================================
            let totalPaidBase = new Decimal(0); // Dinero real entregado

            // Recorremos pagos para sumar
            for (const pay of data.payments) {
                const method = validPaymentMethods.find(pm => pm.id === pay.paymentMethodId);
                const amount = new Decimal(pay.amount);

                if (method?.currency === 'USD') {
                    totalPaidBase = totalPaidBase.add(amount);
                } else if (method?.currency === 'VES') {
                    // Conversión: Bs / Tasa
                    const rate = new Decimal(currentRateRecord.rate);
                    totalPaidBase = totalPaidBase.add(amount.div(rate));
                }
            }

            // Redondeo final a 2 decimales para evitar problemas de centavos infinitos
            // Equivale a Math.round(num * 100) / 100
            const totalPaidFinal = totalPaidBase.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            const inputTotalFinal = inputTotalCost.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

            // Saldo Restante = Total a Pagar - Total Pagado
            const remainingBalance = inputTotalFinal.sub(totalPaidFinal);

            // ==========================================
            // 4. LÓGICA DE ESTADOS Y CRÉDITO
            // ==========================================
            let paymentStatus:
                'PENDING' | 'PARTIAL' | 'PAID' = 'PAID';

            // Si remainingBalance > 0 (Usamos .isPositive() o .gt(0))
            // OJO: Hay que tener cuidado con 0.0000001, mejor usar tolerancia o redondeo previo
            if (remainingBalance.gt(new Decimal(0.005))) {

                // Si sobra deuda, debe ser CRÉDITO obligatoriamente
                if (data.condition !== 'CREDIT') {
                    return { status: 400, message: 'El monto pagado es menor al total, la compra debe marcarse como CRÉDITO.', data: null };
                }

                // Estado: Si pagó algo (>0) es PARCIAL, si no es PENDIENTE
                paymentStatus = totalPaidFinal.gt(0) ? 'PARTIAL' : 'PENDING';

                // Validar que las cuotas cubran la deuda
                if (!data.installments || data.installments.length === 0) {
                    return { status: 400, message: 'Una compra a crédito requiere definir cuotas de pago.', data: null };
                }

                // Sumar Cuotas
                const totalInstallments = data.installments.reduce(
                    (sum, inst) => sum.add(new Decimal(inst.amount)),
                    new Decimal(0)
                );

                // Validar Cuotas vs Deuda
                if (totalInstallments.sub(remainingBalance).abs().gt(tolerance)) {
                    return {
                        status: 400,
                        message: `La suma de las cuotas (${totalInstallments.toFixed(2)}) no coincide con el saldo restante (${remainingBalance.toFixed(2)}).`,
                        data: null
                    };
                }

            } else {
                // Si no hay deuda (remainingBalance <= 0)

                // Validar si pagó de más (remainingBalance es negativo significativo)
                if (remainingBalance.isNegative() && remainingBalance.abs().gt(tolerance)) {
                    return { status: 400, message: 'Estás pagando más del costo total.', data: null };
                }

                paymentStatus = 'PAID';
            }

            // =================================================================
            // FASE 2: TRANSACCIÓN
            // =================================================================

            const result = await prisma.$transaction(async (tx) => {

                // Generate reference if not provided
                const purchaseReference = data.reference || await this.generateNextPurchaseReference(tx, businessId);

                // A. Cabecera [ACTUALIZADO CON CRÉDITO]
                const purchase = await tx.purchase.create({
                    data: {
                        businessId,
                        taxId: data.taxId,
                        memberId: userId,
                        supplierId: data.supplierId,
                        exchangeRateId: currentRateRecord.id,

                        subTotal: data.subTotal,
                        taxAmount: data.taxAmount,
                        totalCost: data.totalCost,

                        reference: purchaseReference,
                        observation: data.observation || "N/A",

                        // --- NUEVOS CAMPOS ---
                        conditions: data.condition, // CASH o CREDIT
                        paymentStatus: paymentStatus,
                        remainingBalance: remainingBalance,
                        // Asignamos la fecha de vencimiento general (la última cuota o hoy)
                        paymentDueDate: data.installments?.length
                            ? new Date(data.installments[data.installments.length - 1].dueDate)
                            : new Date()
                    }
                });

                // --- [NUEVO] CREACIÓN DE CUOTAS (Si aplica) ---
                if (data.condition === Conditions.CREDIT && data.installments) {

                    await tx.purchaseInstallment.createMany({
                        data: data.installments.map(inst => ({
                            purchaseId: purchase.id,
                            number: inst.number,
                            amount: inst.amount,
                            dueDate: new Date(inst.dueDate),
                            status: InstallmentStatus.PENDING
                        }))
                    });
                }

                // B. Procesar Items e Inventario
                for (const item of data.items) {

                    // 1. Calcular Cantidad Real y Costo Unitario Real (Conversión a Decimal)
                    // Inicializamos con los valores que vienen del Frontend
                    let finalQuantity = new Decimal(item.quantity);
                    let unitCostByPresentation = new Decimal(item.unitCost); // Costo por unidad base

                    // Lógica de Presentaciones (Cajas, Packs)
                    if (item.productPresentationId) {
                        const pres = presentations.find(p => p.id === item.productPresentationId);
                        if (pres) {
                            const factor = new Decimal(pres.factor);

                            // Ej: 2 Cajas * 12 factor = 24 unidades
                            finalQuantity = finalQuantity.mul(factor);

                            // Ej: Caja $24 / 12 factor = $2 c/u
                            // Usamos .div() que es infinitamente más preciso que "/"
                            unitCostByPresentation = unitCostByPresentation.div(factor);
                        }
                    }

                    // Manejo de Fechas
                    const expiration = item.expirationDate ? new Date(item.expirationDate) : NON_PERISHABLE_DATE;

                    // 2. Crear PurchaseItem 
                    // Guardamos la evidencia de la compra tal cual la digitó el usuario
                    await tx.purchaseItem.create({
                        data: {
                            purchaseId: purchase.id,
                            productId: item.productId,
                            productPresentationId: item.productPresentationId || null,
                            quantity: new Decimal(item.quantity), // Guardamos lo que digitó (2 Cajas)
                            unitCost: new Decimal(item.unitCost), // Guardamos costo digitado ($24)
                            depotId: item.depotId,
                            expirationDate: expiration
                        }
                    });

                    // 3. GESTIÓN DE LOTES (StockLot)
                    // Buscamos si ya existe un lote con el MISMO costo unitario real y fecha de vencimiento
                    // Esto es vital para el método de valuación Promedio Ponderado o identificación específica.
                    let existingLot = await tx.stockLot.findFirst({
                        where: {
                            productId: item.productId,
                            depotId: item.depotId,
                            expirationDate: expiration,
                            // RANGO DE TOLERANCIA: Buscamos lotes que cuesten $2.0000 +/- 0.0001
                            lotCost: {
                                gte: unitCostByPresentation.sub(costTolerance),
                                lte: unitCostByPresentation.add(costTolerance),
                            }
                        }
                    });

                    if (existingLot) {
                        // Si existe, sumamos al montón existente
                        await tx.stockLot.update({
                            where: { id: existingLot.id },
                            data: { quantity: { increment: finalQuantity } }
                        });
                    } else {
                        // Si es un precio nuevo o fecha nueva, creamos lote nuevo
                        const newLot = await tx.stockLot.create({
                            data: {
                                productId: item.productId,
                                depotId: item.depotId,
                                quantity: finalQuantity,        // 24 unidades
                                lotCost: unitCostByPresentation, // $2.0000...
                                expirationDate: expiration,
                                createdAt: new Date() // FIFO: La fecha de creación manda
                            }
                        });

                        existingLot = newLot; // Para usar en el Kardex más abajo
                    }

                    // 4. Actualización del Producto Maestro (Costo de Reposición / Último Costo)
                    const product = products.find(p => p.id === item.productId);
                    if (!product) throw new Error(`Producto ID ${item.productId} no encontrado en memoria`);

                    const currentMasterCost = new Decimal(product.costPrice);

                    // Calculamos la diferencia absoluta entre el costo nuevo y el viejo
                    // | Viejo - Nuevo | > 0.0001 ?
                    const costDiff = currentMasterCost.sub(unitCostByPresentation).abs();

                    if (costDiff.gt(costTolerance)) {

                        //console.log(`[PRECIO] Actualizando costo ${product.name}: ${currentMasterCost} -> ${unitCostByPresentation}`);

                        // 1. Actualizar el Producto Simple/Ingrediente
                        await tx.product.update({
                            where: { id: item.productId },
                            data: {
                                costPrice: unitCostByPresentation,
                                // Recalculamos venta. Nota: calculatePriceWithMarkup ya acepta Decimal gracias a tu refactor anterior
                                salePrice: calculatePriceWithMarkup(product.profitMargin, unitCostByPresentation)
                            }
                        });

                        // 2. EFECTO DOMINÓ (Recetas) 
                        // Si subió la carne, que suban las hamburguesas automáticamente.
                        await updateRecursiveRecipeCosts(tx, item.productId);
                    }


                    // 5. Kardex (StockMovement)
                    // Registro inmutable del movimiento físico
                    await tx.stockMovement.create({
                        data: {
                            businessId,
                            productId: item.productId,
                            memberId: userId,
                            depotId: item.depotId,
                            type: 'IN',
                            quantity: finalQuantity,           // Entran 24
                            historicalCost: unitCostByPresentation, // A $2 c/u
                            reason: `Compra #${purchase.id}`, // Opcional: purchase.reference
                            date: new Date(),
                            stockLotId: existingLot ? existingLot.id : undefined
                        }
                    });
                }

                // C. Pagos (Abono inicial)
                if (data.payments.length > 0) {

                    await tx.purchasePayment.createMany({

                        data: data.payments.map(pay => ({
                            purchaseId: purchase.id,
                            paymentMethodId: pay.paymentMethodId,
                            amount: pay.amount,
                            exchangeRateId: currentRateRecord.id,
                            reference: pay.reference || "N/A"
                        }))
                    });
                }

                // Retorno
                return await tx.purchase.findUnique({
                    where: { id: purchase.id },
                    include: {
                        items: { include: { product: { select: { name: true } } } },
                        payments: true,
                        supplier: { select: { nameCompany: true } }
                    }
                });
            });

            return {
                status: 201,
                message: 'Compra registrada exitosamente',
                data: result
            };

        } catch (error) {
            console.error('Error create purchase:', error);
            return { status: 500, message: 'Error interno al procesar la compra', data: null };
        }
    }

    async findAll(businessId: number, query: FindPurchasesQuery) {
        try {
            const page = Number(query.page) || 1;
            const limit = Number(query.limit) || 20;
            const skip = (page - 1) * limit;
            const search = query.search ? String(query.search).trim() : undefined;

            // Timezone offset (minutes) for correct date-only filtering.
            // If not provided, we fall back to server timezone (keeps previous behavior).
            const tzOffsetMinutes = (() => {
                if (query.tzOffset === null || query.tzOffset === undefined) {
                    return new Date().getTimezoneOffset();
                }
                const parsed = Number(query.tzOffset);
                return Number.isFinite(parsed) ? parsed : new Date().getTimezoneOffset();
            })();

            // 1. Construcción Dinámica del WHERE
            const whereClause: any = {
                businessId,
                // Opcional: Si quieres ocultar las compras borradas/canceladas
                // status: { not: 'CANCELLED' } 
            };

            // Filtro por Estado de Pago (Vital para reportes de deuda)
            if (query.paymentStatus) {
                whereClause.paymentStatus = query.paymentStatus;
            }

            // Filtro por Fechas
            if (query.fromDate && query.toDate) {
                whereClause.createdAt = { // Ojo: Usamos createdAt según tu schema
                    gte: this.parseDateOnlyStart(query.fromDate, tzOffsetMinutes),
                    lte: this.parseDateOnlyEnd(query.toDate, tzOffsetMinutes)
                };
            }

            // Búsqueda Inteligente (Referencia O Proveedor)
            if (search) {
                whereClause.OR = [
                    { reference: { contains: search, mode: 'insensitive' } },
                    { supplier: { nameCompany: { contains: search, mode: 'insensitive' } } }
                ];
            }

            // 2. Consulta a BD
            const [purchases, total] = await Promise.all([
                prisma.purchase.findMany({
                    where: whereClause,
                    skip,
                    take: limit,
                    orderBy: { createdAt: 'desc' }, // Por defecto: Lo más reciente primero
                    include: {
                        supplier: {
                            select: { nameCompany: true, contactName: true }
                        },
                        member: {
                            include: { user: { select: { name: true } } }
                        },
                        _count: { select: { items: true } }
                    }
                }),
                prisma.purchase.count({ where: whereClause })
            ]);

            // 3. Formateo de Datos (Aplanamos para facilitar el frontend)
            // Convertimos Decimal a number para JSON
            const formattedPurchases = purchases.map(p => ({
                ...p,
                subTotal: Number(p.subTotal),
                taxAmount: Number(p.taxAmount),
                totalCost: Number(p.totalCost),
                remainingBalance: Number(p.remainingBalance),
                // Calculamos días de vencimiento si es crédito y está pendiente
                isOverdue: p.paymentStatus !== 'PAID' && p.paymentDueDate && new Date(p.paymentDueDate) < new Date()
            }));

            return {
                status: 200,
                message: 'Historial de compras obtenido',
                data: formattedPurchases,
                meta: {
                    total,
                    page,
                    limit,
                    totalPages: Math.ceil(total / limit)
                }
            };

        } catch (error) {
            console.error(error);
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    // 3. OBTENER DETALLE COMPLETO
    async findOne(businessId: number, id: number) {
        try {
            const purchase = await prisma.purchase.findFirst({
                where: { id, businessId },
                include: {
                    supplier: true,
                    member: { include: { user: { select: { name: true } } } },
                    exchangeRate: true, // Importante para saber a qué tasa se calculó
                    tax: true,
                    items: {
                        include: {
                            product: { select: { name: true, sku: true, imageUrl: true } },
                            depot: { select: { name: true } },
                            productPresentation: true
                        }
                    },
                    payments: {
                        where: { voidedAt: null },
                        include: { paymentMethod: { select: { name: true } } }
                    }
                }
            });

            if (!purchase) {
                return { status: 404, message: 'Compra no encontrada', data: null };
            }

            return { status: 200, message: 'Compra encontrada', data: purchase };

        } catch (error) {
            console.error(error);
            return { status: 500, message: 'Error interno al obtener compra', data: null };
        }
    }

    async addPayment(businessId: number, purchaseId: number, data: CreatePaymentDto) {
        try {
            // =================================================================
            // FASE 0: AUTORIDAD DE TASA (ANTI-SORPRESAS)
            // =================================================================
            // Buscamos la tasa activa "REAL" en la base de datos para este negocio
            // Asumimos que tienes un campo 'isActive' o te basas en la fecha más reciente
            const currentRateRecord = await resolveBusinessExchangeRate(businessId, prisma);

            if (!currentRateRecord) {
                return { status: 400, message: 'No hay una tasa de cambio configurada en el sistema.', data: null };
            }

            // Validación estricta: El ID que manda el front DEBE ser el ID de la tasa actual
            if (data.exchangeRateId && data.exchangeRateId !== currentRateRecord.id) {
                return {
                    status: 409, // Conflict
                    message: 'La tasa de cambio ha variado durante la operación. Por favor recargue.',
                    data: { newRate: currentRateRecord.rate }
                };
            }

            const result = await prisma.$transaction(async (tx) => {

                // 1. Consultas Iniciales
                const [purchase, paymentMethod] = await Promise.all([

                    tx.purchase.findUnique({ where: { id: purchaseId, businessId } }),

                    tx.paymentMethod.findUnique({ where: { id: data.paymentMethodId } })
                ]);

                // 2. Validaciones
                if (!purchase) throw new BusinessError("Compra no encontrada", 404);

                if (purchase.status === PurchaseStatus.CANCELLED) {
                    throw new BusinessError("No se puede abonar a una compra anulada", 400);
                }

                if (purchase.paymentStatus === PaymentStatus.PAID) {
                    throw new BusinessError("Esta compra ya está pagada por completo", 400);
                }

                if (!paymentMethod) throw new BusinessError("Método de pago inválido", 400);

                // 3. Normalización (USD Base)
                let paymentInBaseCurrency = new Decimal(data.amount); // Monto enviado por frontend

                const rate = new Decimal(currentRateRecord.rate);

                // Conversión de Moneda
                if (paymentMethod.currency !== Currency.USD) {

                    if (rate.lte(0)) throw new BusinessError("Tasa de cambio inválida (<= 0)", 400);

                    // Si pagó en Bs, dividimos entre tasa para obtener USD
                    paymentInBaseCurrency = paymentInBaseCurrency.div(rate);
                }

                // Redondeo final a 2 decimales para consistencia contable
                paymentInBaseCurrency = paymentInBaseCurrency.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                // 4. Validación de Sobrepago
                const currentDebt = new Decimal(purchase.remainingBalance);

                const tolerance = new Decimal(0.05); // Margen de error pequeño

                // Si el pago > Deuda + Tolerancia
                if (paymentInBaseCurrency.gt(currentDebt.add(tolerance))) {
                    throw new BusinessError(`El monto supera la deuda pendiente ($${currentDebt})`, 400);
                }

                // 5. Crear Pago (Registro Histórico)
                const newPayment = await tx.purchasePayment.create({
                    data: {
                        purchaseId,
                        paymentMethodId: data.paymentMethodId,
                        exchangeRateId: currentRateRecord.id,
                        amount: new Decimal(data.amount), // Guardamos el monto original (ej: 1000 Bs)
                        amountUsd: paymentInBaseCurrency,
                        reference: data.reference || "N/A"
                    }
                });

                // 6. Cascada de Cuotas (Abono Inteligente)
                if (purchase.conditions === Conditions.CREDIT) {

                    const pendingInstallments = await tx.purchaseInstallment.findMany({
                        where: {
                            purchaseId: purchaseId,
                            status: { not: InstallmentStatus.PAID }
                        },
                        orderBy: { dueDate: 'asc' }
                    });

                    let moneyDistributor = paymentInBaseCurrency; // Dinero disponible

                    for (const inst of pendingInstallments) {
                        // Si ya no hay dinero (tolerancia mínima), terminamos
                        if (moneyDistributor.lte(new Decimal(0.001))) break;

                        const totalAmount = new Decimal(inst.amount);
                        const alreadyPaid = new Decimal(inst.amountPaid);

                        // A. Calculamos cuánto falta para liquidar ESTA cuota
                        const missingAmount = totalAmount.sub(alreadyPaid);

                        // B. Decidimos cuánto vamos a abonar AHORA
                        // Es el mínimo entre: Lo que tengo disponible VS Lo que falta
                        let amountToPayNow: Decimal;

                        if (moneyDistributor.gte(missingAmount)) {
                            amountToPayNow = missingAmount; // Pago lo que falta completo
                        } else {
                            amountToPayNow = moneyDistributor; // Pago todo lo que me queda
                        }

                        // C. Calculamos el nuevo total pagado
                        const newAmountPaid = alreadyPaid.add(amountToPayNow);

                        // D. Determinamos si se liquidó (con tolerancia de centavos)
                        // Usamos 0.005 para evitar problemas de redondeo en el último decimal
                        const isFullyPaid = newAmountPaid.gte(totalAmount.sub(new Decimal(0.002)));

                        // E. Actualizamos la Base de Datos
                        await tx.purchaseInstallment.update({
                            where: { id: inst.id },
                            data: {
                                status: isFullyPaid ? InstallmentStatus.PAID : InstallmentStatus.PARTIAL,
                                amountPaid: newAmountPaid,
                                // Solo ponemos fecha si se completó, o actualizamos la fecha del último abono
                                paidAt: isFullyPaid ? new Date() : undefined
                            }
                        });

                        // F. CRÍTICO: Restamos a la bolsa SOLO LO QUE PAGAMOS AHORA
                        moneyDistributor = moneyDistributor.sub(amountToPayNow);
                    }
                }

                // 7. Actualización Global de la Compra
                // Nueva Deuda = Deuda Vieja - Pago
                let newBalance = currentDebt.sub(paymentInBaseCurrency);

                // Si quedó negativo por centavos, lo forzamos a 0
                if (newBalance.isNegative()) {
                    newBalance = new Decimal(0);
                }

                let newStatus: PaymentStatus = purchase.paymentStatus;

                // Si debe menos de 5 centavos, consideramos pagado
                if (newBalance.lte(tolerance)) {
                    newStatus = PaymentStatus.PAID;
                    newBalance = new Decimal(0); // Limpieza final
                } else {
                    newStatus = PaymentStatus.PARTIAL;
                }

                await tx.purchase.update({
                    where: { id: purchaseId },
                    data: {
                        remainingBalance: newBalance,
                        paymentStatus: newStatus
                    }
                });

                return {
                    payment: newPayment,
                    newBalance: newBalance,
                    status: newStatus,
                    message: newStatus === PaymentStatus.PAID ? '¡Compra pagada totalmente!' : 'Abono registrado'
                };
            });

            return { status: 200, message: 'Pago registrado exitosamente', data: result };

        } catch (error) {
            console.error('Error addPurchasePayment:', error);
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            return { status: 500, message: 'Error interno al registrar pago', data: null };
        }
    }

    async findPayables(businessId: number, search?: string) {
        try {
            const trimmedSearch = search?.trim();
            const searchFilter = trimmedSearch
                ? {
                    OR: [
                        { supplier: { nameCompany: { contains: trimmedSearch, mode: 'insensitive' as const } } },
                        { supplier: { contactName: { contains: trimmedSearch, mode: 'insensitive' as const } } },
                        { supplier: { phone: { contains: trimmedSearch, mode: 'insensitive' as const } } },
                        { reference: { contains: trimmedSearch, mode: 'insensitive' as const } },
                    ],
                }
                : {};

            const debts = await prisma.purchase.findMany({
                where: {
                    businessId,
                    conditions: 'CREDIT', // Solo compras a crédito
                    // Excluimos compras anuladas
                    status: {
                        not: 'CANCELLED'
                    },
                    ...searchFilter,
                },
                select: {
                    id: true,
                    reference: true,
                    totalCost: true,
                    remainingBalance: true,
                    paymentStatus: true,
                    createdAt: true,
                    supplier: {
                        select: {
                            nameCompany: true,
                            contactName: true,
                            phone: true // Útil para llamar a cobrar/pagar
                        }
                    },
                    // ✅ LO NUEVO: Traer las cuotas de la compra
                    installments: {
                        orderBy: {
                            number: 'asc'
                        },
                        select: {
                            id: true,
                            number: true,
                            amount: true,
                            dueDate: true,
                            status: true,
                            paidAt: true
                        }
                    }
                },
                orderBy: [
                    // 1) Primero las NO pagadas (PENDING, PARTIAL), luego PAID
                    // (Funciona porque el enum PaymentStatus está ordenado: PENDING < PARTIAL < PAID)
                    { paymentStatus: 'asc' },
                    // 2) Dentro de cada grupo, las más antiguas primero
                    { createdAt: 'asc' }
                ]
            });

            if (debts.length === 0) {
                return {
                    message: 'No tienes deudas pendientes con proveedores',
                    status: 200,
                    data: []
                };
            }

            // Mapeo para frontend
            const mappedDebts = debts.map(p => ({
                id: p.id,
                invoiceNumber: p.reference || "S/N",

                supplierName: p.supplier.nameCompany,
                contact: p.supplier.contactName,
                supplierPhone: p.supplier.phone,

                totalDebt: Number(p.totalCost),
                pendingDebt: Number(p.remainingBalance),
                // Calculamos lo pagado
                paidAmount: Number(p.totalCost) - Number(p.remainingBalance),

                status: p.paymentStatus,
                issueDate: p.createdAt, // Fecha emisión

                // ✅ Mapeamos las cuotas para el Frontend
                installments: p.installments.map(ins => ({
                    id: ins.id,
                    number: ins.number,
                    amount: Number(ins.amount),
                    dueDate: ins.dueDate,
                    status: ins.status,
                    paidAt: ins.paidAt
                }))
            }));

            return {
                message: 'Cuentas por pagar obtenidas exitosamente',
                status: 200,
                data: mappedDebts
            };

        } catch (error) {
            console.error('Error findPayables:', error);
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    async getPurchasePaymentDetails(businessId: number, purchaseId: number) {
        try {
            // 1. Obtener Compra + Proveedor + Cuotas (Todo en una sola consulta)
            const purchase = await prisma.purchase.findUnique({
                where: { id: purchaseId, businessId },
                include: {
                    supplier: {
                        select: { nameCompany: true, contactName: true }
                    },
                    installments: {
                        orderBy: { number: 'asc' }
                    }
                }
            });

            if (!purchase) {
                return { status: 404, message: 'Compra no encontrada', data: null };
            }

            // 2. Buscar Pagos Realizados (incluye anulados para auditoría)
            const payments = await prisma.purchasePayment.findMany({
                where: { purchaseId },
                include: {
                    paymentMethod: {
                        select: { name: true, type: true, currency: true }
                    },
                    exchangeRate: { select: { rate: true } }
                },
                orderBy: { paymentDate: 'desc' } // Cronología inversa
            });

            const voiderIds = Array.from(new Set(payments.map(p => p.voidedByMemberId).filter((v): v is number => Boolean(v))));
            const voiderMembers = voiderIds.length > 0
                ? await prisma.businessMember.findMany({
                    where: { id: { in: voiderIds } },
                    select: { id: true, user: { select: { name: true } } }
                })
                : [];
            const voiderNameMap = new Map<number, string>(voiderMembers.map(m => [m.id, m.user.name]));

            // 3. Cálculos Financieros del Resumen
            const totalCost = Number(purchase.totalCost);
            const remainingBalance = Number(purchase.remainingBalance);
            const totalPaid = totalCost - remainingBalance;

            // 4. Mapeo del Historial (ESTANDARIZADO con Ventas)
            const formattedHistory = payments.map(p => {
                const rate = Number(p.exchangeRate.rate);
                const originalAmount = Number(p.amount);

                // Calculamos el equivalente en USD (Moneda Base)
                const usdEquivalent = convertPaymentToUsd({
                    amount: p.amount,
                    currency: p.paymentMethod.currency,
                    exchangeRate: rate,
                    storedAmountUsd: p.amountUsd
                }).toNumber();

                return {
                    id: p.id,
                    // ✅ Estandarizamos a 'date' para que el componente genérico funcione
                    date: p.paymentDate,
                    methodName: p.paymentMethod.name,
                    methodType: p.paymentMethod.type,
                    reference: p.reference,
                    currency: p.paymentMethod.currency,

                    // ✅ Mismos nombres que en Ventas
                    originalAmount: originalAmount,
                    rateUsed: rate,
                    usdEquivalent: Number(usdEquivalent.toFixed(2)),
                    isVoided: Boolean(p.voidedAt),
                    voidedAt: p.voidedAt,
                    voidReason: p.voidReason,
                    voidedByName: p.voidedByMemberId ? (voiderNameMap.get(p.voidedByMemberId) ?? null) : null
                };
            });

            // 5. Mapeo del Plan de Cuotas (Plan)
            const formattedPlan = purchase.installments.map(i => ({
                id: i.id,
                number: i.number,
                amount: Number(i.amount),
                amountPaid: Number(i.amountPaid),
                dueDate: i.dueDate,
                status: i.status,
                paidAt: i.paidAt
            }));

            return {
                status: 200,
                message: 'Detalle financiero obtenido',
                data: {
                    // Info básica de la cabecera
                    purchaseInfo: {
                        invoiceNumber: purchase.reference, // Nro Factura Proveedor
                        supplierName: purchase.supplier.nameCompany,
                        status: purchase.paymentStatus,
                        isCredit: purchase.conditions === 'CREDIT'
                    },
                    // Los 3 cuadros de resumen
                    summary: {
                        totalDebt: totalCost,
                        currentDebt: remainingBalance,
                        totalPaid: Number(totalPaid.toFixed(2))
                    },
                    // Las dos listas para las pestañas
                    plan: formattedPlan,
                    history: formattedHistory
                }
            };

        } catch (error) {
            console.error('Error getPurchasePaymentDetails:', error);
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    /**
     * Generates the next sequential purchase reference number
     * Format: COMP-XXXXX (e.g., COMP-00001, COMP-00002, etc.)
     */
    private async generateNextPurchaseReference(tx: any, businessId: number): Promise<string> {
        const lastPurchase = await tx.purchase.findFirst({
            where: {
                businessId,
                reference: { startsWith: 'COMP-' }
            },
            orderBy: { id: 'desc' }
        });

        let nextNumber = 1;
        if (lastPurchase?.reference) {
            const match = lastPurchase.reference.match(/COMP-(\d+)/);
            if (match) {
                nextNumber = parseInt(match[1], 10) + 1;
            }
        }

        return `COMP-${nextNumber.toString().padStart(5, '0')}`;
    }

    async cancelPurchase(businessId: number, purchaseId: number, memberId: number, reason?: string) {
        try {
            await prisma.$transaction(async (tx) => {
                // 1. Cargar y validar la compra
                const purchase = await tx.purchase.findUnique({
                    where: { id: purchaseId, businessId }
                });

                if (!purchase) throw new BusinessError('Compra no encontrada', 404);

                if (purchase.status === PurchaseStatus.CANCELLED) {
                    throw new BusinessError('La compra ya está anulada', 400);
                }

                // 2. Localizar los movimientos de entrada generados por esta compra
                // (Se crean en `create` con reason `Compra #<id>` y stockLotId asociado)
                const purchaseMovements = await tx.stockMovement.findMany({
                    where: { businessId, reason: `Compra #${purchaseId}` },
                    include: { stockLot: true }
                });

                // 3. Revertir stock y registrar el movimiento de salida
                for (const movement of purchaseMovements) {
                    const lot = movement.stockLot;
                    if (!lot) continue;

                    const quantityToReverse = new Decimal(movement.quantity);

                    // Bloquear si el stock de la compra ya fue consumido
                    if (lot.quantity.lt(quantityToReverse)) {
                        throw new BusinessError(
                            'No se puede anular: parte del stock de esta compra ya fue consumido',
                            400
                        );
                    }

                    // Decrementar el lote original
                    await tx.stockLot.update({
                        where: { id: lot.id },
                        data: { quantity: { decrement: quantityToReverse } }
                    });

                    // Kardex: salida por anulación (queda registro en movimientos)
                    await tx.stockMovement.create({
                        data: {
                            businessId,
                            productId: movement.productId,
                            memberId,
                            depotId: movement.depotId,
                            type: MovementType.OUT,
                            quantity: quantityToReverse.negated(),
                            historicalCost: lot.lotCost,
                            reason: `Anulación Compra #${purchaseId}${reason ? `: ${reason}` : ''}`,
                            date: new Date(),
                            stockLotId: lot.id
                        }
                    });
                }

                // 4. Financiero: cancelar cuotas, saldo a 0 y estado anulada
                await tx.purchaseInstallment.updateMany({
                    where: { purchaseId },
                    data: { status: InstallmentStatus.CANCELLED }
                });

                await tx.purchase.update({
                    where: { id: purchaseId },
                    data: {
                        status: PurchaseStatus.CANCELLED,
                        paymentStatus: PaymentStatus.REFUNDED,
                        remainingBalance: 0
                    }
                });
            });

            return { status: 200, message: 'Compra anulada exitosamente', data: null };

        } catch (error) {
            console.error('Error cancel purchase:', error);
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            return { status: 500, message: 'Error interno al anular la compra', data: null };
        }
    }

    async voidPayment(
        businessId: number,
        purchaseId: number,
        paymentId: number,
        actor: { memberId: number },
        reason?: string
    ) {
        try {
            const cleanReason = (reason || '').trim();
            if (cleanReason.length < 5) {
                throw new BusinessError('Debes indicar el motivo de la anulación (mínimo 5 caracteres).', 400);
            }

            const result = await prisma.$transaction(async (tx) => {
                const purchase = await tx.purchase.findUnique({
                    where: { id: purchaseId, businessId },
                    include: {
                        installments: { orderBy: [{ dueDate: 'asc' }, { number: 'asc' }] },
                        business: { select: { copExchangeRate: true } },
                    },
                });

                if (!purchase) throw new BusinessError('Compra no encontrada.', 404);
                if (purchase.status === PurchaseStatus.CANCELLED) {
                    throw new BusinessError('No se puede anular un abono de una compra ya anulada.', 400);
                }

                const payment = await tx.purchasePayment.findFirst({
                    where: { id: paymentId, purchaseId },
                    include: {
                        paymentMethod: { select: { name: true, currency: true } },
                        exchangeRate: { select: { rate: true } },
                    },
                });

                if (!payment) throw new BusinessError('Abono no encontrado en esta compra.', 404);
                if (payment.voidedAt) throw new BusinessError('Este abono ya fue anulado anteriormente.', 400);

                const voidedUsd = convertPaymentToUsd({
                    amount: payment.amount,
                    currency: payment.paymentMethod.currency,
                    exchangeRate: payment.exchangeRate.rate,
                    copExchangeRate: (purchase.business as any)?.copExchangeRate,
                    storedAmountUsd: payment.amountUsd,
                });

                const voidedUpdate = await tx.purchasePayment.updateMany({
                    where: { id: payment.id, voidedAt: null },
                    data: {
                        voidedAt: new Date(),
                        voidedByMemberId: actor.memberId,
                        voidReason: cleanReason,
                    },
                });
                if (voidedUpdate.count === 0) {
                    throw new BusinessError('Este abono ya fue anulado anteriormente.', 409);
                }

                const activePaymentsCount = await tx.purchasePayment.count({
                    where: { purchaseId, voidedAt: null },
                });

                const { newBalance, newStatus } = computeRevertedBalanceAndStatus({
                    totalDocumentAmount: new Decimal(purchase.totalCost),
                    currentRemainingBalance: new Decimal(purchase.remainingBalance),
                    voidedUsd,
                    activePaymentsCount,
                });

                await tx.purchase.update({
                    where: { id: purchaseId },
                    data: {
                        remainingBalance: newBalance,
                        paymentStatus: newStatus,
                    },
                });

                if (purchase.conditions === Conditions.CREDIT && purchase.installments.length > 0) {
                    const instUpdates = computeInstallmentRebuildUpdates(purchase.installments, newBalance);
                    for (const u of instUpdates) {
                        await tx.purchaseInstallment.update({
                            where: { id: u.id },
                            data: {
                                amountPaid: u.amountPaid,
                                status: u.status,
                                paidAt: u.paidAt,
                            },
                        });
                    }
                }

                return {
                    paymentId: payment.id,
                    purchaseId,
                    voidedUsd: voidedUsd.toNumber(),
                    newBalance: newBalance.toNumber(),
                    newStatus,
                };
            });

            return {
                status: 200,
                message: `Abono a proveedor anulado ($${result.voidedUsd.toFixed(2)}). Saldo y cuotas recalculados correctamente.`,
                data: result,
            };
        } catch (error: any) {
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            console.error('Error al anular abono de compra:', error);
            return { status: 500, message: error.message || 'Error interno al anular abono de compra', data: null };
        }
    }

    async adjustPurchase(businessId: number, purchaseId: number, memberId: number, data: AdjustPurchaseInterface) {
        try {
            const result = await prisma.$transaction(async (tx) => {
                // 1. Cargar la compra con todas las relaciones requeridas
                const purchase = await tx.purchase.findUnique({
                    where: { id: purchaseId, businessId },
                    include: {
                        items: {
                            include: {
                                product: true,
                                productPresentation: true
                            }
                        },
                        tax: true,
                        payments: {
                            where: { voidedAt: null },
                            include: {
                                paymentMethod: true,
                                exchangeRate: true
                            }
                        },
                        installments: true
                    }
                });

                if (!purchase) {
                    throw new BusinessError('Compra no encontrada', 404);
                }

                if (purchase.status === PurchaseStatus.CANCELLED) {
                    throw new BusinessError('No se puede modificar una compra que está anulada', 400);
                }

                const updateData: any = {};
                if (data.reference !== undefined && data.reference !== null) {
                    updateData.reference = data.reference.trim();
                }
                if (data.observation !== undefined && data.observation !== null) {
                    updateData.observation = data.observation.trim();
                }

                // 2. Procesar ítems modificados si existen
                if (data.items && data.items.length > 0) {
                    for (const itemAdj of data.items) {
                        const purchaseItem = purchase.items.find(pi => pi.id === itemAdj.purchaseItemId);
                        if (!purchaseItem) {
                            throw new BusinessError(`Item de compra ID ${itemAdj.purchaseItemId} no pertenece a esta compra`, 400);
                        }

                        const oldQuantity = new Decimal(purchaseItem.quantity);
                        const oldUnitCost = new Decimal(purchaseItem.unitCost);

                        const hasNewQty = itemAdj.newQuantity !== undefined && itemAdj.newQuantity !== null;
                        const newQuantity = hasNewQty ? new Decimal(itemAdj.newQuantity!) : oldQuantity;

                        const hasNewCost = itemAdj.newUnitCost !== undefined && itemAdj.newUnitCost !== null;
                        const newUnitCost = hasNewCost ? new Decimal(itemAdj.newUnitCost!) : oldUnitCost;

                        if (newQuantity.lte(0)) {
                            throw new BusinessError(`La cantidad para el producto "${purchaseItem.product.name}" debe ser mayor a 0`, 400);
                        }
                        if (newUnitCost.lt(0)) {
                            throw new BusinessError(`El costo unitario para el producto "${purchaseItem.product.name}" no puede ser negativo`, 400);
                        }

                        const factor = purchaseItem.productPresentation
                            ? new Decimal(purchaseItem.productPresentation.factor)
                            : new Decimal(1);

                        const oldFinalQty = oldQuantity.mul(factor);
                        const newFinalQty = newQuantity.mul(factor);
                        const deltaFinalQty = newFinalQty.sub(oldFinalQty);

                        const oldLotUnitCost = oldUnitCost.div(factor);
                        const newLotUnitCost = newUnitCost.div(factor);

                        // Localizar el movimiento de entrada original de esta compra y producto
                        const originalMovement = await tx.stockMovement.findFirst({
                            where: {
                                businessId,
                                productId: purchaseItem.productId,
                                depotId: purchaseItem.depotId,
                                reason: `Compra #${purchaseId}`,
                                type: MovementType.IN
                            },
                            include: { stockLot: true }
                        });

                        let lot = originalMovement?.stockLot;
                        if (!lot && originalMovement?.stockLotId) {
                            lot = await tx.stockLot.findUnique({
                                where: { id: originalMovement.stockLotId }
                            });
                        }

                        if (!lot) {
                            lot = await tx.stockLot.findFirst({
                                where: {
                                    productId: purchaseItem.productId,
                                    depotId: purchaseItem.depotId,
                                    expirationDate: purchaseItem.expirationDate,
                                    lotCost: {
                                        gte: oldLotUnitCost.sub(costTolerance),
                                        lte: oldLotUnitCost.add(costTolerance)
                                    }
                                }
                            });
                        }

                        if (!deltaFinalQty.isZero()) {
                            if (!lot) {
                                throw new BusinessError(
                                    `No se encontró el lote de inventario asociado al producto "${purchaseItem.product.name}"`,
                                    400
                                );
                            }

                            // Si se reduce la cantidad (delta < 0)
                            if (deltaFinalQty.isNegative()) {
                                const qtyToRemove = deltaFinalQty.abs();
                                const currentLotQty = new Decimal(lot.quantity);

                                // GUARDARRAÍL MATEMÁTICO FORENSE:
                                if (currentLotQty.lt(qtyToRemove)) {
                                    const maxAllowedReductionInUnits = currentLotQty;
                                    const maxAllowedReductionInPres = maxAllowedReductionInUnits.div(factor);
                                    const minAllowedQtyInPres = oldQuantity.sub(maxAllowedReductionInPres);
                                    const consumedInPres = oldQuantity.sub(minAllowedQtyInPres);

                                    throw new BusinessError(
                                        `No se puede reducir la cantidad de "${purchaseItem.product.name}" a ${newQuantity}. ` +
                                        `De las ${oldQuantity} unidades compradas, ya se han vendido o consumido ${consumedInPres.toFixed(2)} unidades. ` +
                                        `El stock disponible restante en el lote es de ${currentLotQty.toFixed(2)} unidades. ` +
                                        `La cantidad mínima permitida para esta compra es ${minAllowedQtyInPres.toFixed(2)}.`,
                                        400
                                    );
                                }

                                // Decrementar lote
                                await tx.stockLot.update({
                                    where: { id: lot.id },
                                    data: { quantity: { decrement: qtyToRemove } }
                                });

                                // Kardex: movimiento OUT por ajuste
                                await tx.stockMovement.create({
                                    data: {
                                        businessId,
                                        productId: purchaseItem.productId,
                                        memberId,
                                        depotId: purchaseItem.depotId,
                                        type: MovementType.OUT,
                                        quantity: qtyToRemove.negated(),
                                        historicalCost: lot.lotCost,
                                        reason: `Ajuste Compra #${purchaseId}: Reducción de ${oldQuantity} a ${newQuantity}${data.reason ? ` (${data.reason})` : ''}`,
                                        date: new Date(),
                                        stockLotId: lot.id
                                    }
                                });
                            } else {
                                // Se incrementa la cantidad (delta > 0)
                                const qtyToAdd = deltaFinalQty;

                                // Incrementar lote
                                await tx.stockLot.update({
                                    where: { id: lot.id },
                                    data: { quantity: { increment: qtyToAdd } }
                                });

                                // Kardex: movimiento IN por ajuste
                                await tx.stockMovement.create({
                                    data: {
                                        businessId,
                                        productId: purchaseItem.productId,
                                        memberId,
                                        depotId: purchaseItem.depotId,
                                        type: MovementType.IN,
                                        quantity: qtyToAdd,
                                        historicalCost: lot.lotCost,
                                        reason: `Ajuste Compra #${purchaseId}: Incremento de ${oldQuantity} a ${newQuantity}${data.reason ? ` (${data.reason})` : ''}`,
                                        date: new Date(),
                                        stockLotId: lot.id
                                    }
                                });
                            }
                        }

                        // Si cambió el costo unitario
                        const costDiff = newUnitCost.sub(oldUnitCost).abs();
                        if (costDiff.gt(costTolerance)) {
                            if (lot) {
                                await tx.stockLot.update({
                                    where: { id: lot.id },
                                    data: { lotCost: newLotUnitCost }
                                });
                            }

                            const product = await tx.product.findUnique({
                                where: { id: purchaseItem.productId }
                            });
                            if (product) {
                                const currentMasterCost = new Decimal(product.costPrice);
                                if (currentMasterCost.sub(oldLotUnitCost).abs().lte(costTolerance)) {
                                    await tx.product.update({
                                        where: { id: product.id },
                                        data: {
                                            costPrice: newLotUnitCost,
                                            salePrice: calculatePriceWithMarkup(product.profitMargin, newLotUnitCost)
                                        }
                                    });
                                    await updateRecursiveRecipeCosts(tx, product.id);
                                }
                            }
                        }

                        // Actualizar PurchaseItem
                        await tx.purchaseItem.update({
                            where: { id: purchaseItem.id },
                            data: {
                                quantity: newQuantity,
                                unitCost: newUnitCost
                            }
                        });
                    }
                }

                // 3. Recalcular montos de la compra (subTotal, taxAmount, totalCost)
                const updatedItems = await tx.purchaseItem.findMany({
                    where: { purchaseId }
                });

                let calculatedSubTotal = new Decimal(0);
                for (const it of updatedItems) {
                    const lineCost = new Decimal(it.quantity).mul(new Decimal(it.unitCost));
                    calculatedSubTotal = calculatedSubTotal.add(lineCost);
                }
                calculatedSubTotal = calculatedSubTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                const taxRate = purchase.tax ? new Decimal(purchase.tax.rate) : new Decimal(0);
                let calculatedTax = new Decimal(0);
                if (taxRate.gt(0)) {
                    calculatedTax = calculatedSubTotal.mul(taxRate.div(100)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
                const calculatedTotalCost = calculatedSubTotal.add(calculatedTax).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                // Calcular pagos totales ya registrados
                let totalPaidBase = new Decimal(0);
                for (const pay of purchase.payments) {
                    const amount = new Decimal(pay.amount);
                    if (pay.paymentMethod.currency === 'USD') {
                        totalPaidBase = totalPaidBase.add(amount);
                    } else if (pay.paymentMethod.currency === 'VES') {
                        const rate = new Decimal(pay.exchangeRate.rate);
                        totalPaidBase = totalPaidBase.add(amount.div(rate));
                    }
                }
                const totalPaidFinal = totalPaidBase.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                // Manejo de condición Contado vs Crédito
                if (purchase.conditions === Conditions.CASH && purchase.payments.length === 1) {
                    const singlePay = purchase.payments[0];
                    const rate = new Decimal(singlePay.exchangeRate.rate);
                    const newAmount = singlePay.paymentMethod.currency === 'VES'
                        ? calculatedTotalCost.mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
                        : calculatedTotalCost;

                    await tx.purchasePayment.update({
                        where: { id: singlePay.id },
                        data: { amount: newAmount }
                    });

                    updateData.remainingBalance = new Decimal(0);
                    updateData.paymentStatus = PaymentStatus.PAID;
                } else {
                    const newRemainingBalance = calculatedTotalCost.sub(totalPaidFinal);
                    if (newRemainingBalance.lte(new Decimal(0.005))) {
                        updateData.remainingBalance = new Decimal(0);
                        updateData.paymentStatus = PaymentStatus.PAID;
                    } else {
                        updateData.remainingBalance = newRemainingBalance;
                        updateData.paymentStatus = totalPaidFinal.gt(0) ? PaymentStatus.PARTIAL : PaymentStatus.PENDING;
                    }
                }

                updateData.subTotal = calculatedSubTotal;
                updateData.taxAmount = calculatedTax;
                updateData.totalCost = calculatedTotalCost;

                // 4. Guardar cambios en Purchase
                const updatedPurchase = await tx.purchase.update({
                    where: { id: purchaseId },
                    data: updateData,
                    include: {
                        items: {
                            include: {
                                product: true,
                                productPresentation: true
                            }
                        },
                        supplier: true,
                        tax: true
                    }
                });

                return updatedPurchase;
            });

            return {
                status: 200,
                message: 'Compra ajustada exitosamente',
                data: result
            };

        } catch (error) {
            console.error('Error adjustPurchase:', error);
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            return { status: 500, message: 'Error interno al ajustar la compra: ' + (error as any)?.message, data: null };
        }
    }
}