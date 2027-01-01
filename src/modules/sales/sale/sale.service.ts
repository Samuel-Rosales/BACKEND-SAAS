import { prisma } from '@/configs';
import { CreateSaleInterface, CreateSalePaymentDto, UpdateSaleInterface } from './interfaces';
import { PaymentStatus, Conditions, SaleStatus, SaleType, ProductType, Prisma, MovementType, Currency, InstallmentStatus, QuotationStatus, CashStatus } from '@prisma/client';
import { BusinessError } from '@/utils/catch-errors.util';
import { computeClientDebt, resolveBusinessExchangeRate, canAccessBusinessPermission, convertPaymentToUsd, computeRevertedBalanceAndStatus, computeInstallmentRebuildUpdates } from '@/utils';
import { Decimal } from '@prisma/client/runtime/client';

const EPSILON = 0.02;

interface FindSalesQuery {
    page?: number;
    limit?: number;
    search?: string;        // <--- NUEVO: Buscador de texto
    paymentStatus?: string; // <--- NUEVO: PENDING, PAID, PARTIAL
    paymentMethod?: string; // <--- FILTRO POR MÉTODO: 'CASHEA', etc.
    fromDate?: string;
    toDate?: string;
    /**
     * Client timezone offset in minutes (Date.getTimezoneOffset()).
     * Used to correctly interpret yyyy-MM-dd ranges.
     */
    tzOffset?: number | string;
}

const parseDateOnlyStart = (value: string, tzOffsetMinutes: number) => {
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return new Date(value);

    const utcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000);
    return new Date(utcMs);
};

const parseDateOnlyEnd = (value: string, tzOffsetMinutes: number) => {
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return new Date(value);

    // End of the local day = start of next local day - 1ms
    const utcMs = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000) - 1;
    return new Date(utcMs);
};

export class SaleService {

    // =================================================================
    // MÉTODO PRINCIPAL: CREAR VENTA
    // =================================================================
    async create(businessId: number, memberId: number, data: CreateSaleInterface, callerIsSuperAdmin = false) {
        try {
            // =================================================================
            // FASE 0: AUTORIDAD DE TASA (ANTI-SORPRESAS)
            // =================================================================

            // 0. IDEMPOTENCIA OFFLINE: Si esta venta ya fue registrada previamente con el mismo UUID, devolverla sin duplicar
            if (data.offlineId && typeof data.offlineId === 'string' && data.offlineId.trim().length > 0) {
                const offlineTag = `[OFF:${data.offlineId.trim()}]`;
                const existingPayment = await prisma.salePayment.findFirst({
                    where: {
                        reference: { contains: offlineTag },
                        sale: { businessId, deletedAt: null }
                    },
                    include: {
                        sale: {
                            include: {
                                items: true,
                                payments: true,
                                client: true
                            }
                        }
                    }
                });

                if (existingPayment?.sale) {
                    return {
                        status: 200,
                        message: 'Venta offline ya sincronizada previamente.',
                        data: existingPayment.sale
                    };
                }
            }

            // 1. VALIDAR CAJA ABIERTA (Lo primero de todo)
            // Usamos 'prisma' (global) porque aún no estamos en transacción.
            const activeRegister = await this.getOpenRegisterOrFail(prisma, memberId, businessId);

            // 2. VALIDAR TASA DE CAMBIO
            // Buscamos la tasa activa "REAL" en la base de datos para este negocio
            let currentRateRecord = await resolveBusinessExchangeRate(businessId, prisma);

            if (!currentRateRecord) {
                return { status: 400, message: 'No hay una tasa de cambio configurada en el sistema.', data: null };
            }

            // Validación estricta para ventas online; para sincronización offline aceptamos la tasa histórica del momento de la venta
            if (data.exchangeRateId && data.exchangeRateId !== currentRateRecord.id) {
                if (data.isOfflineSync) {
                    const historicalRate = await prisma.exchangeRate.findFirst({
                        where: { id: Number(data.exchangeRateId), businessId }
                    });
                    if (historicalRate) {
                        currentRateRecord = historicalRate;
                    }
                } else {
                    return {
                        status: 409, // Conflict
                        message: 'La tasa de cambio ha variado durante la operación. Por favor recargue.',
                        data: { newRate: currentRateRecord.rate }
                    };
                }
            }

            // =================================================================
            // FASE 1: CARGA DE DATOS Y VALIDACIONES
            // =================================================================

            // 1. Cargar Cliente, Cajero y Vendedor Asignado
            const targetSellerMemberId = (data.memberId || data.sellerMemberId) 
                ? Number(data.memberId || data.sellerMemberId) 
                : memberId;

            const [client, cashierMember, sellerMember, business] = await Promise.all([
                prisma.client.findFirst({ where: { id: data.clientId, businessId } }),
                prisma.businessMember.findFirst({
                    where: { id: memberId, businessId },
                    include: {
                        role: { select: { id: true, code: true } },
                        user: { select: { isSuperAdmin: true } },
                    },
                }),
                prisma.businessMember.findFirst({ where: { id: targetSellerMemberId, businessId } }),
                prisma.business.findUnique({ where: { id: businessId } })
            ]);

            if (!business) throw new BusinessError('Negocio no encontrado', 404);
            if (!client) throw new BusinessError('Cliente no encontrado o no pertenece al negocio', 404);
            if (!cashierMember) throw new BusinessError('Cajero no autorizado', 403);
            if (!sellerMember) throw new BusinessError('Vendedor seleccionado no encontrado o no pertenece al negocio', 404);

            // 1.1 Resolver producto comodín para ítems libres / Varios si existen en la venta
            const hasVariosItem = data.items.some(i => !i.productId || i.productId <= 0 || (i as any).isVarios);
            if (hasVariosItem) {
                let variosProduct = await prisma.product.findFirst({
                    where: { businessId, sku: 'SYS-VARIOS' }
                });

                if (!variosProduct) {
                    const [firstCategory, firstUnit, firstTax] = await Promise.all([
                        prisma.category.findFirst({ where: { businessId } }),
                        prisma.measurementUnit.findFirst({ where: { isActive: true } }),
                        prisma.tax.findFirst()
                    ]);

                    if (firstCategory && firstUnit && firstTax) {
                        variosProduct = await prisma.product.create({
                            data: {
                                businessId,
                                name: 'Varios',
                                sku: 'SYS-VARIOS',
                                type: ProductType.SERVICE,
                                salePrice: new Decimal(0),
                                costPrice: new Decimal(0),
                                profitMargin: new Decimal(0),
                                minStock: 0,
                                categoryId: firstCategory.id,
                                unitId: firstUnit.id,
                                taxId: firstTax.id,
                                description: 'Ítem Libre / Varios',
                                isActive: true
                            }
                        });
                    }
                }

                if (variosProduct) {
                    data.items = data.items.map(item => {
                        if (!item.productId || item.productId <= 0 || (item as any).isVarios) {
                            return {
                                ...item,
                                productId: variosProduct.id
                            };
                        }
                        return item;
                    });
                }
            }

            // 2. Cargar Productos (Con Impuestos, Recetas y Presentaciones)
            const productIds = [...new Set(data.items.map(i => i.productId))];

            const products = await prisma.product.findMany({
                where: { id: { in: productIds }, businessId, isActive: true },
                include: {
                    tax: true, // Vital para calcular IVA
                    components: { include: { child: true } }, // Para Recetas
                    presentations: { where: { isActive: true } } // Solo presentaciones activas
                }
            });

            if (products.length !== productIds.length) {
                throw new BusinessError('Uno o más productos no existen o están inactivos', 400);
            }

            // =================================================================
            // FASE 2: CÁLCULOS FINANCIEROS (PRECIOS, IVA, DESCUENTOS)
            // =================================================================

            // Validar si hay sobreescritura de precio en productos regulares de catálogo (no SYS-VARIOS ni presentaciones)
            const UNIT_PRICE_EPSILON = new Decimal('0.005');
            const isCallerSuperAdmin = callerIsSuperAdmin || Boolean(cashierMember.user?.isSuperAdmin);
            let cachedCanOverridePrice: boolean | null = null;
            const checkCanOverridePrice = async (): Promise<boolean> => {
                if (cachedCanOverridePrice !== null) return cachedCanOverridePrice;
                cachedCanOverridePrice = await canAccessBusinessPermission(
                    cashierMember.role?.code || '',
                    ['PRODUCTS_WRITE', 'BUSINESS_SETTINGS_EDIT'],
                    isCallerSuperAdmin,
                    {
                        businessId,
                        roleId: cashierMember.role?.id,
                        memberId: cashierMember.id,
                    }
                );
                return cachedCanOverridePrice;
            };

            const overridingItems = data.items.filter((item) => {
                const product = products.find((p) => p.id === item.productId);
                if (!product || product.sku === 'SYS-VARIOS' || item.productPresentationId) return false;
                if (item.price === undefined || item.price === null) return false;
                const requestedPrice = new Decimal(item.price);
                return requestedPrice.sub(new Decimal(product.salePrice)).abs().gt(UNIT_PRICE_EPSILON);
            });

            if (overridingItems.length > 0) {
                const canOverridePrice = await checkCanOverridePrice();
                if (!canOverridePrice) {
                    // Permitir precios congelados que coincidan exactamente con una cotización u orden del mismo negocio
                    const allowedFromSource = new Map<number, Decimal[]>();

                    if (data.quotationId && Number(data.quotationId) > 0) {
                        const quotationItems = await prisma.quotationItem.findMany({
                            where: {
                                quotationId: Number(data.quotationId),
                                quotation: {
                                    businessId,
                                    deletedAt: null,
                                    status: { in: [QuotationStatus.PENDING, QuotationStatus.APPROVED] },
                                },
                            },
                            select: { productId: true, unitPrice: true },
                        });
                        for (const qi of quotationItems) {
                            const list = allowedFromSource.get(qi.productId) || [];
                            list.push(new Decimal(qi.unitPrice));
                            allowedFromSource.set(qi.productId, list);
                        }
                    }

                    if (Array.isArray(data.orderIds) && data.orderIds.length > 0) {
                        const validOrderIds = data.orderIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
                        if (validOrderIds.length > 0) {
                            const orderItems = await prisma.orderItem.findMany({
                                where: {
                                    orderId: { in: validOrderIds },
                                    order: {
                                        businessId,
                                        isPaid: false,
                                        status: { not: 'CANCELLED' },
                                    },
                                },
                                select: { productId: true, salePrice: true },
                            });
                            for (const oi of orderItems) {
                                const list = allowedFromSource.get(oi.productId) || [];
                                list.push(new Decimal(oi.salePrice));
                                allowedFromSource.set(oi.productId, list);
                            }
                        }
                    }

                    const unauthorizedOverride = overridingItems.some((item) => {
                        const reqPrice = new Decimal(item.price!);
                        const sourcePrices = allowedFromSource.get(item.productId) || [];
                        return !sourcePrices.some((sp) => reqPrice.sub(sp).abs().lte(UNIT_PRICE_EPSILON));
                    });

                    if (unauthorizedOverride) {
                        throw new BusinessError(
                            'El precio enviado no coincide con el precio oficial del producto y no tienes permiso para modificar precios.',
                            403
                        );
                    }
                }
            }

            // 1. Pre-cálculo para determinar el Subtotal Bruto (Antes de descuentos)
            // Necesitamos esto para saber el "peso" de cada producto en la venta total
            let rawSubTotal = new Decimal(0);

            const preProcessedItems = data.items.map(item => {
                const product = products.find(p => p.id === item.productId)!;

                // A. Manejo de Presentaciones (Cajas/Packs) y Precio Base
                let factor = new Decimal(1);
                let unitPrice = new Decimal(product.salePrice);

                // Si viene un precio explícito (ej: en ítems libres/varios o sobreescritura autorizada)
                if (item.price !== undefined && item.price !== null && new Decimal(item.price).gte(0)) {
                    unitPrice = new Decimal(item.price);
                }

                let presentationUsed = null;

                if (item.productPresentationId) {

                    presentationUsed = product.presentations.find(p => p.id === item.productPresentationId);

                    if (!presentationUsed) throw new BusinessError(`Presentación inválida`, 400);

                    factor = new Decimal(presentationUsed.factor);

                    unitPrice = new Decimal(presentationUsed.price).greaterThan(0)
                        ? new Decimal(presentationUsed.price)
                        : new Decimal(product.salePrice).mul(factor);
                }

                // Recargo por crédito si la tienda tiene habilitada la política
                if (business.enableCreditPriceSurcharge) {
                    const itemSurcharge = (item as any).surchargePercentage !== undefined
                        ? Number((item as any).surchargePercentage)
                        : (data.condition === Conditions.CREDIT && (data as any).creditSurchargePercentage !== undefined
                            ? Number((data as any).creditSurchargePercentage)
                            : 0);

                    if (itemSurcharge > 0) {
                        const surchargeDec = new Decimal(itemSurcharge);
                        unitPrice = unitPrice.mul(new Decimal(1).add(surchargeDec.div(100))).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                    }
                }

                const lineGrossAmount = new Decimal(unitPrice).mul(item.quantity);
                rawSubTotal = rawSubTotal.add(lineGrossAmount);

                return {
                    ...item,
                    product,
                    unitPrice,
                    lineGrossAmount,
                    factor,
                    presentationUsed
                };
            });

            // 2. Aplicación de Descuento Global (Prorrateo) y Cálculo de Impuestos
            // NOTA: En este proyecto `discount` se maneja como MONTO total (USD), no como porcentaje.
            const discountAmount = new Decimal(data.discount || 0);

            if (discountAmount.lt(0)) {
                throw new BusinessError('El descuento no puede ser negativo', 400);
            }

            // El descuento no puede ser mayor al subtotal bruto (antes de descuento)
            if (discountAmount.gt(rawSubTotal)) {
                throw new BusinessError(
                    `El descuento no puede ser mayor al subtotal ($${rawSubTotal.toFixed(2)})`,
                    400
                );
            }

            // Evitar bypass de precio mediante descuentos altos (> 50%) sin permiso de edición de precios/configuración
            if (rawSubTotal.gt(0) && discountAmount.gt(rawSubTotal.mul(new Decimal('0.5')))) {
                const canApplyHighDiscount = await checkCanOverridePrice();
                if (!canApplyHighDiscount) {
                    throw new BusinessError(
                        'No tienes permiso para aplicar un descuento superior al 50% del subtotal.',
                        403
                    );
                }
            }

            let finalSubTotal = new Decimal(0);
            let finalTaxAmount = new Decimal(0);

            // Determinar si el negocio tiene desactivado el desglose de IVA (modo sin IVA / exento)
            const ticketConfig = (business as any)?.ticketConfig;
            const isTaxDisabledInBusiness = ticketConfig?.showTaxDetails === false 
                || ticketConfig?.ticketDesign?.showTaxDetails === false;
            const isTaxDisabledInSale = (data as any).showTaxDetails === false 
                || (data.taxAmount !== undefined && new Decimal(data.taxAmount).equals(0) && isTaxDisabledInBusiness);
            const applyTaxes = !(isTaxDisabledInSale || isTaxDisabledInBusiness);

            // Asumimos que rawSubTotal ya es un Decimal calculado previamente
            const processedItems = preProcessedItems.map(item => {

                // ---------------------------------------------------------
                // A. Prorrateo del Descuento Global
                // ---------------------------------------------------------
                // Lógica: (SubtotalLinea / SubtotalTotal) * DescuentoGlobal

                let weight = new Decimal(0);

                // rawSubTotal > 0 ---> .gt(0)
                if (rawSubTotal.gt(0)) {
                    // item.lineGrossAmount / rawSubTotal ---> .div()
                    weight = item.lineGrossAmount.div(rawSubTotal);
                }

                // discountAmount * weight ---> .mul()
                const lineDiscount = discountAmount.mul(weight);
                //console.log(`Producto ${item.product.name}: lineGrossAmount=${item.lineGrossAmount.toFixed(2)}, weight=${weight.toFixed(4)}, lineDiscount=${lineDiscount.toFixed(2)}`);
                // Base Imponible de la línea (Subtotal Neto)
                // item.lineGrossAmount - lineDiscount ---> .sub()
                const lineNetAmount = item.lineGrossAmount.sub(lineDiscount);

                // ---------------------------------------------------------
                // B. Cálculo de IVA Individual
                // ---------------------------------------------------------
                let lineTax = new Decimal(0);

                if (applyTaxes) {
                    // Validamos si existe tax y si el rate es válido. 
                    // Convertimos tax.rate a Decimal por seguridad.
                    let taxRate = item.product.tax?.rate ? new Decimal(item.product.tax.rate) : new Decimal(0);
                    if (taxRate.gte(1)) taxRate = taxRate.div(100);

                    // rate > 0 ---> .gt(0)
                    if (taxRate.gt(0)) {
                        // Fórmula: Base * (Tasa / 100)
                        // Redondeamos el IVA de la línea a 2 decimales para coincidir exactamente con el POS
                        lineTax = lineNetAmount.mul(taxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                    }
                }

                // ---------------------------------------------------------
                // C. Acumuladores Globales
                // ---------------------------------------------------------
                // ERROR COMÚN: No uses += con objetos Decimal.
                // Correcto: variable = variable.add(valor)
                finalSubTotal = finalSubTotal.add(lineNetAmount);
                finalTaxAmount = finalTaxAmount.add(lineTax);

                return {
                    ...item,
                    // Conversión segura para stock (cantidad * factor de presentación)
                    // Usamos Decimal para la multiplicacion para evitar 3 * 0.1 = 0.3000000004
                    quantityToDeductFromStock: new Decimal(item.quantity).mul(item.factor),

                    // Guardamos los valores finales como Decimal para la BD
                    finalLinePrice: lineNetAmount,
                    finalLineTax: lineTax
                };
            });

            // 3. Total Final
            const totalAmount = finalSubTotal.add(finalTaxAmount);

            // =================================================================
            // FASE 3: VALIDACIÓN DE PAGOS Y CRÉDITO (STRICT DECIMAL MODE)
            // =================================================================

            // 1. Inicializar acumulador como Decimal
            let totalPaidBase = new Decimal(0);

            // Buscamos los métodos válidos
            const validMethods = await prisma.paymentMethod.findMany({
                where: { id: { in: data.payments.map(p => p.paymentMethodId) } }
            });

            for (const pay of data.payments) {
                const method = validMethods.find(pm => pm.id === pay.paymentMethodId);

                if (!method) throw new BusinessError(`Método de pago ID ${pay.paymentMethodId} inválido`, 400);

                // Convertimos el input del usuario a Decimal de inmediato
                const paymentAmount = new Decimal(pay.amount);

                if (method.currency === 'USD') {
                    // Suma directa: variable = variable.add(valor)
                    totalPaidBase = totalPaidBase.add(paymentAmount);
                } else if (method.currency === 'COP') {
                    // Conversión COP -> USD
                    const copRate = (business as any).copExchangeRate ? new Decimal((business as any).copExchangeRate) : new Decimal(4000);
                    if (copRate.lte(0)) throw new BusinessError('La tasa de cambio para COP no puede ser 0 o menor', 400);
                    const convertedAmount = paymentAmount.div(copRate);
                    totalPaidBase = totalPaidBase.add(convertedAmount);
                } else {
                    // Conversión VES -> USD
                    // Fórmula: MontoVES / Tasa
                    const rate = new Decimal(currentRateRecord.rate);

                    // Validación anti-división por cero (Defensive Programming)
                    if (rate.equals(0)) throw new BusinessError('La tasa de cambio no puede ser 0', 500);

                    const convertedAmount = paymentAmount.div(rate);

                    totalPaidBase = totalPaidBase.add(convertedAmount);
                }
            }

            // 2. Totales Finales (Redondeo bancario a 2 decimales)
            // Reemplaza a: Math.round(x * 100) / 100
            const totalPaidFinal = totalPaidBase.toDecimalPlaces(2);

            // Cálculo del saldo restante
            // Asumimos que 'totalAmount' viene de la Fase 2 y YA ES un Decimal
            const remainingBalance = totalAmount.sub(totalPaidFinal).toDecimalPlaces(2);

            // =================================================================
            // VALIDACIÓN DE CRÉDITO
            // =================================================================

            // Usamos remainingBalance, que es exactamente lo que se va a crédito
            if (data.condition === Conditions.CREDIT && remainingBalance.gt(0)) {

                // 1. ¿El negocio permite crédito globalmente?
                if (!business.enableGlobalCredit) {
                    throw new BusinessError('Las ventas a crédito están deshabilitadas temporalmente en el negocio.', 409);
                }

                // 2. ¿Este cliente está bloqueado para créditos?
                if (!client.allowCredit) {
                    throw new BusinessError('Este cliente no tiene permitido realizar compras a crédito.', 409);
                }

                // 3. CALCULAR EL LÍMITE EFECTIVO
                const effectiveLimit = client.useCustomLimit
                    ? new Decimal(client.customLimit)
                    : new Decimal(business.defaultCreditLimit);

                // Fuente de verdad: sumatoria de saldos pendientes en ventas (evita desincronización)
                const currentDebt = await computeClientDebt(prisma, { businessId, clientId: client.id });

                // 4. Validar Disponibilidad
                const projectedDebt = currentDebt.add(remainingBalance);

                if (projectedDebt.gt(effectiveLimit)) {

                    const available = effectiveLimit.sub(currentDebt);
                    // Protegemos si el disponible es negativo
                    const safeAvailable = available.lt(0) ? new Decimal(0) : available;

                    throw new BusinessError(
                        `Límite de crédito excedido. Cupo: $${effectiveLimit.toFixed(2)}. Disponible: $${safeAvailable.toFixed(2)}. Intentas sumar: $${remainingBalance.toFixed(2)}`,
                        409
                    );
                }
            }

            // =================================================================
            // VALIDACIONES DE NEGOCIO
            // =================================================================

            // A. Caso CONTADO (CASH)
            if (data.condition === Conditions.CASH) {
                // Tolerancia de EPSILON ($0.02) por posibles redondeos de conversión VES/USD
                if (remainingBalance.gt(EPSILON)) {
                    throw new BusinessError(
                        `Monto insuficiente para venta de Contado. Faltan $${remainingBalance.toString()}`,
                        400
                    );
                }
            }
            // B. Caso CRÉDITO (CREDIT)
            let effectiveInstallments = data.installments ? [...data.installments] : [];
            if (data.condition === Conditions.CREDIT) {
                // Si el pago cubre todo, no tiene sentido hacer venta a crédito
                if (remainingBalance.lte(0.01)) {
                    throw new BusinessError('No puedes generar una venta a credito si ya lo estan cancelando por completo.', 400);
                } else if (effectiveInstallments.length === 0) {
                    if ((business as any).enableSimpleCredit) {
                        const fallbackDue = data.paymentDueDate
                            ? new Date(data.paymentDueDate)
                            : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
                        effectiveInstallments = [{
                            number: 1,
                            amount: remainingBalance,
                            dueDate: fallbackDue.toISOString(),
                        }];
                    } else {
                        throw new BusinessError('No puedes generar una venta a credito si ya lo estan cancelando por completo.', 400);
                    }
                } else {
                    // Validar que las cuotas coincidan con la deuda pendiente
                    const totalInstallments = effectiveInstallments.reduce(
                        (acc, curr) => acc.add(new Decimal(curr.amount)),
                        new Decimal(0)
                    );

                    const diff = totalInstallments.sub(remainingBalance);

                    if (diff.abs().gt(0.01)) {
                        throw new BusinessError(
                            `La suma de cuotas ($${totalInstallments.toString()}) no coincide con la deuda ($${remainingBalance.toString()})`,
                            400
                        );
                    }
                }
            }

            // 1. Lógica de Estado de Pago (Pre-cálculo)
            // -----------------------------------------------------------------
            // Extraemos esta lógica compleja para que el 'create' quede limpio.
            let derivedPaymentStatus: PaymentStatus = PaymentStatus.PAID;

            // Si la deuda es mayor a 1 centavo (tolerancia)
            if (remainingBalance.gt(0.01)) {
                // Si ya pagó algo (mayor a 0), es PARCIAL, si no, es PENDIENTE
                derivedPaymentStatus = totalPaidFinal.gt(0)
                    ? PaymentStatus.PARTIAL
                    : PaymentStatus.PENDING;
            }

            // 1. Aseguramos que los datos entrantes sean instancias de Decimal
            // Si data.totalAmount es un número o string, 'new Decimal()' lo convierte en objeto con métodos.
            const incomingTotal = new Decimal(data.totalAmount || 0);
            const incomingSubTotal = new Decimal(data.subTotal || 0);
            const incomingTax = new Decimal(data.taxAmount || 0);

            // 2. Ahora sí podemos usar .sub() con seguridad
            const differenceTotalAmount = incomingTotal.sub(totalAmount).abs();
            // Compat: algunos frontends mandan subtotal BRUTO (sin descuento) y otros el NETO (con descuento).
            // Guardamos en BD el BRUTO para que coincida con la UI (Subtotal - Descuento).
            const differenceSubTotalGross = incomingSubTotal.sub(rawSubTotal).abs();
            const differenceSubTotalNet = incomingSubTotal.sub(finalSubTotal).abs();
            const differenceTaxAmount = incomingTax.sub(finalTaxAmount).abs();

            // 3. Validación - Solo lanzar error si hay una diferencia real mayor al epsilon
            if (differenceTotalAmount.gt(EPSILON)) {
                throw new BusinessError(
                    `Discrepancia en total: Recibido ${incomingTotal.toFixed(2)} vs Calculado ${totalAmount.toFixed(2)} (Diferencia: ${differenceTotalAmount.toFixed(2)})`,
                    400
                );
            }

            // Aceptamos si coincide con bruto o neto dentro del epsilon.
            if (differenceSubTotalGross.gt(EPSILON) && differenceSubTotalNet.gt(EPSILON)) {
                throw new BusinessError(
                    `Discrepancia en subtotal: Recibido ${incomingSubTotal.toFixed(2)} vs Calculado $${rawSubTotal.toFixed(2)} (bruto) / $${finalSubTotal.toFixed(2)} (neto). Diferencias: ${differenceSubTotalGross.toFixed(2)} / ${differenceSubTotalNet.toFixed(2)}`,
                    400
                );
            }

            if (differenceTaxAmount.gt(EPSILON)) {
                throw new BusinessError(
                    `Discrepancia en impuestos: Recibido ${incomingTax.toFixed(2)} vs Calculado ${finalTaxAmount.toFixed(2)} (Diferencia: ${differenceTaxAmount.toFixed(2)})`,
                    400
                );
            }
            // =================================================================
            // FASE 4: TRANSACCIÓN ATÓMICA (ESCRITURA EN DB)
            // =================================================================
            const result = await prisma.$transaction(async (tx) => {

                await this.verifyStockAvailability(tx, processedItems, data.depotId);

                // A. Generar Número de Factura
                const nextReceipt = await this.generateNextReceiptNumber(tx, businessId);

                // Cálculo de Comisión de Venta (Exclusivo Plan PREMIUM)
                let saleCommissionPct: Decimal | null = null;
                let saleCommissionAmt: Decimal | null = null;
                let managerCommissionPct: Decimal | null = null;
                let managerCommissionAmt: Decimal | null = null;
                let managerMemberId: number | null = null;

                const memberCommPct = Number((sellerMember as any).commissionPercentage || 0);
                const hasManagerComm = !!(business?.enableManagerCommission && business?.managerMemberId && Number(business.managerCommissionPercentage) > 0);

                if (memberCommPct > 0 || hasManagerComm) {
                    const subscription = await tx.subscription.findUnique({
                        where: { businessId },
                        include: { plan: true }
                    });
                    const isPremium = subscription && (
                        subscription.planType === 'PREMIUM' ||
                        subscription.planType === 'ENTERPRISE' ||
                        subscription.plan?.name?.toUpperCase().includes('PREMIUM') ||
                        subscription.plan?.name?.toUpperCase().includes('ENTERPRISE')
                    );
                    if (isPremium) {
                        const netBase = rawSubTotal.sub(discountAmount);

                        // 1. Comisión Gerencial Global (Override por tienda)
                        if (hasManagerComm && business?.managerMemberId) {
                            managerMemberId = business.managerMemberId;
                            managerCommissionPct = new Decimal(business.managerCommissionPercentage);
                            managerCommissionAmt = netBase.gt(0) 
                                ? netBase.mul(managerCommissionPct).div(100).toDecimalPlaces(2) 
                                : new Decimal(0);
                        }

                        // 2. Comisión Vendedor Directo
                        // Si la gerente misma fue la vendedora directa, solo gana su 1.5% gerencial (no duplicar)
                        const isSellerTheManager = hasManagerComm && targetSellerMemberId === business?.managerMemberId;
                        if (memberCommPct > 0 && !isSellerTheManager) {
                            saleCommissionPct = new Decimal(memberCommPct);
                            saleCommissionAmt = netBase.gt(0) 
                                ? netBase.mul(saleCommissionPct).div(100).toDecimalPlaces(2) 
                                : new Decimal(0);
                        }
                    }
                }

                // B. Crear Venta
                const sale = await tx.sale.create({
                    data: {
                        businessId,
                        memberId: targetSellerMemberId,
                        clientId: data.clientId,
                        exchangeRateId: currentRateRecord.id,
                        receiptNumber: nextReceipt,

                        type: data.type,
                        status: SaleStatus.COMPLETED,
                        conditions: data.condition,

                        // Pasamos los objetos Decimal DIRECTAMENTE. 
                        // Prisma sabe cómo mapear Decimal.js a la base de datos.
                        subTotal: rawSubTotal,
                        discount: discountAmount,
                        taxAmount: finalTaxAmount,
                        totalAmount: totalAmount,

                        // Validación segura de saldo negativo
                        // Si remainingBalance < 0 (por error de redondeo), guardamos 0
                        remainingBalance: remainingBalance.gt(0) ? remainingBalance : new Decimal(0),

                        // Usamos el estado calculado arriba
                        paymentStatus: derivedPaymentStatus,

                        paymentDueDate: data.paymentDueDate ? new Date(data.paymentDueDate) : new Date(),

                        // Snapshots de comisión
                        commissionPercentage: saleCommissionPct,
                        commissionAmount: saleCommissionAmt,
                        managerCommissionPercentage: managerCommissionPct,
                        managerCommissionAmount: managerCommissionAmt,
                        managerMemberId: managerMemberId
                    }
                });

                if (data.condition === Conditions.CREDIT && effectiveInstallments.length > 0) {

                    let moneyDistributor = new Decimal(totalPaidFinal); // Dinero disponible para abonar

                    for (const inst of effectiveInstallments) {

                        const quotaAmount = new Decimal(inst.amount);
                        let amountToPayNow = new Decimal(0);

                        // 1. Lógica de Distribución (Waterfall)
                        if (moneyDistributor.gt(0)) {

                            if (moneyDistributor.gte(quotaAmount)) {

                                // El abono cubre toda esta cuota
                                amountToPayNow = quotaAmount;
                                moneyDistributor = moneyDistributor.sub(quotaAmount);
                            } else {

                                // El abono solo cubre una parte
                                amountToPayNow = moneyDistributor;
                                moneyDistributor = new Decimal(0); // Se acabó el abono
                            }
                        }

                        // 2. Determinar Estado
                        let status: InstallmentStatus = InstallmentStatus.PENDING;

                        // Usamos una pequeña tolerancia (epsilon) para evitar errores de flotantes extremos, 
                        // aunque con Decimal.js es raro.
                        if (amountToPayNow.gte(quotaAmount.sub(0.001))) {
                            status = InstallmentStatus.PAID;
                        } else if (amountToPayNow.gt(0)) {
                            status = InstallmentStatus.PARTIAL;
                        }

                        // 3. Crear la Cuota SIEMPRE (tenga pago o no)
                        await tx.saleInstallment.create({
                            data: {
                                saleId: sale.id,
                                number: inst.number,
                                amount: quotaAmount,
                                dueDate: new Date(inst.dueDate),

                                status: status,
                                amountPaid: amountToPayNow,

                                // Si se pagó algo ahora, marcamos la fecha, si no, null
                                paidAt: amountToPayNow.gt(0) ? new Date() : null
                            }
                        });
                    }

                    // Safety check opcional: Si sobró dinero en moneyDistributor, 
                    // significa que pagaron más que el total de la deuda. 
                    // Deberías manejar ese "saldo a favor" o lanzar un error antes.
                }

                // D. PROCESAR ITEMS E INVENTARIO
                for (const item of processedItems) {
                    // 1. Crear Registro Visual (SaleItem)
                    const saleItem = await tx.saleItem.create({
                        data: {
                            saleId: sale.id,
                            productId: item.productId,
                            productPresentationId: item.presentationUsed?.id || null,
                            quantity: item.quantity,
                            unitPrice: item.unitPrice,
                            // Guardamos el subtotal bruto por línea (qty * unitPrice).
                            subTotal: item.lineGrossAmount,
                        }
                    });

                    // 2. DESCUENTO DE STOCK (Recursivo con cantidad convertida)
                    await this.processStockExit(
                        tx,
                        businessId,
                        memberId,
                        sale.id,
                        saleItem.id,
                        item.product,
                        item.quantityToDeductFromStock,
                        item.depotId || data.depotId || 0 // Use item specific depot, or sale default, or 0 (global search logic)
                    );
                }

                // E. Registrar Pagos Iniciales
                if (data.payments.length > 0) {
                    await tx.salePayment.createMany({
                        data: data.payments.map(p => ({
                            saleId: sale.id,
                            paymentMethodId: p.paymentMethodId,
                            amount: p.amount,
                            exchangeRateId: currentRateRecord.id, // Tasa validada
                            reference: p.reference || "N/A",
                            cashRegisterId: activeRegister.id
                        }))
                    });
                }

                // Sincronización robusta de deuda del cliente (evita negativos y drift)
                const syncedDebt = await computeClientDebt(tx, { businessId, clientId: client.id });

                await tx.client.update({
                    where: { id: client.id },
                    data: { currentDebt: syncedDebt }
                });

                return sale;
            });

            // Marcar pedidos de restaurante como pagados (post-transacción)
            if (data.orderIds && data.orderIds.length > 0) {
                for (const orderId of data.orderIds) {
                    try {
                        const order = await prisma.order.findFirst({
                            where: { id: orderId, businessId }
                        });

                        if (order && !order.isPaid) {
                            await prisma.order.update({
                                where: { id: orderId },
                                data: { isPaid: true }
                            });
                        }
                    } catch (orderErr) {
                        // Logging pero no revierte la venta
                        console.error(`Error al marcar pedido ${orderId} como pagado:`, orderErr);
                    }
                }
            }

            // Marcar cotización como facturada / convertida si viene de una cotización
            if (data.quotationId) {
                try {
                    await prisma.quotation.update({
                        where: { id: Number(data.quotationId), businessId },
                        data: {
                            saleId: result.id,
                            status: QuotationStatus.CONVERTED,
                        }
                    });
                } catch (quoteErr) {
                    console.error(`Error al vincular cotización ${data.quotationId} con la venta:`, quoteErr);
                }
            }

            return { status: 201, message: 'Venta registrada exitosamente', data: result };

        } catch (error: any) {
            console.error('Error create sale:', error);
            if (error instanceof BusinessError) return { status: error.status, message: error.message, data: null };
            return { status: 500, message: 'Error interno al procesar la venta', data: null };
        }
    }

    // En SaleService
    private async getOpenRegisterOrFail(tx: Prisma.TransactionClient | typeof prisma, memberId: number, businessId: number) {
        const register = await tx.cashRegister.findFirst({
            where: {
                businessId,
                memberId,
                status: 'OPEN' // O CashStatus.OPEN
            }
        });

        if (!register) {
            throw new BusinessError(
                'No tienes una caja abierta. Debes realizar la Apertura de Caja antes de vender.',
                409 // Conflict
            );
        }
        return register;
    }

    // =================================================================
    // HELPER: DESCUENTO DE STOCK RECURSIVO (FIFO)
    // =================================================================
    private async processStockExit(
        tx: Prisma.TransactionClient,
        businessId: number,
        memberId: number,
        saleId: number,
        saleItemId: number,
        product: any,
        quantityToRemove: Decimal,
        depotId: number // <--- Recibimos el Depósito (Opcional)
    ) {
        // =========================================================
        // CASO 0: SERVICIOS (INTANGIBLES)
        // =========================================================
        // Si es un servicio, no hacemos nada. Simplemente salimos.
        // Esto evita errores de "Stock insuficiente" en cosas que no tienen stock.
        if (product.type === ProductType.SERVICE) {
            return;
        }

        // =========================================================
        // CASO 1: PRODUCTO SIMPLE (Físico)
        // =========================================================
        if (product.type === ProductType.SIMPLE) {

            // Construimos el filtro (Depot Global vs Específico)
            // Si hay depotId, filtramos por él. Si no, traemos de todos los almacenes.
            const whereFilter: Prisma.StockLotWhereInput = {
                productId: product.id,
                quantity: { gt: 0 },
                ...(depotId ? { depotId } : {})
            };

            // Buscar lotes disponibles (FIFO: Primero en entrar, primero en salir)
            const lots = await tx.stockLot.findMany({
                where: whereFilter,
                orderBy: { expirationDate: 'asc' }
            });

            let remainingToDeduct = quantityToRemove;

            for (const lot of lots) {
                if (remainingToDeduct.lte(0)) break; // lte = Less Than or Equal (<=)

                // 1. Convertimos la cantidad del lote a Decimal por seguridad
                const lotQty = new Decimal(lot.quantity);

                // 2. Lógica de "Deduction": ¿Cuál es el menor?
                // Usamos el operador ternario con .lessThan()
                const deduction = lotQty.lessThan(remainingToDeduct) ? lotQty : remainingToDeduct;

                // A. Actualizar Lote
                await tx.stockLot.update({
                    where: { id: lot.id },
                    data: { quantity: { decrement: deduction } }
                });

                // B. Trazabilidad
                await tx.saleItemLot.create({
                    data: {
                        saleItemId: saleItemId,
                        stockLotId: lot.id,
                        quantity: deduction
                    }
                });

                // C. Kardex
                await tx.stockMovement.create({
                    data: {
                        businessId,
                        productId: product.id,
                        memberId: memberId,
                        depotId: lot.depotId,
                        type: 'OUT',
                        quantity: -deduction,
                        historicalCost: lot.lotCost,
                        reason: `Venta #${saleId}`
                    }
                });

                // 3. Restamos usando .sub() para mantener precisión
                remainingToDeduct = remainingToDeduct.sub(deduction);
            }

            // Safety Check: Aunque validamos antes, si alguien robó el stock milisegundos antes, esto explota aquí.
            if (remainingToDeduct.gt(0)) {
                throw new BusinessError(`Inconsistencia de inventario en "${product.name}". Faltan ${remainingToDeduct}.`, 409);
            }
        }

        // =========================================================
        // CASO 2: PRODUCTO COMPUESTO (Receta / Combo)
        // =========================================================
        else if (product.type === ProductType.COMPOSITE) {
            if (!product.components || product.components.length === 0) {
                throw new BusinessError(`El combo "${product.name}" no tiene configuración de receta.`, 400);
            }

            // 1. Aseguramos que quantityToRemove sea Decimal
            const qtyToSell = new Decimal(quantityToRemove);

            for (const comp of product.components) {
                // 2. Multiplicación de alta precisión: (Cantidad Vendida) * (Cantidad en Receta)
                // Ejemplo: 10 hamburguesas * 0.150 kg de carne = 1.500 kg
                const ingredientQty = qtyToSell.mul(new Prisma.Decimal(comp.quantity));

                // 3. Validación de seguridad: no procesar cantidades en cero o negativas
                if (ingredientQty.lte(0)) continue;

                const childProduct = await tx.product.findUnique({
                    where: { id: comp.childProductId },
                    include: { components: { include: { child: true } } }
                });

                if (!childProduct) {
                    throw new BusinessError(`Ingrediente "${comp.child?.name || comp.childProductId}" no encontrado`, 500);
                }

                // 4. Recursividad con Contexto
                // Pasamos ingredientQty como Decimal. 
                // Tu función processStockExit debe estar preparada para recibir number | Decimal
                await this.processStockExit(
                    tx,
                    businessId,
                    memberId,
                    saleId,
                    saleItemId,
                    childProduct,
                    ingredientQty, // Se envía el objeto Decimal con precisión total
                    depotId
                );
            }
        }
    }

    private async generateNextReceiptNumber(tx: Prisma.TransactionClient, businessId: number): Promise<number> {
        const lastSale = await tx.sale.findFirst({
            where: { businessId },
            orderBy: { receiptNumber: 'desc' }
        });
        return (lastSale?.receiptNumber || 0) + 1;
    }

    /**
     * Verifica recursivamente si hay suficiente stock para cubrir la venta.
     * No modifica nada, solo lee y suma.
     */
    private async verifyStockAvailability(
        tx: Prisma.TransactionClient,
        items: any[],
        depotId: number
    ): Promise<void> {

        // 1. Aplanamos la lista de necesidades usando Decimal en el Map
        // Map: ProductID -> Prisma.Decimal (Cantidad Total Requerida)
        const requirements = new Map<number, Prisma.Decimal>();

        for (const item of items) {
            // Asegúrate de que accumulateRequirements reciba y sume usando .add()
            await this.accumulateRequirements(tx, requirements, item.product, item.quantityToDeductFromStock);
        }

        // 2. Consultamos Stock Físico
        const productIds = Array.from(requirements.keys());

        const stockSummary = await tx.stockLot.groupBy({
            by: ['productId'],
            _sum: { quantity: true },
            where: {
                productId: { in: productIds },
                quantity: { gt: 0 },
                ...(depotId ? { depotId } : {})
            }
        });

        // 3. Comparamos Requerido vs Disponible
        for (const [productId, requiredQty] of requirements.entries()) {
            const stock = stockSummary.find(s => s.productId === productId);

            // Prisma.groupBy devuelve objetos Decimal en los campos de suma
            const available = new Prisma.Decimal(stock?._sum.quantity || 0);

            // COMPARACIÓN CRÍTICA: available < requiredQty
            if (available.lt(requiredQty)) {
                // Buscamos el nombre para el error
                const prodName = items.find(i => i.productId === productId)?.product.name
                    || `Producto ID ${productId} (Ingrediente)`;

                throw new BusinessError(
                    `Stock insuficiente para "${prodName}". Requerido: ${requiredQty.toNumber()}, Disponible: ${available.toNumber()}`,
                    409
                );
            }
        }
    }

    // Helper Recursivo para desglosar recetas
    private async accumulateRequirements(
        tx: Prisma.TransactionClient,
        map: Map<number, Prisma.Decimal>, // Cambiamos el tipo del Map
        product: any,
        qtyNeeded: number | Prisma.Decimal // Aceptamos ambos para flexibilidad
    ) {
        // 1. Normalizamos la cantidad a Decimal
        const needed = new Prisma.Decimal(qtyNeeded);

        if (product.type === ProductType.SIMPLE) {
            if (product.isService) return;

            // 2. Obtenemos el valor actual del mapa o inicializamos en 0
            const current = map.get(product.id) || new Prisma.Decimal(0);

            // 3. Sumamos usando .add() para mantener precisión total
            map.set(product.id, current.add(needed));
        }
        else if (product.type === ProductType.COMPOSITE) {
            if (product.components) {
                for (const comp of product.components) {
                    const childProduct = await tx.product.findUnique({
                        where: { id: comp.childProductId },
                        include: { components: true }
                    });

                    if (childProduct) {
                        // 4. Multiplicación de alta precisión: 
                        // (Cantidad de combos) * (Cantidad que lleva la receta)
                        const ingredientQty = needed.mul(new Prisma.Decimal(comp.quantity));

                        // 5. Llamada recursiva con el nuevo Decimal
                        await this.accumulateRequirements(tx, map, childProduct, ingredientQty);
                    }
                }
            }
        }
    }

    // 2. LISTAR VENTAS (CON PAGINACIÓN Y FILTROS)
    async findAll(businessId: number, query: FindSalesQuery) {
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

            // 1. Where Base
            const whereClause: any = {
                businessId,
                //status: { not: 'CANCELLED' } // Opcional: Si quieres ocultar las anuladas por defecto
            };

            // 2. Filtros de Fecha
            if (query.fromDate && query.toDate) {
                whereClause.createdAt = {
                    gte: parseDateOnlyStart(query.fromDate, tzOffsetMinutes),
                    lte: parseDateOnlyEnd(query.toDate, tzOffsetMinutes)
                };
            }

            // 3. Filtro de Estado de Pago (Cuentas por Cobrar)
            if (query.paymentStatus) {
                whereClause.paymentStatus = query.paymentStatus;
            }

            // 3.1 Filtro por Método de Pago (ej: CASHEA)
            if (query.paymentMethod) {
                whereClause.payments = {
                    some: {
                        paymentMethod: {
                            name: { contains: String(query.paymentMethod), mode: 'insensitive' }
                        }
                    }
                };
            }

            // 4. BÚSQUEDA AVANZADA (La mejora clave)
            if (search) {
                const searchAsNumber = Number(search);
                const isNumeric = !isNaN(searchAsNumber);

                whereClause.OR = [
                    // Búsqueda por texto (Cliente, Cédula - asumiendo que CI es string en DB)
                    { client: { name: { contains: search, mode: 'insensitive' } } },
                    { client: { ci: { contains: search, mode: 'insensitive' } } }
                ];

                // Solo agregamos búsqueda por ID de factura si el input es un número válido
                if (isNumeric) {
                    whereClause.OR.push({
                        receiptNumber: { equals: searchAsNumber }
                    });
                }
            }

            // 5. Query
            const [sales, total] = await Promise.all([
                prisma.sale.findMany({
                    where: whereClause,
                    skip,
                    take: limit,
                    orderBy: { createdAt: 'desc' },
                    include: {
                        client: { select: { name: true, ci: true } },
                        member: { include: { user: { select: { name: true } } } },
                        exchangeRate: { select: { rate: true } },
                        payments: { where: { voidedAt: null }, select: { paymentMethod: { select: { name: true } } } },
                        _count: { select: { items: true } }
                    }
                }),
                prisma.sale.count({ where: whereClause })
            ]);

            // 6. Serialización (Decimal -> Number)
            const formattedSales = sales.map(sale => ({
                ...sale,
                subTotal: Number(sale.subTotal),
                taxAmount: Number(sale.taxAmount),
                totalAmount: Number(sale.totalAmount),
                remainingBalance: Number(sale.remainingBalance),
                isCashea: sale.payments?.some(p => p.paymentMethod?.name?.toUpperCase().includes('CASHEA')) || false,
                // Calculamos si está vencida (solo visual)
                isOverdue: sale.conditions === 'CREDIT' &&
                    sale.paymentStatus !== 'PAID' &&
                    sale.paymentDueDate &&
                    new Date(sale.paymentDueDate) < new Date(),
                sellerName: sale.member?.user?.name || 'Sistema'
            }));

            return {
                status: 200,
                message: 'Ventas obtenidas',
                data: formattedSales,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit)
                }
            };

        } catch (error) {
            console.error('Error findAll Sales:', error);
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    // 3. OBTENER DETALLE COMPLETO
    async findOne(businessId: number, id: number) {
        try {
            // 1. QUERY: Traemos toda la data relacional necesaria
            const sale = await prisma.sale.findFirst({
                where: { id, businessId },
                include: {
                    client: true, // Datos del cliente
                    member: {
                        include: {
                            user: { select: { name: true, ci: true } }
                        }
                    },
                    exchangeRate: true, // Tasa del día de la venta
                    items: {
                        include: {
                            product: {
                                select: { name: true, sku: true, imageUrl: true, category: true, tax: true }
                            },
                            productPresentation: {
                                select: { name: true, factor: true, imageUrl: true }
                            },
                            // TRAZABILIDAD: ¿De qué lotes salió este ítem?
                            lotAllocations: {
                                include: {
                                    stockLot: {
                                        select: {
                                            id: true,
                                            expirationDate: true,
                                            lotCost: true
                                        }
                                    }
                                }
                            }
                        }
                    },
                    payments: {
                        where: { voidedAt: null },
                        include: {
                            paymentMethod: { select: { id: true, name: true, type: true, currency: true } },
                            exchangeRate: { select: { rate: true } }
                        }
                    },
                    creditNotes: {
                        include: {
                            items: {
                                include: { product: true } // Para obtener el nombre del producto
                            }
                        }
                    }
                }
            });

            if (!sale) {
                return { status: 404, message: 'Venta no encontrada', data: null };
            }

            // 2. SERIALIZACIÓN (La Magia): Convertimos la data cruda de DB a algo útil para la UI
            const formattedSale = {
                // --- Cabecera ---
                id: sale.id,
                receiptNumber: sale.receiptNumber, // Ojo: Asegura que sea string o number según tu UI
                createdAt: sale.createdAt,
                status: sale.status,
                paymentStatus: sale.paymentStatus,
                conditions: sale.conditions,

                // --- Facturación Fiscal SENIAT ---
                fiscalInvoiceNumber: sale.fiscalInvoiceNumber,
                fiscalPrinterSerial: sale.fiscalPrinterSerial,
                fiscalStatus: sale.fiscalStatus,
                fiscalPrintedAt: sale.fiscalPrintedAt ? sale.fiscalPrintedAt.toISOString() : null,

                // --- Financiero (CONVERSIÓN DE DECIMAL A NUMBER) ---
                subTotal: Number(sale.subTotal),
                taxAmount: Number(sale.taxAmount),
                discountAmount: Number(sale.discount || 0),
                totalAmount: Number(sale.totalAmount),
                remainingBalance: Number(sale.remainingBalance),

                // --- Cliente y Vendedor ---
                client: {
                    id: sale.client.id,
                    name: sale.client.name,
                    ci: sale.client.ci,
                    address: sale.client.address,
                    phone: sale.client.phone
                },
                seller: {
                    name: sale.member?.user?.name || 'Sistema',
                    ci: sale.member?.user?.ci
                },

                // --- Tasa de Cambio de la Venta ---
                exchangeRate: sale.exchangeRate ? Number(sale.exchangeRate.rate) : null,
                exchangeRateId: sale.exchangeRateId,

                // --- ITEMS (Lo más crítico) ---
                items: sale.items.map(item => {
                    // Lógica de Snapshot: ¿Tenemos nombre guardado en el item? Si no, usa el del producto actual.
                    const displayName = item.product.name || 'Producto Desconocido';
                    const rawTaxRate = (item.product as any)?.tax ? Number((item.product as any).tax.rate) : 0;
                    const taxPercentage = rawTaxRate >= 1 ? rawTaxRate : rawTaxRate * 100;

                    return {
                        id: item.id,
                        productId: item.productId,
                        name: displayName,
                        sku: item.product?.sku,
                        imageUrl: item.productPresentation?.imageUrl || item.product?.imageUrl || null,
                        quantity: Number(item.quantity),
                        price: Number(item.unitPrice), // Precio unitario al momento de la venta
                        salePrice: Number(item.unitPrice),
                        taxPercentage: taxPercentage,
                        tax: (item.product as any)?.tax || null,
                        total: Number(item.subTotal), // Total línea (qty * price)

                        // Info de Presentación (ej. "Caja x 12")
                        presentation: item.productPresentation ? {
                            name: item.productPresentation.name,
                            factor: Number(item.productPresentation.factor)
                        } : null,

                        // Info de Lotes (Simplificada para mostrar en UI)
                        lots: item.lotAllocations.map(alloc => ({
                            // StockLot no tiene `lotNumber` en el schema; usamos el ID como identificador.
                            lotNumber: alloc.stockLot ? String(alloc.stockLot.id) : 'N/A',
                            expirationDate: alloc.stockLot?.expirationDate,
                            quantityTaken: Number(alloc.quantity) // Cuánto se sacó de este lote específico
                        }))
                    };
                }),

                // --- PAGOS ASOCIADOS ---
                payments: sale.payments.map(payment => ({
                    id: payment.id,
                    paymentMethodId: payment.paymentMethod.id,
                    method: payment.paymentMethod.name,
                    methodType: payment.paymentMethod.type,
                    currency: payment.paymentMethod.currency,
                    date: payment.date,
                    amount: Number(payment.amount), // Monto en moneda (ej. USD o VES)
                    rateUsed: payment.exchangeRate ? Number(payment.exchangeRate.rate) : null,
                    reference: payment.reference, // Referencia bancaria
                    cashRegisterId: payment.cashRegisterId
                })),

                creditNotes: sale.creditNotes.map(note => ({
                    id: note.id,
                    number: note.number,
                    reason: note.reason,
                    totalAmount: Number(note.totalAmount), // Importante: Decimal -> Number
                    createdAt: note.createdAt.toISOString(), // O como prefieras formatear la fecha string
                    items: note.items.map(noteItem => ({
                        id: noteItem.id,
                        productName: noteItem.product.name, // El include te permite acceder a esto
                        quantity: Number(noteItem.quantity),
                        unitPrice: Number(noteItem.unitPrice),
                        subTotal: Number(noteItem.subTotal),
                        returnToStock: noteItem.returnToStock
                    }))
                }))
            };

            return {
                status: 200,
                message: 'Venta obtenida exitosamente',
                data: formattedSale
            };

        } catch (error) {
            // Log detallado para ti (Backend)
            console.error(`[SaleService.findOne] Error ID ${id}:`, error);

            // Respuesta genérica para el cliente (Seguridad)
            return {
                status: 500,
                message: 'Error interno al procesar la solicitud',
                data: null
            };
        }
    }

    private async applyInstallmentsAndBalanceTx(
        tx: Prisma.TransactionClient,
        params: {
            saleId: number;
            saleConditions: Conditions;
            salePaymentStatus: PaymentStatus;
            currentDebt: Decimal;
            paymentInBaseCurrency: Decimal;
            tolerance: Decimal;
        }
    ) {
        const { saleId, saleConditions, salePaymentStatus, currentDebt, paymentInBaseCurrency, tolerance } = params;

        if (saleConditions === Conditions.CREDIT) {
            const pendingInstallments = await tx.saleInstallment.findMany({
                where: { saleId, status: { not: InstallmentStatus.PAID } },
                orderBy: { dueDate: 'asc' },
            });

            let moneyDistributor = paymentInBaseCurrency;
            for (const inst of pendingInstallments) {
                if (moneyDistributor.lte(new Decimal(0.01))) break;

                const totalAmount = new Decimal(inst.amount);
                const alreadyPaid = new Decimal(inst.amountPaid);
                const missingAmount = totalAmount.sub(alreadyPaid);
                const amountToPayNow = moneyDistributor.gte(missingAmount) ? missingAmount : moneyDistributor;
                const newAmountPaid = alreadyPaid.add(amountToPayNow);
                const isFullyPaid = newAmountPaid.gte(totalAmount.sub(new Decimal(0.002)));

                await tx.saleInstallment.update({
                    where: { id: inst.id },
                    data: {
                        status: isFullyPaid ? InstallmentStatus.PAID : InstallmentStatus.PARTIAL,
                        amountPaid: newAmountPaid,
                        paidAt: isFullyPaid ? new Date() : undefined,
                    },
                });
                moneyDistributor = moneyDistributor.sub(amountToPayNow);
            }
        }

        let newBalance = currentDebt.sub(paymentInBaseCurrency);
        newBalance = newBalance.lt(0) ? new Decimal(0) : newBalance;

        let newStatus: PaymentStatus = salePaymentStatus;
        if (newBalance.lte(tolerance)) {
            newStatus = PaymentStatus.PAID;
            newBalance = new Decimal(0);
        } else {
            newStatus = PaymentStatus.PARTIAL;
        }

        await tx.sale.update({
            where: { id: saleId },
            data: {
                remainingBalance: newBalance,
                paymentStatus: newStatus,
            },
        });

        return { newBalance, newStatus };
    }

    async addPayment(businessId: number, saleId: number, data: CreateSalePaymentDto) {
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
                const [exchangeRate, sale, paymentMethod] = await Promise.all([

                    tx.exchangeRate.findUnique({ where: { id: currentRateRecord.id } }),

                    tx.sale.findUnique({ where: { id: saleId, businessId }, include: { client: true } }),

                    tx.paymentMethod.findUnique({ where: { id: data.paymentMethodId } })
                ]);

                // 2. Validaciones de Seguridad
                if (!sale) throw new BusinessError("Venta no encontrada", 404);

                // USO CORRECTO DEL ENUM
                if (sale.paymentStatus === PaymentStatus.PAID) {
                    throw new BusinessError("Esta venta ya está pagada por completo", 400);
                }

                if (!exchangeRate) throw new BusinessError("Tasa de cambio inválida", 400);

                if (!paymentMethod) throw new BusinessError("Método de pago inválido", 400);

                // 3. Normalizar el Pago a Moneda Base (USD)
                let paymentInBaseCurrency = new Decimal(data.amount);

                const rate = new Decimal(exchangeRate.rate);

                // USO CORRECTO DEL ENUM (Currency)
                if (paymentMethod.currency === Currency.COP) {
                    const biz = await tx.business.findUnique({ where: { id: businessId } });
                    const copRate = (biz as any)?.copExchangeRate ? new Decimal((biz as any).copExchangeRate) : new Decimal(4000);
                    if (copRate.lte(0)) throw new BusinessError("Tasa de cambio COP inválida para conversión", 400);
                    paymentInBaseCurrency = paymentInBaseCurrency.div(copRate);
                } else if (paymentMethod.currency !== Currency.USD) {

                    if (!rate || rate.lte(0)) throw new BusinessError("Tasa de cambio inválida para conversión", 400);

                    paymentInBaseCurrency = paymentInBaseCurrency.div(rate);
                }

                // Redondeo a 2 decimales
                paymentInBaseCurrency = paymentInBaseCurrency.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                // Validación de Sobrepago
                const currentDebt = new Decimal(sale.remainingBalance);

                const tolerance = new Decimal(0.05); // Margen de error pequeño

                // 4. Validar sobrepago
                if (paymentInBaseCurrency.gt(currentDebt.add(tolerance))) {
                    throw new BusinessError(`El monto ($${paymentInBaseCurrency}) supera la deuda pendiente ($${sale.remainingBalance})`, 400);
                }

                // 4.5. Validar Caja Registradora de Mostrador (Opcional)
                let targetRegisterId: number | null = null;
                if (data.cashRegisterId) {
                    const reg = await tx.cashRegister.findFirst({
                        where: { id: data.cashRegisterId, businessId, status: CashStatus.OPEN }
                    });
                    if (reg) {
                        targetRegisterId = reg.id;
                    }
                }

                // 5. Crear el registro del Pago (Histórico)
                const newPayment = await tx.salePayment.create({
                    data: {
                        saleId,
                        paymentMethodId: data.paymentMethodId,
                        exchangeRateId: exchangeRate.id,
                        amount: new Decimal(data.amount), // Guardamos el monto original
                        amountUsd: paymentInBaseCurrency,
                        reference: data.reference || "N/A",
                        paymentProofUrl: data.paymentProofUrl,
                        cashRegisterId: targetRegisterId
                    },
                    include: {
                        paymentMethod: true,
                        exchangeRate: true
                    }
                });


                const { newBalance, newStatus } = await this.applyInstallmentsAndBalanceTx(tx, {
                    saleId,
                    saleConditions: sale.conditions,
                    salePaymentStatus: sale.paymentStatus,
                    currentDebt,
                    paymentInBaseCurrency,
                    tolerance,
                });

                // Recalcular y sincronizar la deuda global (fuente de verdad = saldos pendientes)
                const syncedDebt = await computeClientDebt(tx, { businessId, clientId: sale.client.id });

                await tx.client.update({
                    where: { id: sale.client.id },
                    data: { currentDebt: syncedDebt }
                });

                return {
                    payment: {
                        id: newPayment.id,
                        amount: Number(newPayment.amount),
                        date: newPayment.date,
                        reference: newPayment.reference,
                        paymentProofUrl: newPayment.paymentProofUrl,
                        cashRegisterId: newPayment.cashRegisterId,
                        paymentMethod: {
                            id: paymentMethod.id,
                            name: paymentMethod.name,
                            type: paymentMethod.type,
                            currency: paymentMethod.currency
                        },
                        exchangeRate: {
                            id: exchangeRate.id,
                            rate: Number(exchangeRate.rate)
                        }
                    },
                    sale: {
                        id: sale.id,
                        receiptNumber: sale.receiptNumber,
                        createdAt: sale.createdAt,
                        totalAmount: Number(sale.totalAmount),
                        previousBalance: Number(currentDebt),
                        newBalance: Number(newBalance),
                        status: newStatus,
                        client: {
                            id: sale.client.id,
                            name: sale.client.name,
                            ci: sale.client.ci,
                            phone: sale.client.phone,
                            address: sale.client.address
                        }
                    },
                    newBalance: newBalance,
                    status: newStatus,
                    message: newStatus === PaymentStatus.PAID ? '¡Venta liquidada correctamente!' : 'Abono registrado correctamente'
                };
            });

            return { status: 200, message: 'Pago agregado exitosamente', data: result };

        } catch (error) {
            console.error('Error al agregar pago:', error);
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            return { status: 500, message: 'Error interno al agregar pago', data: null };
        }
    }

    // 4. ACTUALIZAR VENTA (Solo status y remainingBalance)
    async update(businessId: number, id: number, data: UpdateSaleInterface) {
        try {
            const existing = await prisma.sale.findFirst({
                where: { id, businessId }
            });

            if (!existing) {
                return {
                    status: 404,
                    message: 'Venta no encontrada o no pertenece a este negocio',
                    data: null
                };
            }

            const updateData: any = {};

            if (data.status) {
                updateData.status = data.status;
            }

            if (data.remainingBalance !== undefined) {
                updateData.remainingBalance = data.remainingBalance;
            }

            if (data.paymentDueDate) {
                updateData.paymentDueDate = new Date(data.paymentDueDate);
            }

            const updatedSale = await prisma.sale.update({
                where: { id },
                data: updateData,
                include: {
                    client: { select: { name: true } },
                    member: { include: { user: { select: { name: true } } } }
                }
            });

            return {
                status: 200,
                message: 'Venta actualizada exitosamente',
                data: updatedSale
            };

        } catch (error) {
            console.error('Error al actualizar venta:', error);
            return {
                status: 500,
                message: 'Error interno al actualizar venta',
                data: null
            };
        }
    }

    async addClientBulkPayment(
        businessId: number,
        clientId: number,
        data: {
            amount: number;
            paymentMethodId: number;
            exchangeRateId?: number;
            reference?: string;
            paymentProofUrl?: string;
            cashRegisterId?: number | null;
        }
    ) {
        try {
            const currentRateRecord = await resolveBusinessExchangeRate(businessId, prisma);
            if (!currentRateRecord) {
                return { status: 400, message: 'No hay una tasa de cambio configurada en el sistema.', data: null };
            }
            if (data.exchangeRateId && Number(data.exchangeRateId) !== currentRateRecord.id) {
                return {
                    status: 409,
                    message: 'La tasa de cambio ha variado durante la operación. Por favor recargue.',
                    data: { newRate: currentRateRecord.rate },
                };
            }

            const result = await prisma.$transaction(async (tx) => {
                const [exchangeRate, client, paymentMethod, pendingSales] = await Promise.all([
                    tx.exchangeRate.findUnique({ where: { id: currentRateRecord.id } }),
                    tx.client.findFirst({ where: { id: clientId, businessId } }),
                    tx.paymentMethod.findUnique({ where: { id: Number(data.paymentMethodId) } }),
                    tx.sale.findMany({
                        where: {
                            businessId,
                            clientId,
                            conditions: Conditions.CREDIT,
                            status: { not: SaleStatus.CANCELLED },
                            remainingBalance: { gt: 0 },
                            paymentStatus: { not: PaymentStatus.PAID },
                        },
                        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                    }),
                ]);

                if (!client) throw new BusinessError('Cliente no encontrado', 404);
                if (!exchangeRate) throw new BusinessError('Tasa de cambio inválida', 400);
                if (!paymentMethod) throw new BusinessError('Método de pago inválido', 400);
                if (pendingSales.length === 0) {
                    throw new BusinessError('Este cliente no tiene facturas a crédito pendientes por cobrar.', 400);
                }

                const originalAmount = new Decimal(data.amount);
                if (originalAmount.lte(0)) throw new BusinessError('El monto del abono debe ser mayor a cero.', 400);

                const rate = new Decimal(exchangeRate.rate);
                let conversionRate = new Decimal(1);
                if (paymentMethod.currency === Currency.COP) {
                    const biz = await tx.business.findUnique({ where: { id: businessId } });
                    conversionRate = (biz as any)?.copExchangeRate ? new Decimal((biz as any).copExchangeRate) : new Decimal(4000);
                    if (conversionRate.lte(0)) throw new BusinessError('Tasa de cambio COP inválida', 400);
                } else if (paymentMethod.currency !== Currency.USD) {
                    if (rate.lte(0)) throw new BusinessError('Tasa de cambio inválida', 400);
                    conversionRate = rate;
                }

                const totalPaymentUsd = originalAmount.div(conversionRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                const totalPendingUsd = pendingSales.reduce(
                    (sum, s) => sum.add(new Decimal(s.remainingBalance)),
                    new Decimal(0)
                );

                const tolerance = new Decimal(0.05);
                if (totalPaymentUsd.gt(totalPendingUsd.add(tolerance))) {
                    throw new BusinessError(
                        `El monto ($${totalPaymentUsd.toFixed(2)}) supera la deuda total del cliente ($${totalPendingUsd.toFixed(2)}).`,
                        400
                    );
                }

                let targetRegisterId: number | null = null;
                if (data.cashRegisterId) {
                    const reg = await tx.cashRegister.findFirst({
                        where: { id: Number(data.cashRegisterId), businessId, status: CashStatus.OPEN },
                    });
                    if (reg) targetRegisterId = reg.id;
                }

                let remainingUsdToApply = totalPaymentUsd;
                let remainingOrigToRecord = originalAmount;
                const appliedSales: Array<{
                    saleId: number;
                    receiptNumber: number;
                    previousBalance: number;
                    appliedUsd: number;
                    newBalance: number;
                    status: PaymentStatus;
                }> = [];

                for (let idx = 0; idx < pendingSales.length; idx++) {
                    if (remainingUsdToApply.lte(new Decimal(0.005))) break;
                    const sale = pendingSales[idx];
                    const saleDebt = new Decimal(sale.remainingBalance);
                    const allocUsd = remainingUsdToApply.gte(saleDebt) ? saleDebt : remainingUsdToApply;

                    const isLastSlice =
                        remainingUsdToApply.sub(allocUsd).lte(new Decimal(0.005)) ||
                        idx === pendingSales.length - 1;
                    let allocOrig = isLastSlice
                        ? remainingOrigToRecord
                        : allocUsd.mul(conversionRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                    if (allocOrig.gt(remainingOrigToRecord)) allocOrig = remainingOrigToRecord;
                    if (allocOrig.lte(0)) allocOrig = allocUsd.mul(conversionRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                    await tx.salePayment.create({
                        data: {
                            saleId: sale.id,
                            paymentMethodId: paymentMethod.id,
                            exchangeRateId: exchangeRate.id,
                            amount: allocOrig,
                            amountUsd: allocUsd,
                            reference: data.reference ? `${data.reference} [Abono Global]` : '[Abono Global]',
                            paymentProofUrl: data.paymentProofUrl,
                            cashRegisterId: targetRegisterId,
                        },
                    });

                    const { newBalance, newStatus } = await this.applyInstallmentsAndBalanceTx(tx, {
                        saleId: sale.id,
                        saleConditions: sale.conditions,
                        salePaymentStatus: sale.paymentStatus,
                        currentDebt: saleDebt,
                        paymentInBaseCurrency: allocUsd,
                        tolerance,
                    });

                    appliedSales.push({
                        saleId: sale.id,
                        receiptNumber: sale.receiptNumber,
                        previousBalance: Number(saleDebt),
                        appliedUsd: Number(allocUsd),
                        newBalance: Number(newBalance),
                        status: newStatus,
                    });

                    remainingUsdToApply = remainingUsdToApply.sub(allocUsd);
                    remainingOrigToRecord = remainingOrigToRecord.sub(allocOrig);
                }

                const syncedDebt = await computeClientDebt(tx, { businessId, clientId });
                await tx.client.update({
                    where: { id: clientId },
                    data: { currentDebt: syncedDebt },
                });

                return {
                    client: {
                        id: client.id,
                        name: client.name,
                        ci: client.ci,
                        phone: client.phone,
                    },
                    totalPaidUsd: Number(totalPaymentUsd),
                    totalPaidOriginal: Number(originalAmount),
                    currency: paymentMethod.currency,
                    paymentMethodName: paymentMethod.name,
                    exchangeRate: Number(exchangeRate.rate),
                    remainingClientDebt: Number(syncedDebt),
                    appliedSales,
                };
            });

            return {
                status: 200,
                message: `Abono global aplicado a ${result.appliedSales.length} factura(s).`,
                data: result,
            };
        } catch (error: any) {
            if (error instanceof BusinessError) {
                return { status: (error as any).status || 400, message: error.message, data: null };
            }
            console.error('Error en SaleService.addClientBulkPayment:', error);
            throw error;
        }
    }

    async findCredits(businessId: number, search?: string) {
        try {
            const trimmedSearch = search?.trim();
            const numericCandidate = trimmedSearch
                ? trimmedSearch.replace(/^(factura\s*#?|#\s*)/i, '').trim()
                : '';
            const parsedNumber = /^\d+$/.test(numericCandidate) ? Number(numericCandidate) : NaN;

            const searchFilter = trimmedSearch
                ? {
                    OR: [
                        { client: { name: { contains: trimmedSearch, mode: 'insensitive' as const } } },
                        { client: { ci: { contains: trimmedSearch, mode: 'insensitive' as const } } },
                        { client: { phone: { contains: trimmedSearch, mode: 'insensitive' as const } } },
                        ...(!isNaN(parsedNumber)
                            ? [{ receiptNumber: parsedNumber }, { id: parsedNumber }]
                            : []),
                    ],
                }
                : {};

            const credits = await prisma.sale.findMany({
                where: {
                    businessId,
                    conditions: 'CREDIT', // Solo ventas a crédito
                    status: {
                        not: 'CANCELLED'
                    },
                    remainingBalance: {
                        gt: 0
                    },
                    paymentStatus: {
                        not: 'PAID'
                    },
                    ...searchFilter,
                },
                select: {
                    id: true,
                    receiptNumber: true,
                    totalAmount: true,
                    remainingBalance: true,
                    paymentStatus: true,
                    createdAt: true, // ✅ NECESARIO: Para mostrar la fecha de la venta en la tabla
                    client: {
                        select: {
                            id: true,
                            name: true,
                            ci: true,
                            phone: true
                        }
                    },
                    // ✅ LO NUEVO: Traer las cuotas ordenadas
                    installments: {
                        orderBy: {
                            number: 'asc' // Cuota 1, 2, 3...
                        },
                        select: {
                            id: true,
                            number: true,
                            amount: true,
                            dueDate: true,
                            status: true,
                            paidAt: true,
                            lateFeeAmount: true,
                            lateFeePercentage: true,
                            isLateFeeApplied: true
                        }
                    }
                },
                orderBy: [
                    { paymentStatus: 'asc' },
                    { createdAt: 'desc' }
                ]
            });

            if (credits.length === 0) {
                return {
                    message: 'No hay créditos pendientes',
                    status: 200,
                    data: []
                };
            }

            // Mapeo de datos para el Frontend
            const mappedCredits = credits.map(sale => ({
                id: sale.id,
                receiptNumber: sale.receiptNumber,

                clientId: sale.client.id,
                clientName: sale.client.name,
                clientCi: sale.client.ci,
                clientPhone: sale.client.phone,

                totalAmount: Number(sale.totalAmount),
                remainingBalance: Number(sale.remainingBalance),

                status: sale.paymentStatus,
                createdAt: sale.createdAt, // Fecha de creación para la tabla

                // ✅ Mapeamos las cuotas convirtiendo Decimal a Number
                installments: sale.installments.map(inst => ({
                    id: inst.id,
                    number: inst.number,
                    amount: Number(inst.amount),
                    dueDate: inst.dueDate,
                    status: inst.status,
                    paidAt: inst.paidAt,
                    lateFeeAmount: Number(inst.lateFeeAmount || 0),
                    lateFeePercentage: Number(inst.lateFeePercentage || 0),
                    isLateFeeApplied: Boolean(inst.isLateFeeApplied)
                }))
            }));

            return {
                message: 'Créditos obtenidos exitosamente',
                status: 200,
                data: mappedCredits
            };

        } catch (error) {
            console.error('Error al obtener créditos:', error);
            return {
                message: 'Error interno al obtener créditos',
                status: 500,
                data: null
            };
        }
    }

    async getPaymentHistory(businessId: number, saleId: number) {
        try {
            // 1. Get Sale + Installments + Business policy
            const sale = await prisma.sale.findUnique({
                where: { id: saleId, businessId },
                include: {
                    installments: {
                        orderBy: { number: 'asc' }
                    },
                    client: { select: { name: true } },
                    business: { select: { enableLateFee: true, lateFeePercentage: true, copExchangeRate: true } }
                }
            });

            if (!sale) {
                return { status: 404, message: 'Venta no encontrada', data: null };
            }

            // 2. Get Payments (incluye anulados para trazabilidad de auditoría)
            const payments = await prisma.salePayment.findMany({
                where: { saleId },
                include: {
                    paymentMethod: { select: { name: true, type: true, currency: true } },
                    exchangeRate: { select: { rate: true } },
                    cashRegister: { select: { id: true, status: true } }
                },
                orderBy: { date: 'desc' }
            });

            const voiderIds = Array.from(new Set(payments.map(p => p.voidedByMemberId).filter((v): v is number => Boolean(v))));
            const voiderMembers = voiderIds.length > 0
                ? await prisma.businessMember.findMany({
                    where: { id: { in: voiderIds } },
                    select: { id: true, user: { select: { name: true } } }
                })
                : [];
            const voiderNameMap = new Map<number, string>(voiderMembers.map(m => [m.id, m.user.name]));

            // 3. Map Payments
            const formattedPayments = payments.map(p => {
                const rate = Number(p.exchangeRate.rate);
                const originalAmount = Number(p.amount);
                const copRate = Number((sale.business as any)?.copExchangeRate || 4000);
                const usdEquivalent = convertPaymentToUsd({
                    amount: p.amount,
                    currency: p.paymentMethod.currency,
                    exchangeRate: rate,
                    copExchangeRate: copRate,
                    storedAmountUsd: p.amountUsd
                }).toNumber();

                return {
                    id: p.id,
                    date: p.date,
                    methodName: p.paymentMethod.name,
                    currency: p.paymentMethod.currency,
                    originalAmount,
                    rateUsed: rate,
                    usdEquivalent: Number(usdEquivalent.toFixed(2)),
                    reference: p.reference,
                    paymentProofUrl: p.paymentProofUrl,
                    cashRegisterId: p.cashRegisterId,
                    cashRegisterStatus: p.cashRegister?.status ?? null,
                    isBulkPayment: Boolean(p.reference && p.reference.includes('[Abono Global]')),
                    isVoided: Boolean(p.voidedAt),
                    voidedAt: p.voidedAt,
                    voidReason: p.voidReason,
                    voidedByName: p.voidedByMemberId ? (voiderNameMap.get(p.voidedByMemberId) ?? null) : null
                };
            });

            // 4. ✅ Map Installments (New Section)
            const formattedInstallments = sale.installments.map(ins => ({
                id: ins.id,
                number: ins.number,
                amount: Number(ins.amount),
                amountPaid: Number(ins.amountPaid),
                dueDate: ins.dueDate,
                status: ins.status, // PENDING, PAID, PARTIAL
                paidAt: ins.paidAt,
                lateFeeAmount: Number(ins.lateFeeAmount || 0),
                lateFeePercentage: Number(ins.lateFeePercentage || 0),
                isLateFeeApplied: Boolean(ins.isLateFeeApplied)
            }));

            return {
                status: 200,
                message: 'Detalle de crédito obtenido',
                data: {
                    saleInfo: {
                        receiptNumber: sale.receiptNumber,
                        status: sale.paymentStatus,
                        clientName: sale.client.name
                    },
                    summary: {
                        totalDebt: Number(sale.totalAmount),
                        currentDebt: Number(sale.remainingBalance),
                        totalPaid: Number(sale.totalAmount) - Number(sale.remainingBalance)
                    },
                    lateFeeConfig: {
                        enabled: sale.business?.enableLateFee ?? false,
                        percentage: Number(sale.business?.lateFeePercentage || 10)
                    },
                    // ✅ We send both lists now
                    plan: formattedInstallments,
                    history: formattedPayments
                }
            };

        } catch (error) {
            console.error(error);
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    async applyLateFee(businessId: number, saleId: number, installmentId: number, customPercentage?: number) {
        try {
            return await prisma.$transaction(async (tx) => {
                const sale = await tx.sale.findUnique({
                    where: { id: saleId, businessId },
                    include: {
                        business: { select: { enableLateFee: true, lateFeePercentage: true } }
                    }
                });

                if (!sale) {
                    throw new BusinessError('Venta no encontrada', 404);
                }

                const installment = await tx.saleInstallment.findFirst({
                    where: { id: installmentId, saleId }
                });

                if (!installment) {
                    throw new BusinessError('Cuota no encontrada', 404);
                }

                if (installment.status === InstallmentStatus.PAID) {
                    throw new BusinessError('No se puede aplicar mora a una cuota que ya está pagada.', 400);
                }

                if (installment.isLateFeeApplied) {
                    throw new BusinessError('Esta cuota ya tiene un recargo por mora aplicado.', 400);
                }

                const percentage = customPercentage !== undefined && Number(customPercentage) > 0
                    ? Number(customPercentage)
                    : Number(sale.business?.lateFeePercentage || 10);

                if (percentage <= 0 || percentage > 100) {
                    throw new BusinessError('El porcentaje de mora debe estar entre 1% y 100%.', 400);
                }

                // Base sobre la que se aplica la mora: el saldo pendiente de esta cuota
                const currentAmount = new Decimal(installment.amount);
                const currentAmountPaid = new Decimal(installment.amountPaid);
                const pendingInstallmentAmount = currentAmount.sub(currentAmountPaid);

                if (pendingInstallmentAmount.lte(0)) {
                    throw new BusinessError('La cuota no tiene saldo pendiente por pagar.', 400);
                }

                const lateFeeDecimal = pendingInstallmentAmount
                    .mul(new Decimal(percentage))
                    .div(new Decimal(100))
                    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

                if (lateFeeDecimal.lte(0)) {
                    throw new BusinessError('El recargo por mora calculado es 0.', 400);
                }

                const newInstallmentAmount = currentAmount.add(lateFeeDecimal);

                // Actualizar la cuota
                await tx.saleInstallment.update({
                    where: { id: installmentId },
                    data: {
                        amount: newInstallmentAmount,
                        lateFeeAmount: lateFeeDecimal,
                        lateFeePercentage: new Decimal(percentage),
                        isLateFeeApplied: true
                    }
                });

                // Actualizar la venta (totalAmount y remainingBalance)
                const updatedTotalAmount = new Decimal(sale.totalAmount).add(lateFeeDecimal);
                const updatedRemainingBalance = new Decimal(sale.remainingBalance).add(lateFeeDecimal);

                await tx.sale.update({
                    where: { id: saleId },
                    data: {
                        totalAmount: updatedTotalAmount,
                        remainingBalance: updatedRemainingBalance
                    }
                });

                return {
                    status: 200,
                    message: `Mora del ${percentage}% (+$${lateFeeDecimal}) aplicada exitosamente a la cuota #${installment.number}`,
                    data: {
                        saleId,
                        installmentId,
                        lateFeeAmount: lateFeeDecimal.toNumber(),
                        lateFeePercentage: percentage,
                        newInstallmentAmount: newInstallmentAmount.toNumber(),
                        newTotalAmount: updatedTotalAmount.toNumber(),
                        newRemainingBalance: updatedRemainingBalance.toNumber()
                    }
                };
            });
        } catch (error: any) {
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            console.error('Error al aplicar mora:', error);
            return { status: 500, message: error.message || 'Error al aplicar mora', data: null };
        }
    }

    async voidPayment(
        businessId: number,
        saleId: number,
        paymentId: number,
        actor: { memberId: number; roleCode?: string; isSuperAdmin?: boolean },
        reason?: string
    ) {
        try {
            const cleanReason = (reason || '').trim();
            const isOwnerOrSuper = Boolean(actor.isSuperAdmin) || actor.roleCode === 'OWNER';

            const result = await prisma.$transaction(async (tx) => {
                const sale = await tx.sale.findUnique({
                    where: { id: saleId, businessId },
                    include: {
                        installments: { orderBy: [{ dueDate: 'asc' }, { number: 'asc' }] },
                        business: { select: { copExchangeRate: true } },
                    },
                });

                if (!sale) throw new BusinessError('Venta no encontrada', 404);
                if (sale.status === SaleStatus.CANCELLED) {
                    throw new BusinessError('No se puede anular un abono de una venta ya anulada.', 400);
                }

                const payment = await tx.salePayment.findFirst({
                    where: { id: paymentId, saleId },
                    include: {
                        paymentMethod: { select: { name: true, currency: true } },
                        exchangeRate: { select: { rate: true } },
                        cashRegister: { select: { id: true, status: true } },
                    },
                });

                if (!payment) throw new BusinessError('Abono no encontrado en esta venta.', 404);
                if (payment.voidedAt) throw new BusinessError('Este abono ya fue anulado anteriormente.', 400);

                // Protección contable para cajas cerradas
                const isClosedRegister = payment.cashRegister?.status === CashStatus.CLOSED;
                if (isClosedRegister && !isOwnerOrSuper) {
                    throw new BusinessError(
                        `Este abono pertenece a la caja cerrada #${payment.cashRegister!.id}. Solo el Dueño puede anularlo con motivo obligatorio.`,
                        403
                    );
                }
                if (cleanReason.length < 5) {
                    throw new BusinessError(
                        isClosedRegister
                            ? 'Para anular un abono de caja cerrada debes indicar un motivo (mínimo 5 caracteres).'
                            : 'Debes indicar el motivo de la anulación (mínimo 5 caracteres).',
                        400
                    );
                }

                const voidedUsd = convertPaymentToUsd({
                    amount: payment.amount,
                    currency: payment.paymentMethod.currency,
                    exchangeRate: payment.exchangeRate.rate,
                    copExchangeRate: (sale.business as any)?.copExchangeRate,
                    storedAmountUsd: payment.amountUsd,
                });

                const voidedUpdate = await tx.salePayment.updateMany({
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

                const activePaymentsCount = await tx.salePayment.count({
                    where: { saleId, voidedAt: null },
                });

                const { newBalance, newStatus } = computeRevertedBalanceAndStatus({
                    totalDocumentAmount: new Decimal(sale.totalAmount),
                    currentRemainingBalance: new Decimal(sale.remainingBalance),
                    voidedUsd,
                    activePaymentsCount,
                });

                await tx.sale.update({
                    where: { id: saleId },
                    data: {
                        remainingBalance: newBalance,
                        paymentStatus: newStatus,
                    },
                });

                if (sale.conditions === Conditions.CREDIT && sale.installments.length > 0) {
                    const instUpdates = computeInstallmentRebuildUpdates(sale.installments, newBalance);
                    for (const u of instUpdates) {
                        await tx.saleInstallment.update({
                            where: { id: u.id },
                            data: {
                                amountPaid: u.amountPaid,
                                status: u.status,
                                paidAt: u.paidAt,
                            },
                        });
                    }
                }

                const syncedDebt = await computeClientDebt(tx, { businessId, clientId: sale.clientId });
                await tx.client.update({
                    where: { id: sale.clientId },
                    data: { currentDebt: syncedDebt },
                });

                return {
                    paymentId: payment.id,
                    saleId,
                    voidedUsd: voidedUsd.toNumber(),
                    newBalance: newBalance.toNumber(),
                    newStatus,
                    wasClosedRegister: isClosedRegister,
                };
            });

            return {
                status: 200,
                message: result.wasClosedRegister
                    ? `Abono anulado ($${result.voidedUsd.toFixed(2)}). Saldo actualizado; el cierre de caja histórico quedó auditado.`
                    : `Abono anulado ($${result.voidedUsd.toFixed(2)}). Saldo y cuotas recalculados correctamente.`,
                data: result,
            };
        } catch (error: any) {
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            console.error('Error al anular abono de venta:', error);
            return { status: 500, message: error.message || 'Error interno al anular abono', data: null };
        }
    }

    async getClientHistory(businessId: number, clientId: number) {
        try {
            const [client, business, sales] = await Promise.all([
                prisma.client.findFirst({
                    where: { id: clientId, businessId },
                    select: {
                        id: true,
                        name: true,
                        ci: true,
                        phone: true,
                        address: true,
                        email: true,
                        currentDebt: true,
                        isActive: true,
                        createdAt: true,
                    },
                }),
                prisma.business.findUnique({
                    where: { id: businessId },
                    select: { name: true, copExchangeRate: true },
                }),
                prisma.sale.findMany({
                    where: { businessId, clientId },
                    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                    include: {
                        installments: {
                            orderBy: [{ number: 'asc' }],
                        },
                        payments: {
                            orderBy: [{ date: 'desc' }, { id: 'desc' }],
                            include: {
                                paymentMethod: { select: { id: true, name: true, currency: true, type: true } },
                                exchangeRate: { select: { id: true, rate: true } },
                                cashRegister: { select: { id: true, status: true } },
                            },
                        },
                        items: {
                            select: {
                                id: true,
                                quantity: true,
                                unitPrice: true,
                                subTotal: true,
                                product: { select: { name: true } },
                            },
                        },
                    },
                }),
            ]);

            if (!client) {
                return { status: 404, message: 'Cliente no encontrado', data: null };
            }

            const voidedMemberIds = Array.from(
                new Set(
                    sales
                        .flatMap((s) => s.payments)
                        .map((p) => p.voidedByMemberId)
                        .filter((id): id is number => Boolean(id))
                )
            );
            const voidedMembers = voidedMemberIds.length > 0
                ? await prisma.businessMember.findMany({
                    where: { id: { in: voidedMemberIds } },
                    select: { id: true, user: { select: { name: true } } },
                })
                : [];
            const memberNameMap = new Map(voidedMembers.map((m) => [m.id, m.user?.name || 'Usuario']));

            const copRate = (business as any)?.copExchangeRate;
            const nowEnd = new Date();
            nowEnd.setHours(23, 59, 59, 999);

            let totalPurchased = 0;
            let totalPaid = 0;
            let currentDebt = 0;
            let overdueBalance = 0;

            const counts = {
                total: sales.length,
                credit: 0,
                cash: 0,
                pending: 0,
                partial: 0,
                paid: 0,
                cancelled: 0,
            };

            const flatPayments: Array<{
                id: number;
                saleId: number;
                receiptNumber: number;
                saleStatus: string;
                paymentMethodId: number;
                paymentMethodName: string;
                currency: string;
                amount: number;
                amountUsd: number;
                rate: number;
                reference: string;
                paymentProofUrl: string | null;
                date: string;
                dateMs: number;
                cashRegisterId: number | null;
                cashRegisterStatus: string | null;
                isVoided: boolean;
                voidedAt: string | null;
                voidReason: string | null;
                voidedByName: string | null;
                isBulkTag: boolean;
            }> = [];

            const mappedSales = sales.map((s) => {
                const isCancelled = s.status === SaleStatus.CANCELLED;
                const totalAmount = Number(s.totalAmount || 0);
                const remainingBalance = Number(s.remainingBalance || 0);
                const paidOnSale = Math.max(0, totalAmount - remainingBalance);

                if (isCancelled) {
                    counts.cancelled += 1;
                } else {
                    totalPurchased += totalAmount;
                    totalPaid += paidOnSale;
                    if (s.conditions === Conditions.CREDIT) {
                        counts.credit += 1;
                        if (remainingBalance > 0.009) {
                            currentDebt += remainingBalance;
                            if (s.paymentStatus === PaymentStatus.PARTIAL) counts.partial += 1;
                            else counts.pending += 1;

                            const saleOverdue = s.installments
                                .filter((i) => (i.status === 'PENDING' || i.status === 'PARTIAL') && new Date(i.dueDate) < nowEnd)
                                .reduce((acc, i) => acc + Math.max(0, Number(i.amount) - Number(i.amountPaid || 0)), 0);
                            overdueBalance += saleOverdue;
                        } else {
                            counts.paid += 1;
                        }
                    } else {
                        counts.cash += 1;
                        counts.paid += 1;
                    }
                }

                for (const p of s.payments) {
                    const usdVal = convertPaymentToUsd({
                        amount: p.amount,
                        currency: p.paymentMethod.currency,
                        exchangeRate: p.exchangeRate.rate,
                        copExchangeRate: copRate,
                        storedAmountUsd: p.amountUsd,
                    }).toNumber();

                    const d = new Date(p.date);
                    flatPayments.push({
                        id: p.id,
                        saleId: s.id,
                        receiptNumber: s.receiptNumber,
                        saleStatus: s.status,
                        paymentMethodId: p.paymentMethodId,
                        paymentMethodName: p.paymentMethod.name,
                        currency: p.paymentMethod.currency,
                        amount: Number(p.amount),
                        amountUsd: Number(usdVal.toFixed(2)),
                        rate: Number(p.exchangeRate.rate),
                        reference: p.reference || '',
                        paymentProofUrl: p.paymentProofUrl || null,
                        date: d.toISOString(),
                        dateMs: d.getTime(),
                        cashRegisterId: p.cashRegisterId ?? null,
                        cashRegisterStatus: p.cashRegister?.status ?? null,
                        isVoided: Boolean(p.voidedAt),
                        voidedAt: p.voidedAt ? new Date(p.voidedAt).toISOString() : null,
                        voidReason: p.voidReason || null,
                        voidedByName: p.voidedByMemberId ? (memberNameMap.get(p.voidedByMemberId) || null) : null,
                        isBulkTag: (p.reference || '').includes('[Abono Global]'),
                    });
                }

                return {
                    id: s.id,
                    receiptNumber: s.receiptNumber,
                    createdAt: s.createdAt,
                    conditions: s.conditions,
                    status: s.status,
                    paymentStatus: s.paymentStatus,
                    totalAmount: Number(totalAmount.toFixed(2)),
                    remainingBalance: Number(remainingBalance.toFixed(2)),
                    paidAmount: Number(paidOnSale.toFixed(2)),
                    itemsCount: s.items.length,
                    installments: s.installments.map((i) => ({
                        id: i.id,
                        number: i.number,
                        dueDate: i.dueDate,
                        amount: Number(i.amount),
                        amountPaid: Number(i.amountPaid || 0),
                        status: i.status,
                    })),
                    paymentsCount: s.payments.length,
                    activePaymentsCount: s.payments.filter((p) => !p.voidedAt).length,
                };
            });

            // Ordenar pagos del más reciente al más antiguo y agrupar los [Abono Global]
            flatPayments.sort((a, b) => b.dateMs - a.dateMs || b.id - a.id);

            const paymentGroups: Array<{
                groupKey: string;
                isBulk: boolean;
                paymentIds: number[];
                date: string;
                totalAmount: number;
                totalAmountUsd: number;
                currency: string;
                paymentMethodName: string;
                reference: string;
                paymentProofUrl: string | null;
                cashRegisterId: number | null;
                cashRegisterStatus: string | null;
                hasClosedRegister: boolean;
                isVoided: boolean;
                voidedAt: string | null;
                voidReason: string | null;
                voidedByName: string | null;
                allocations: Array<{
                    paymentId: number;
                    saleId: number;
                    receiptNumber: number;
                    amount: number;
                    amountUsd: number;
                    isVoided: boolean;
                }>;
            }> = [];

            const visited = new Set<number>();
            for (const p of flatPayments) {
                if (visited.has(p.id)) continue;

                if (p.isBulkTag) {
                    const siblings = flatPayments.filter(
                        (cand) =>
                            !visited.has(cand.id) &&
                            cand.isBulkTag &&
                            cand.paymentMethodId === p.paymentMethodId &&
                            cand.reference === p.reference &&
                            cand.cashRegisterId === p.cashRegisterId &&
                            cand.isVoided === p.isVoided &&
                            Math.abs(cand.dateMs - p.dateMs) <= 15000
                    );
                    siblings.forEach((s) => visited.add(s.id));

                    const totalAmount = siblings.reduce((sum, x) => sum + x.amount, 0);
                    const totalAmountUsd = siblings.reduce((sum, x) => sum + x.amountUsd, 0);
                    const hasClosedRegister = siblings.some((x) => x.cashRegisterStatus === CashStatus.CLOSED);
                    paymentGroups.push({
                        groupKey: `bulk-${p.id}`,
                        isBulk: true,
                        paymentIds: siblings.map((s) => s.id),
                        date: p.date,
                        totalAmount: Number(totalAmount.toFixed(2)),
                        totalAmountUsd: Number(totalAmountUsd.toFixed(2)),
                        currency: p.currency,
                        paymentMethodName: p.paymentMethodName,
                        reference: p.reference,
                        paymentProofUrl: siblings.find((s) => s.paymentProofUrl)?.paymentProofUrl || null,
                        cashRegisterId: p.cashRegisterId,
                        cashRegisterStatus: p.cashRegisterStatus,
                        hasClosedRegister,
                        isVoided: siblings.every((s) => s.isVoided),
                        voidedAt: p.voidedAt,
                        voidReason: p.voidReason,
                        voidedByName: p.voidedByName,
                        allocations: siblings
                            .sort((a, b) => a.receiptNumber - b.receiptNumber)
                            .map((s) => ({
                                paymentId: s.id,
                                saleId: s.saleId,
                                receiptNumber: s.receiptNumber,
                                amount: s.amount,
                                amountUsd: s.amountUsd,
                                isVoided: s.isVoided,
                            })),
                    });
                } else {
                    visited.add(p.id);
                    paymentGroups.push({
                        groupKey: `pay-${p.id}`,
                        isBulk: false,
                        paymentIds: [p.id],
                        date: p.date,
                        totalAmount: p.amount,
                        totalAmountUsd: p.amountUsd,
                        currency: p.currency,
                        paymentMethodName: p.paymentMethodName,
                        reference: p.reference,
                        paymentProofUrl: p.paymentProofUrl,
                        cashRegisterId: p.cashRegisterId,
                        cashRegisterStatus: p.cashRegisterStatus,
                        hasClosedRegister: p.cashRegisterStatus === CashStatus.CLOSED,
                        isVoided: p.isVoided,
                        voidedAt: p.voidedAt,
                        voidReason: p.voidReason,
                        voidedByName: p.voidedByName,
                        allocations: [
                            {
                                paymentId: p.id,
                                saleId: p.saleId,
                                receiptNumber: p.receiptNumber,
                                amount: p.amount,
                                amountUsd: p.amountUsd,
                                isVoided: p.isVoided,
                            },
                        ],
                    });
                }
            }

            return {
                status: 200,
                message: 'Expediente del cliente obtenido',
                data: {
                    client: {
                        ...client,
                        currentDebt: Number(currentDebt.toFixed(2)),
                    },
                    summary: {
                        totalPurchased: Number(totalPurchased.toFixed(2)),
                        totalPaid: Number(totalPaid.toFixed(2)),
                        currentDebt: Number(currentDebt.toFixed(2)),
                        overdueBalance: Number(overdueBalance.toFixed(2)),
                        counts,
                    },
                    sales: mappedSales,
                    paymentGroups,
                },
            };
        } catch (error: any) {
            console.error('Error en getClientHistory:', error);
            return { status: 500, message: error.message || 'Error interno al obtener historial del cliente', data: null };
        }
    }

    async voidClientBulkPayment(
        businessId: number,
        clientId: number,
        paymentIds: number[],
        actor: { memberId: number; roleCode?: string; isSuperAdmin?: boolean },
        reason?: string
    ) {
        try {
            const cleanReason = (reason || '').trim();
            if (cleanReason.length < 5) {
                return {
                    status: 400,
                    message: 'Debes indicar el motivo de la anulación (mínimo 5 caracteres).',
                    data: null,
                };
            }

            const isOwnerOrSuper = Boolean(actor.isSuperAdmin) || actor.roleCode === 'OWNER';

            const result = await prisma.$transaction(async (tx) => {
                const business = await tx.business.findUnique({
                    where: { id: businessId },
                    select: { copExchangeRate: true },
                });

                const payments = await tx.salePayment.findMany({
                    where: {
                        id: { in: paymentIds },
                        sale: { businessId, clientId },
                    },
                    include: {
                        paymentMethod: { select: { name: true, currency: true } },
                        exchangeRate: { select: { rate: true } },
                        cashRegister: { select: { id: true, status: true } },
                        sale: {
                            include: {
                                installments: { orderBy: [{ dueDate: 'asc' }, { number: 'asc' }] },
                            },
                        },
                    },
                });

                if (payments.length === 0) {
                    throw new BusinessError('No se encontraron los abonos especificados para este cliente.', 404);
                }

                const activePayments = payments.filter((p) => !p.voidedAt);
                if (activePayments.length === 0) {
                    throw new BusinessError('Estos abonos ya fueron anulados anteriormente.', 400);
                }

                const hasClosedRegister = activePayments.some((p) => p.cashRegister?.status === CashStatus.CLOSED);
                if (hasClosedRegister && !isOwnerOrSuper) {
                    throw new BusinessError(
                        'Al menos uno de los tramos pertenece a una caja ya cerrada. Solo el Dueño puede anular este abono global.',
                        403
                    );
                }

                const cancelledSale = activePayments.find((p) => p.sale.status === SaleStatus.CANCELLED);
                if (cancelledSale) {
                    throw new BusinessError(
                        `La factura #${cancelledSale.sale.receiptNumber} ya está anulada. No se puede revertir este abono en bloque.`,
                        400
                    );
                }

                // Agrupar tramos por factura
                const bySale = new Map<number, typeof activePayments>();
                for (const p of activePayments) {
                    const list = bySale.get(p.saleId) || [];
                    list.push(p);
                    bySale.set(p.saleId, list);
                }

                let totalVoidedUsd = new Decimal(0);
                const revertedSales: Array<{
                    saleId: number;
                    receiptNumber: number;
                    revertedUsd: number;
                    newBalance: number;
                    newStatus: PaymentStatus;
                }> = [];

                const now = new Date();
                for (const [saleId, salePayments] of bySale.entries()) {
                    const sale = salePayments[0].sale;
                    let saleVoidedUsd = new Decimal(0);

                    for (const p of salePayments) {
                        const pUsd = convertPaymentToUsd({
                            amount: p.amount,
                            currency: p.paymentMethod.currency,
                            exchangeRate: p.exchangeRate.rate,
                            copExchangeRate: (business as any)?.copExchangeRate,
                            storedAmountUsd: p.amountUsd,
                        });
                        saleVoidedUsd = saleVoidedUsd.add(pUsd);
                        totalVoidedUsd = totalVoidedUsd.add(pUsd);

                        await tx.salePayment.updateMany({
                            where: { id: p.id, voidedAt: null },
                            data: {
                                voidedAt: now,
                                voidedByMemberId: actor.memberId,
                                voidReason: cleanReason,
                            },
                        });
                    }

                    const activePaymentsCount = await tx.salePayment.count({
                        where: { saleId, voidedAt: null },
                    });

                    const { newBalance, newStatus } = computeRevertedBalanceAndStatus({
                        totalDocumentAmount: new Decimal(sale.totalAmount),
                        currentRemainingBalance: new Decimal(sale.remainingBalance),
                        voidedUsd: saleVoidedUsd,
                        activePaymentsCount,
                    });

                    await tx.sale.update({
                        where: { id: saleId },
                        data: {
                            remainingBalance: newBalance,
                            paymentStatus: newStatus,
                        },
                    });

                    if (sale.conditions === Conditions.CREDIT && sale.installments.length > 0) {
                        const instUpdates = computeInstallmentRebuildUpdates(sale.installments, newBalance);
                        for (const u of instUpdates) {
                            await tx.saleInstallment.update({
                                where: { id: u.id },
                                data: {
                                    amountPaid: u.amountPaid,
                                    status: u.status,
                                    paidAt: u.paidAt,
                                },
                            });
                        }
                    }

                    revertedSales.push({
                        saleId,
                        receiptNumber: sale.receiptNumber,
                        revertedUsd: Number(saleVoidedUsd.toFixed(2)),
                        newBalance: Number(newBalance.toFixed(2)),
                        newStatus,
                    });
                }

                const syncedDebt = await computeClientDebt(tx, { businessId, clientId });
                await tx.client.update({
                    where: { id: clientId },
                    data: { currentDebt: syncedDebt },
                });

                return {
                    voidedCount: activePayments.length,
                    totalVoidedUsd: Number(totalVoidedUsd.toFixed(2)),
                    newClientDebt: Number(syncedDebt.toFixed(2)),
                    wasClosedRegister: hasClosedRegister,
                    revertedSales,
                };
            });

            return {
                status: 200,
                message: result.wasClosedRegister
                    ? `Abono global anulado ($${result.totalVoidedUsd.toFixed(2)}). ${result.revertedSales.length} factura(s) volvieron a Cobrar y el cierre histórico quedó auditado.`
                    : `Abono global anulado ($${result.totalVoidedUsd.toFixed(2)}). ${result.revertedSales.length} factura(s) volvieron a Cobrar con cuotas actualizadas.`,
                data: result,
            };
        } catch (error: any) {
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            console.error('Error en voidClientBulkPayment:', error);
            return { status: 500, message: error.message || 'Error interno al anular abono global', data: null };
        }
    }

    async removeLateFee(businessId: number, saleId: number, installmentId: number) {
        try {
            return await prisma.$transaction(async (tx) => {
                const sale = await tx.sale.findUnique({
                    where: { id: saleId, businessId }
                });

                if (!sale) {
                    throw new BusinessError('Venta no encontrada', 404);
                }

                const installment = await tx.saleInstallment.findFirst({
                    where: { id: installmentId, saleId }
                });

                if (!installment) {
                    throw new BusinessError('Cuota no encontrada', 404);
                }

                if (!installment.isLateFeeApplied || new Decimal(installment.lateFeeAmount).lte(0)) {
                    throw new BusinessError('Esta cuota no tiene un recargo por mora aplicado.', 400);
                }

                const lateFeeDecimal = new Decimal(installment.lateFeeAmount);
                const newInstallmentAmount = new Decimal(installment.amount).sub(lateFeeDecimal);

                // No permitir revertir si el cliente ya pagó ese dinero
                if (new Decimal(installment.amountPaid).gt(newInstallmentAmount)) {
                    throw new BusinessError('No se puede anular la mora porque ya se registraron pagos sobre ese monto.', 400);
                }

                // Actualizar la cuota
                await tx.saleInstallment.update({
                    where: { id: installmentId },
                    data: {
                        amount: newInstallmentAmount,
                        lateFeeAmount: new Decimal(0),
                        lateFeePercentage: new Decimal(0),
                        isLateFeeApplied: false
                    }
                });

                // Actualizar la venta
                const updatedTotalAmount = new Decimal(sale.totalAmount).sub(lateFeeDecimal);
                const updatedRemainingBalance = new Decimal(sale.remainingBalance).sub(lateFeeDecimal);

                await tx.sale.update({
                    where: { id: saleId },
                    data: {
                        totalAmount: updatedTotalAmount,
                        remainingBalance: updatedRemainingBalance
                    }
                });

                return {
                    status: 200,
                    message: `Mora de $${lateFeeDecimal} exonerada / retirada de la cuota #${installment.number}`,
                    data: {
                        saleId,
                        installmentId,
                        newInstallmentAmount: newInstallmentAmount.toNumber(),
                        newTotalAmount: updatedTotalAmount.toNumber(),
                        newRemainingBalance: updatedRemainingBalance.toNumber()
                    }
                };
            });
        } catch (error: any) {
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            console.error('Error al retirar mora:', error);
            return { status: 500, message: error.message || 'Error al retirar mora', data: null };
        }
    }

    async cancel(businessId: number, saleId: number, memberId: number, reason: string) {
        try {
            await prisma.$transaction(async (tx) => {
                // 1. Bloquear y validar la venta
                const sale = await tx.sale.findUniqueOrThrow({
                    where: { id: saleId, businessId },
                    include: { 
                        items: { 
                            include: { 
                                lotAllocations: { 
                                    include: { 
                                        stockLot: { select: { id: true, productId: true, depotId: true, lotCost: true } } 
                                    } 
                                },
                                product: { select: { id: true, type: true } },
                                productPresentation: { select: { factor: true } }
                            } 
                        },
                        creditNotes: true,
                        payments: { where: { voidedAt: null } } // Solo devolver pagos activos (no anulados)
                    }
                });

                // 2. Validaciones Estrictas
                if (sale.status === SaleStatus.CANCELLED) {
                    throw new BusinessError('La venta ya está anulada', 400);
                }

                // CRÍTICO: No permitir anular si ya hay notas de crédito (devoluciones parciales)
                // Si ya devolvió algo, debe terminar de devolver el resto, no anular.
                if (sale.creditNotes.length > 0) {

                    throw new BusinessError('No se puede anular una venta con devoluciones previas. Debe realizar una devolución total.', 400);
                }

                // 3. Generar Nota de Crédito Automática (Para auditoría fiscal/contable)
                // Aunque se anule, debe quedar rastro del movimiento de inventario y dinero.
                const nextCnNumber = (await tx.creditNote.count({ where: { businessId } })) + 1;
                
                const creditNote = await tx.creditNote.create({
                    data: {
                        businessId,
                        saleId: sale.id,
                        number: nextCnNumber,
                        reason: `ANULACIÓN DE VENTA: ${reason}`,
                        totalAmount: sale.totalAmount, // Monto total original
                        items: {
                            create: sale.items.map(item => ({
                                productId: item.productId,
                                quantity: item.quantity,
                                unitPrice: item.unitPrice,
                                subTotal: new Decimal(item.quantity).mul(item.unitPrice),
                                returnToStock: true // En anulación SIEMPRE regresa al stock
                            }))
                        }
                    }
                });

                // 4. Restaurar Inventario (Stock Físico y Kardex)
                for (const item of sale.items) {
                    // Restauración por asignaciones de lotes registradas
                    if (item.lotAllocations.length > 0) {
                        for (const allocation of item.lotAllocations) {
                            // Restaurar Stock Físico en el Lote
                            const updatedStockLot = await tx.stockLot.update({
                                where: { id: allocation.stockLotId },
                                data: { quantity: { increment: allocation.quantity } }
                            });

                            // Kardex: Entrada por Anulación
                            await tx.stockMovement.create({
                                data: {
                                    businessId,
                                    memberId,
                                    productId: allocation.stockLot?.productId || item.productId,
                                    depotId: allocation.stockLot.depotId,
                                    type: MovementType.IN,
                                    quantity: allocation.quantity,
                                    reason: `Anulación Venta #${sale.receiptNumber}`,
                                    stockLotId: updatedStockLot.id,
                                    historicalCost: updatedStockLot.lotCost
                                }
                            });
                        }
                    } else if (item.product && item.product.type !== ProductType.SERVICE) {
                        // Respaldo de seguridad: si el producto físico no tenía asignaciones de lote explícitas
                        const factor = item.productPresentation?.factor ? Number(item.productPresentation.factor) : 1;
                        const totalUnits = new Decimal(item.quantity).mul(factor);

                        const targetLot = await tx.stockLot.findFirst({
                            where: { productId: item.productId, depot: { businessId } },
                            orderBy: { id: 'desc' }
                        });

                        if (targetLot) {
                            const updatedStockLot = await tx.stockLot.update({
                                where: { id: targetLot.id },
                                data: { quantity: { increment: totalUnits } }
                            });

                            await tx.stockMovement.create({
                                data: {
                                    businessId,
                                    memberId,
                                    productId: item.productId,
                                    depotId: targetLot.depotId,
                                    type: MovementType.IN,
                                    quantity: totalUnits,
                                    reason: `Anulación Venta #${sale.receiptNumber} (Restauración de Stock)`,
                                    stockLotId: updatedStockLot.id,
                                    historicalCost: updatedStockLot.lotCost
                                }
                            });
                        }
                    }
                }

                // 5. Reversar Pagos y Desvincular de la Caja Registradora
                // Para que el cuadre de caja sea 100% exacto, se remueve el cashRegisterId de los cobros de la venta
                await tx.salePayment.updateMany({
                    where: { saleId: sale.id },
                    data: { cashRegisterId: null }
                });

                for (const payment of sale.payments) {
                    await tx.creditNotePayment.create({
                        data: {
                            creditNoteId: creditNote.id,
                            paymentMethodId: payment.paymentMethodId,
                            amount: payment.amount,
                            exchangeRateId: payment.exchangeRateId,
                            cashRegisterId: null, // Desvinculado para no generar descuadres negativos dobles
                            reference: `Reverso Anulación Venta #${sale.receiptNumber}`
                        }
                    });
                }

                // 6. Actualizar Estado FINAL de la Venta
                await tx.sale.update({
                    where: { id: sale.id },
                    data: {
                        status: SaleStatus.CANCELLED,
                        remainingBalance: 0,
                        paymentStatus: PaymentStatus.REFUNDED,
                        commissionAmount: 0,
                        managerCommissionAmount: 0
                    }
                });

                // 7. Sincronizar Estado Financiero del Cliente (Deuda)
                // Fuente de verdad: sumatoria de saldos pendientes en ventas NO anuladas.
                const syncedDebt = await computeClientDebt(tx, { businessId, clientId: sale.clientId });

                await tx.client.update({
                    where: { id: sale.clientId },
                    data: { currentDebt: syncedDebt }
                });
                
                return creditNote;
            });
            
            return { status: 200, message: 'Venta anulada exitosamente', data: null };

        } catch (error) {
            console.error('Error al anular venta:', error);
            if (error instanceof BusinessError) {
                return { status: error.status, message: error.message, data: null };
            }
            return { status: 500, message: 'Error interno al anular la venta', data: null };
        }
    }

    /**
     * Confirma la emisión fiscal SENIAT de una venta.
     * Exclusivo para empresas con plan PREMIUM o ENTERPRISE.
     * Previene duplicación de facturas fiscales ante el SENIAT.
     */
    async confirmFiscalPrint(
        businessId: number,
        saleId: number,
        data: { fiscalInvoiceNumber: string; fiscalPrinterSerial?: string }
    ) {
        try {
            // 1. Validar suscripción PREMIUM o ENTERPRISE de la empresa
            const subscription = await prisma.subscription.findUnique({
                where: { businessId },
                include: { plan: true }
            });

            const isPremiumOrEnterprise = subscription && (
                subscription.planType === 'PREMIUM' ||
                subscription.planType === 'ENTERPRISE' ||
                subscription.plan?.name?.toUpperCase().includes('PREMIUM') ||
                subscription.plan?.name?.toUpperCase().includes('ENTERPRISE')
            );

            if (!isPremiumOrEnterprise) {
                return {
                    status: 403,
                    message: 'La emisión de facturación fiscal SENIAT está reservada exclusivamente para planes PREMIUM o ENTERPRISE.',
                    data: null
                };
            }

            // 2. Verificar existencia de la venta
            const sale = await prisma.sale.findFirst({
                where: { id: saleId, businessId }
            });

            if (!sale) {
                return { status: 404, message: 'Venta no encontrada', data: null };
            }

            if (sale.status === SaleStatus.CANCELLED) {
                return { status: 400, message: 'No se puede emitir factura fiscal para una venta anulada', data: null };
            }

            // 3. Blindaje Anti-Duplicados (Idempotencia Fiscal SENIAT)
            if (sale.fiscalStatus === 'PRINTED') {
                return {
                    status: 409,
                    message: `Esta venta ya posee la Factura Fiscal #${sale.fiscalInvoiceNumber} emitida previamente. No se permite duplicar facturación ante el SENIAT.`,
                    data: {
                        id: sale.id,
                        fiscalInvoiceNumber: sale.fiscalInvoiceNumber,
                        fiscalPrinterSerial: sale.fiscalPrinterSerial,
                        fiscalStatus: sale.fiscalStatus,
                        fiscalPrintedAt: sale.fiscalPrintedAt
                    }
                };
            }

            // 4. Actualizar estado fiscal
            const updatedSale = await prisma.sale.update({
                where: { id: saleId },
                data: {
                    fiscalInvoiceNumber: data.fiscalInvoiceNumber,
                    fiscalPrinterSerial: data.fiscalPrinterSerial || null,
                    fiscalStatus: 'PRINTED',
                    fiscalPrintedAt: new Date()
                }
            });

            return {
                status: 200,
                message: `Factura Fiscal SENIAT #${data.fiscalInvoiceNumber} registrada exitosamente`,
                data: {
                    id: updatedSale.id,
                    fiscalInvoiceNumber: updatedSale.fiscalInvoiceNumber,
                    fiscalPrinterSerial: updatedSale.fiscalPrinterSerial,
                    fiscalStatus: updatedSale.fiscalStatus,
                    fiscalPrintedAt: updatedSale.fiscalPrintedAt
                }
            };
        } catch (error) {
            console.error('Error al registrar confirmación fiscal:', error);
            return { status: 500, message: 'Error interno al registrar confirmación fiscal', data: null };
        }
    }

    /**
     * 💳 CAMBIAR MÉTODO DE PAGO (Exclusivo Administradores)
     * Reclasifica el método de cobro en un SalePayment existente.
     * Recalcula montos si cambia de divisa (USD ↔ VES) y actualiza automáticamente los reportes de caja.
     */
    async changePaymentMethod(
        businessId: number,
        saleId: number,
        userId: number,
        data: {
            paymentId?: number;
            newPaymentMethodId: number;
            newReference?: string;
            reason?: string;
        }
    ) {
        try {
            // 1. Verificar permisos de Administrador / Propietario
            const member = await prisma.businessMember.findFirst({
                where: { businessId, userId, isActive: true },
                include: {
                    role: { select: { code: true, name: true } },
                    user: { select: { isSuperAdmin: true } }
                }
            });

            const isSuperAdmin = member
                ? Boolean(member.user?.isSuperAdmin)
                : Boolean((await prisma.user.findUnique({ where: { id: userId }, select: { isSuperAdmin: true } }))?.isSuperAdmin);
            const roleCode = member?.role?.code || (isSuperAdmin ? 'OWNER' : '');
            const hasSettingsEdit = member
                ? await canAccessBusinessPermission(roleCode, 'BUSINESS_SETTINGS_EDIT', false, {
                    businessId,
                    memberId: member.id,
                    roleId: member.roleId,
                })
                : false;
            const isAdmin = isSuperAdmin || roleCode === 'ADMIN' || roleCode === 'OWNER' || roleCode === 'MANAGER' || hasSettingsEdit;

            if (!isAdmin) {
                return {
                    status: 403,
                    message: 'Operación denegada. Solo un Administrador, Gerente o Propietario puede cambiar el método de pago.',
                    data: null
                };
            }

            // 2. Buscar la venta con sus pagos y método actual
            const sale = await prisma.sale.findUnique({
                where: { id: saleId },
                include: {
                    payments: {
                        where: { voidedAt: null },
                        include: {
                            paymentMethod: true,
                            exchangeRate: true
                        }
                    },
                    exchangeRate: true
                }
            });

            if (!sale || sale.businessId !== businessId) {
                return {
                    status: 404,
                    message: 'Venta no encontrada en este negocio.',
                    data: null
                };
            }

            if (sale.status === 'CANCELLED') {
                return {
                    status: 400,
                    message: 'No se puede modificar el método de pago de una venta anulada.',
                    data: null
                };
            }

            if (!sale.payments || sale.payments.length === 0) {
                return {
                    status: 400,
                    message: 'Esta venta no tiene cobros registrados.',
                    data: null
                };
            }

            // 3. Determinar el pago objetivo
            let targetPayment = null;
            if (data.paymentId) {
                targetPayment = sale.payments.find(p => p.id === data.paymentId);
                if (!targetPayment) {
                    return {
                        status: 404,
                        message: `El cobro con ID ${data.paymentId} no pertenece a esta venta.`,
                        data: null
                    };
                }
            } else {
                if (sale.payments.length === 1) {
                    targetPayment = sale.payments[0];
                } else {
                    return {
                        status: 400,
                        message: 'La venta tiene múltiples pagos. Debes especificar el ID del cobro a modificar.',
                        data: null
                    };
                }
            }

            // 4. Buscar el nuevo método de pago
            const newMethod = await prisma.paymentMethod.findUnique({
                where: { id: data.newPaymentMethodId }
            });

            if (!newMethod || !newMethod.isActive) {
                return {
                    status: 400,
                    message: 'El nuevo método de pago seleccionado no existe o está inactivo.',
                    data: null
                };
            }

            // 5. Recalcular el monto si cambian las divisas
            const oldMethod = targetPayment.paymentMethod;
            let newAmount = new Decimal(targetPayment.amount);

            // Tasa de cambio utilizada en este cobro o la venta
            const rawRate = targetPayment.exchangeRate?.rate || sale.exchangeRate?.rate;
            const rate = rawRate ? new Decimal(rawRate) : new Decimal(1);

            if (oldMethod.currency !== newMethod.currency) {
                const biz = await prisma.business.findUnique({ where: { id: businessId }, select: { copExchangeRate: true } });
                const copRate = (biz as any)?.copExchangeRate ? new Decimal((biz as any).copExchangeRate) : new Decimal(4000);

                // Paso 1: Convertir monto anterior a base USD
                let baseUsd = new Decimal(targetPayment.amount);
                if (oldMethod.currency === 'VES') {
                    if (rate.lte(0)) {
                        return { status: 400, message: 'Tasa de cambio VES inválida.', data: null };
                    }
                    baseUsd = baseUsd.div(rate);
                } else if (oldMethod.currency === 'COP') {
                    if (copRate.lte(0)) {
                        return { status: 400, message: 'Tasa de cambio COP inválida.', data: null };
                    }
                    baseUsd = baseUsd.div(copRate);
                }

                // Paso 2: Convertir base USD a nueva moneda
                if (newMethod.currency === 'USD') {
                    newAmount = baseUsd.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                } else if (newMethod.currency === 'VES') {
                    if (rate.lte(0)) {
                        return { status: 400, message: 'Tasa de cambio VES inválida.', data: null };
                    }
                    newAmount = baseUsd.mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                } else if (newMethod.currency === 'COP') {
                    if (copRate.lte(0)) {
                        return { status: 400, message: 'Tasa de cambio COP inválida.', data: null };
                    }
                    newAmount = baseUsd.mul(copRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
            }

            // 6. Actualizar en Base de Datos de forma atómica
            await prisma.$transaction(async (tx) => {
                await tx.salePayment.update({
                    where: { id: targetPayment.id },
                    data: {
                        paymentMethodId: newMethod.id,
                        amount: newAmount,
                        ...(newMethod.currency === 'USD'
                            ? { amountUsd: newAmount }
                            : targetPayment.amountUsd === null
                                ? {}
                                : {}),
                        reference: data.newReference !== undefined ? data.newReference : targetPayment.reference
                    }
                });
            });

            // 7. Retornar venta actualizada
            const refreshedSale = await this.findOne(businessId, saleId);
            return {
                status: 200,
                message: `Método de pago actualizado exitosamente a "${newMethod.name}".`,
                data: refreshedSale.data
            };

        } catch (error) {
            console.error('Error en changePaymentMethod:', error);
            return {
                status: 500,
                message: 'Error interno del servidor al actualizar método de pago de la venta.',
                data: null
            };
        }
    }
}
