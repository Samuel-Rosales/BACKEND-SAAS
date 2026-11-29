import { prisma } from '@/configs';
import { AiChatAction, AiUserContext, ToolExecutionResult } from '../ai.interface';
import { canAccessBusinessPermission, resolveBusinessExchangeRate } from '@/utils';
import { CashStatus, Currency, ProductType, MovementType, InstallmentStatus, Conditions, SaleType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';

import {
    stripAccents,
    getSearchVariants,
    getLocalDateStr,
    parseDateRange,
    findBusinessClientCandidates,
    resolveBusinessClient,
    listActiveStorePaymentMethods,
    resolveStorePaymentMethod,
    salesStatsService,
    collectionsReportService,
    commissionReportService,
    financialReportService,
    depositsReportService,
    saleService,
    expenseService,
    resolveActiveMemberForUser,
    AiToolExecutionContext
} from './shared';

export const SALES_TOOL_DECLARATIONS = [
    {
        name: 'consultar_resumen_ventas',
        description: 'Consulta el resumen ejecutivo y totales de ventas del negocio para un rango de fechas. Proporciona monto total en USD, número de ventas realizadas y desglose por método de pago.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio formato YYYY-MM-DD. Si es hoy, usar fecha de hoy.' },
                toDate: { type: 'STRING', description: 'Fecha fin formato YYYY-MM-DD. Si es hoy, usar fecha de hoy.' }
            },
            required: ['fromDate', 'toDate']
        }
    },
    {
        name: 'generar_pdf_ventas',
        description: 'Genera el enlace de descarga del documento oficial PDF de ventas para el negocio en un rango de fechas.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio formato YYYY-MM-DD' },
                toDate: { type: 'STRING', description: 'Fecha fin formato YYYY-MM-DD' }
            },
            required: ['fromDate', 'toDate']
        }
    },
    {
        name: 'consultar_ventas_por_producto',
        description: 'Consulta cuántas unidades se han vendido de un producto específico o tipo de artículo (ej: "neveras", "arroz", "aceite", "hamburguesa") en una fecha o rango, junto con el monto total facturado en USD y desglose.',
        parameters: {
            type: 'OBJECT',
            properties: {
                searchTerm: { type: 'STRING', description: 'Nombre o término del producto a buscar (ej: "nevera", "harina", "cerveza").' },
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD. Opcional, por defecto hoy.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD. Opcional, por defecto hoy.' }
            },
            required: ['searchTerm']
        }
    },
    {
        name: 'consultar_top_productos_mas_vendidos',
        description: 'Consulta el ranking de los productos más vendidos de la empresa en un rango de fechas, ordenados por unidades vendidas y recaudación en USD.',
        parameters: {
            type: 'OBJECT',
            properties: {
                limit: { type: 'NUMBER', description: 'Cantidad de productos en el ranking (ej: 5 o 10). Por defecto 5.' },
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD.' }
            }
        }
    },
    {
        name: 'consultar_ultimas_ventas',
        description: 'Consulta las últimas ventas registradas en la empresa, mostrando cliente, monto total, estado de pago y productos vendidos.',
        parameters: {
            type: 'OBJECT',
            properties: {
                limit: { type: 'NUMBER', description: 'Cantidad de ventas recientes a consultar. Por defecto 5.' }
            }
        }
    },
    {
        name: 'consultar_datos_empresa',
        description: 'Consulta la información de la empresa actual (nombre comercial, RIF, teléfono, dirección).',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'consultar_top_clientes',
        description: 'Consulta el ranking de los clientes estrella que más compras han realizado en el negocio (ordenados por volumen total comprado en USD y número de pedidos).',
        parameters: {
            type: 'OBJECT',
            properties: {
                limit: { type: 'NUMBER', description: 'Cantidad de clientes en el ranking. Por defecto 5.' },
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD.' }
            }
        }
    },
    {
        name: 'consultar_cotizaciones_presupuestos',
        description: 'Consulta las cotizaciones o presupuestos emitidos a clientes, montos totales cotizados y estados (pendientes, aprobados, rechazados).',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD.' }
            }
        }
    },
    {
        name: 'ejecutar_crear_venta',
        description: 'Prepara (pre-venta) o procesa una venta real en Guardián (POS). REGLAS OBLIGATORIAS ANTI-AZAR: 1) NUNCA inventes clientSearch ni paymentMethodName ni condition si el usuario no los dijo explícitamente; pásalos vacíos si faltan para que el sistema devuelva las preguntas y opciones reales de la tienda. 2) Si el usuario dice solo "véndeme X", llama a esta herramienta sin inventar datos y con confirmed=false; la herramienta validará stock/productos y preguntará qué cliente, si es contado o crédito y con qué método de pago. 3) Usa confirmed=true ÚNICAMENTE después de mostrar el resumen de pre-venta y recibir confirmación explícita del usuario.',
        parameters: {
            type: 'OBJECT',
            properties: {
                items: {
                    type: 'ARRAY',
                    description: 'Lista de productos a vender.',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            productSearch: { type: 'STRING', description: 'Nombre exacto o parcial del producto a vender.' },
                            quantity: { type: 'NUMBER', description: 'Cantidad de unidades a vender (ej: 1, 2, 5).' },
                            unitPriceUSD: { type: 'NUMBER', description: 'Precio unitario personalizado en dólares USD si el usuario lo especificó. Opcional.' }
                        },
                        required: ['productSearch', 'quantity']
                    }
                },
                clientSearch: { type: 'STRING', description: 'Nombre, cédula o teléfono del cliente, o "Consumidor Final" SOLO si el usuario lo pidió o confirmó explícitamente. NO inventar.' },
                condition: { type: 'STRING', description: 'Condición: "CASH" para contado o "CREDIT" para crédito. NO asumir si no está claro en el mensaje.' },
                paymentMethodName: { type: 'STRING', description: 'Método de pago indicado por el usuario (ej: "Efectivo Dólares", "Efectivo Bolívares", "Pago Móvil", "Punto de Venta", "Zelle"). NO asumir si es contado y no se indicó.' },
                depotName: { type: 'STRING', description: 'Nombre del almacén o depósito si la tienda tiene múltiples depósitos y el usuario especificó uno.' },
                discountUSD: { type: 'NUMBER', description: 'Descuento global en dólares USD. Opcional, por defecto 0.' },
                reference: { type: 'STRING', description: 'Referencia bancaria o nota de comprobante. Opcional.' },
                creditDays: { type: 'NUMBER', description: 'Si la venta es a crédito, días de plazo para pagar (ej: 15 o 30). Opcional, por defecto 15.' },
                confirmed: { type: 'BOOLEAN', description: 'Obligatorio false en el primer paso para mostrar pre-venta y pedir confirmación. Pasar true ÚNICAMENTE tras confirmación explícita del usuario.' }
            },
            required: ['items']
        }
    }
];

export async function executeSalesTool(
    toolName: string,
    args: any,
    ctx: AiToolExecutionContext
): Promise<ToolExecutionResult | null> {
    const { businessId, tzOffset, defaultDate, userId, resolvedContext } = ctx;
    const effectiveUserId = ctx.effectiveUserId ?? userId ?? resolvedContext?.userId;

    switch (toolName) {
        case 'consultar_resumen_ventas': {
            const fromDate = args?.fromDate || defaultDate;
            const toDate = args?.toDate || fromDate;
            const res = await salesStatsService.getDetailedReport(businessId, { fromDate, toDate, tzOffset });
            return {
                data: {
                    periodo: `${fromDate} al ${toDate}`,
                    resultado: res.status === 200 ? res.data : { error: res.message }
                }
            };
        }

        case 'generar_pdf_ventas': {
            const fromDate = args?.fromDate || defaultDate;
            const toDate = args?.toDate || fromDate;
            const endpoint = `/report/sales/pdf?fromDate=${fromDate}&toDate=${toDate}&tzOffset=${tzOffset}`;
            const action: AiChatAction = {
                type: 'DOWNLOAD_PDF',
                label: `📄 Descargar Reporte PDF de Ventas (${fromDate} - ${toDate})`,
                endpoint,
                filename: `Reporte_Ventas_${fromDate}_${toDate}.pdf`,
                params: { fromDate, toDate }
            };
            return {
                data: {
                    status: 'PDF_READY',
                    mensaje: `Reporte PDF de ventas generado exitosamente para el período ${fromDate} a ${toDate}.`,
                    enlace_descarga: endpoint
                },
                action
            };
        }

        case 'consultar_ventas_por_producto': {
            const searchTerm = String(args?.searchTerm || '').trim();
            const { fromStr, toStr, startDate, endDate } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);

            const cleanTerm = searchTerm.toLowerCase().trim();
            const searchVariants = new Set<string>();
            if (cleanTerm) {
                searchVariants.add(cleanTerm);
                if (cleanTerm.endsWith('es') && cleanTerm.length > 3) {
                    searchVariants.add(cleanTerm.slice(0, -2));
                }
                if (cleanTerm.endsWith('s') && cleanTerm.length > 2) {
                    searchVariants.add(cleanTerm.slice(0, -1));
                }
                const words = cleanTerm.split(/\s+/).filter(w => w.length > 2);
                for (const w of words) {
                    searchVariants.add(w);
                    if (w.endsWith('es') && w.length > 3) searchVariants.add(w.slice(0, -2));
                    if (w.endsWith('s') && w.length > 2) searchVariants.add(w.slice(0, -1));
                }
            }

            const orConditions = Array.from(searchVariants).map(term => ({
                name: { contains: term, mode: 'insensitive' as const }
            }));

            const saleItems = await prisma.saleItem.findMany({
                where: {
                    sale: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        deletedAt: null,
                        createdAt: { gte: startDate, lte: endDate }
                    },
                    product: {
                        OR: orConditions.length > 0 ? orConditions : [{ name: { contains: searchTerm, mode: 'insensitive' } }]
                    }
                },
                include: {
                    product: {
                        select: { id: true, name: true, sku: true, salePrice: true }
                    },
                    sale: {
                        select: { id: true, createdAt: true, client: { select: { name: true } } }
                    }
                }
            });

            const totalUnidadesVendidas = saleItems.reduce((acc, it) => acc + Number(it.quantity), 0);
            const totalDineroUSD = saleItems.reduce((acc, it) => acc + Number(it.subTotal), 0);

            const productsMap = new Map<number, { nombre: string; sku: string; unidades: number; totalUSD: number }>();
            for (const it of saleItems) {
                const current = productsMap.get(it.product.id) || {
                    nombre: it.product.name,
                    sku: it.product.sku || 'S/C',
                    unidades: 0,
                    totalUSD: 0
                };
                current.unidades += Number(it.quantity);
                current.totalUSD += Number(it.subTotal);
                productsMap.set(it.product.id, current);
            }

            return {
                data: {
                    articulo_buscado: searchTerm,
                    periodo: `${fromStr} al ${toStr}`,
                    total_unidades_vendidas: totalUnidadesVendidas,
                    total_monto_facturado_usd: Number(totalDineroUSD.toFixed(2)),
                    productos_coincidentes: Array.from(productsMap.values()).map(p => ({
                        ...p,
                        totalUSD: Number(p.totalUSD.toFixed(2))
                    }))
                }
            };
        }

        case 'consultar_top_productos_mas_vendidos': {
            const limit = Math.min(Number(args?.limit ?? 5), 20);
            const whereSale: any = {
                businessId,
                status: { not: 'CANCELLED' },
                deletedAt: null
            };
            let periodoStr = 'Histórico global del negocio';
            if (args?.fromDate || args?.toDate) {
                const { fromStr, toStr, startDate, endDate } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);
                whereSale.createdAt = { gte: startDate, lte: endDate };
                periodoStr = `${fromStr} al ${toStr}`;
            }

            const grouped = await prisma.saleItem.groupBy({
                by: ['productId'],
                where: {
                    sale: whereSale
                },
                _sum: {
                    quantity: true,
                    subTotal: true
                },
                orderBy: {
                    _sum: {
                        quantity: 'desc'
                    }
                },
                take: limit
            });

            const productIds = grouped.map(g => g.productId);
            const productInfo = await prisma.product.findMany({
                where: { id: { in: productIds } },
                select: { id: true, name: true, sku: true, salePrice: true }
            });
            const infoMap = new Map(productInfo.map(p => [p.id, p]));

            const ranking = grouped.map(g => {
                const p = infoMap.get(g.productId);
                return {
                    producto: p?.name || `Producto #${g.productId}`,
                    sku: p?.sku || 'S/C',
                    unidades_vendidas: Number(g._sum.quantity || 0),
                    monto_total_usd: Number(Number(g._sum.subTotal || 0).toFixed(2))
                };
            });

            return {
                data: {
                    periodo: periodoStr,
                    top_productos: ranking
                }
            };
        }

        case 'consultar_ultimas_ventas': {
            const limit = Math.min(Number(args?.limit ?? 5), 15);
            const sales = await prisma.sale.findMany({
                where: { businessId, status: { not: 'CANCELLED' }, deletedAt: null },
                select: {
                    id: true,
                    totalAmount: true,
                    remainingBalance: true,
                    paymentStatus: true,
                    createdAt: true,
                    client: { select: { name: true } },
                    items: {
                        select: {
                            quantity: true,
                            subTotal: true,
                            product: { select: { name: true } }
                        }
                    }
                },
                orderBy: { createdAt: 'desc' },
                take: limit
            });

            return {
                data: {
                    ultimas_ventas: sales.map(s => ({
                        venta_id: s.id,
                        cliente: s.client?.name || 'Cliente Ocasional',
                        monto_total_usd: Number(s.totalAmount),
                        saldo_pendiente: Number(s.remainingBalance),
                        estado_pago: s.paymentStatus,
                        fecha_hora: s.createdAt.toISOString(),
                        articulos: s.items.map(it => `${Number(it.quantity)}x ${it.product?.name || 'Art.'}`)
                    }))
                }
            };
        }

        case 'consultar_datos_empresa': {
            const business = await prisma.business.findUnique({
                where: { id: businessId },
                select: {
                    id: true,
                    name: true,
                    address: true,
                    closingNotificationPhone: true,
                    currentExchangeRate: true
                }
            });
            return {
                data: business ? {
                    nombre_comercial: business.name,
                    direccion: business.address,
                    telefono_cierre: business.closingNotificationPhone || 'No configurado',
                    tasa_cambio_actual_bs: Number(business.currentExchangeRate)
                } : { mensaje: 'Empresa no encontrada' }
            };
        }

        case 'consultar_top_clientes': {
            const limit = Math.min(Number(args?.limit ?? 5), 20);
            const whereClause: any = {
                businessId,
                status: { not: 'CANCELLED' },
                deletedAt: null
            };
            let periodoStr = 'Histórico global del negocio';
            if (args?.fromDate || args?.toDate) {
                const { fromStr, toStr, startDate, endDate } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);
                whereClause.createdAt = { gte: startDate, lte: endDate };
                periodoStr = `${fromStr} al ${toStr}`;
            }

            const grouped = await prisma.sale.groupBy({
                by: ['clientId'],
                where: whereClause,
                _sum: { totalAmount: true },
                _count: { id: true },
                orderBy: { _sum: { totalAmount: 'desc' } },
                take: limit
            });

            const clientIds = grouped.map(g => g.clientId);
            const clients = await prisma.client.findMany({
                where: { id: { in: clientIds } },
                select: { id: true, name: true, ci: true, phone: true }
            });
            const clientMap = new Map(clients.map(c => [c.id, c]));

            return {
                data: {
                    periodo: periodoStr,
                    top_clientes: grouped.map(g => {
                        const c = clientMap.get(g.clientId);
                        return {
                            cliente: c?.name || `Cliente #${g.clientId}`,
                            cedula_rif: c?.ci || 'N/A',
                            telefono: c?.phone || 'No registrado',
                            total_comprado_usd: Number(Number(g._sum.totalAmount || 0).toFixed(2)),
                            cantidad_pedidos: g._count.id
                        };
                    })
                }
            };
        }

        case 'consultar_cotizaciones_presupuestos': {
            const { fromStr, toStr, startDate, endDate } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);

            const quotations = await prisma.quotation.findMany({
                where: {
                    businessId,
                    deletedAt: null,
                    createdAt: { gte: startDate, lte: endDate }
                },
                include: {
                    client: { select: { name: true, ci: true } }
                },
                orderBy: { createdAt: 'desc' },
                take: 8
            });

            const agg = await prisma.quotation.aggregate({
                where: {
                    businessId,
                    deletedAt: null,
                    createdAt: { gte: startDate, lte: endDate }
                },
                _sum: { totalAmount: true },
                _count: { id: true }
            });

            return {
                data: {
                    periodo: `${fromStr} al ${toStr}`,
                    total_cotizado_usd: Number(Number(agg._sum.totalAmount || 0).toFixed(2)),
                    cantidad_cotizaciones: agg._count.id,
                    cotizaciones_recientes: quotations.map(q => ({
                        recibo_numero: q.receiptNumber,
                        cliente: q.client?.name || 'Cliente Ocasional',
                        monto_total_usd: Number(q.totalAmount),
                        estado: q.status,
                        valido_hasta: q.validUntil ? q.validUntil.toISOString().split('T')[0] : 'Sin fecha límite'
                    }))
                }
            };
        }

        case 'ejecutar_crear_venta': {
            const rawItems = Array.isArray(args?.items) ? args.items : [];
            const clientSearch = String(args?.clientSearch || '').trim();
            const rawCondition = String(args?.condition || '').trim().toUpperCase();
            const paymentMethodName = String(args?.paymentMethodName || '').trim();
            const depotName = String(args?.depotName || '').trim();
            const discountUSD = Number(args?.discountUSD || 0);
            const reference = String(args?.reference || 'Venta por comando Guardián AI').trim();
            const creditDays = Math.max(1, Number(args?.creditDays || 15));
            const confirmed = args?.confirmed === true;

            if (rawItems.length === 0) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'Debes indicar al menos un producto y la cantidad a vender (ej: "Vende 2 Harina Pan").'
                    }
                };
            }

            if (isNaN(discountUSD) || discountUSD < 0) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'El descuento global no puede ser negativo.'
                    }
                };
            }

            // 1. Validar Tasa de Cambio
            const currentRateRecord = await resolveBusinessExchangeRate(businessId, prisma);
            if (!currentRateRecord || Number(currentRateRecord.rate) <= 0) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'No hay una tasa de cambio configurada en el sistema. Configura la tasa antes de realizar ventas.'
                    }
                };
            }
            const rateDec = new Decimal(currentRateRecord.rate);

            // 2. Validar Miembro y Caja Abierta (priorizando la del usuario actual)
            let cashierMember = await resolveActiveMemberForUser(businessId, effectiveUserId);

            let openRegister = cashierMember ? await prisma.cashRegister.findFirst({
                where: { businessId, memberId: cashierMember.id, status: CashStatus.OPEN }
            }) : null;

            if (!openRegister) {
                openRegister = await prisma.cashRegister.findFirst({
                    where: { businessId, status: CashStatus.OPEN }
                });
                if (openRegister) {
                    cashierMember = await prisma.businessMember.findFirst({
                        where: { id: openRegister.memberId },
                        include: {
                            user: { select: { id: true, name: true } },
                            role: { select: { code: true, name: true } }
                        }
                    });
                }
            }

            if (!openRegister || !cashierMember) {
                return {
                    data: {
                        status: 'CAJA_CERRADA',
                        mensaje: '⚠️ No tienes ninguna caja registradora abierta en este momento. Para realizar ventas (tanto por el punto de venta como por Guardián AI), es obligatorio abrir caja en el módulo de Cajas.',
                        accion_requerida: 'Realizar Apertura de Caja'
                    },
                    action: {
                        type: 'NAVIGATE',
                        label: '🏦 Ir a Apertura de Caja',
                        url: '/cash-register'
                    }
                };
            }

            // 3. Cargar Depósitos Activos y Negocio (configuración fiscal / tasa COP)
            const [activeDepots, business, activeMethods] = await Promise.all([
                prisma.depot.findMany({
                    where: { businessId, isActive: true },
                    orderBy: { id: 'asc' }
                }),
                prisma.business.findUnique({
                    where: { id: businessId },
                    select: { ticketConfig: true, copExchangeRate: true }
                }),
                listActiveStorePaymentMethods(businessId)
            ]);

            if (activeDepots.length === 0) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'No se encontró ningún almacén o depósito activo en la empresa.'
                    }
                };
            }

            let selectedDepot = activeDepots[0];
            if (depotName) {
                const normDepot = stripAccents(depotName).toLowerCase().trim();
                const foundDepot = activeDepots.find(d => stripAccents(d.name).toLowerCase().includes(normDepot));
                if (!foundDepot) {
                    return {
                        data: {
                            status: 'DEPOT_NOT_FOUND',
                            mensaje: `No encontré el depósito "${depotName}". Los depósitos activos son: ${activeDepots.map(d => d.name).join(', ')}.`
                        },
                        suggestedOptions: activeDepots.slice(0, 5).map(d => `Despachar desde ${d.name}`)
                    };
                }
                selectedDepot = foundDepot;
            }

            // 4. Buscar y Desambiguar Productos sin elegir al azar
            const normalize = (s: string) => stripAccents(s || '').toLowerCase().trim();
            const processedSaleItems: any[] = [];
            let rawSubTotal = new Decimal(0);
            const itemsWithMeta: Array<{ prod: any; qty: number; unitPrice: Decimal; lineGross: Decimal; depotId: number; depotName: string }> = [];

            for (const item of rawItems) {
                const search = String(item.productSearch || '').trim();
                const qty = Number(item.quantity);

                if (!search || isNaN(qty) || qty <= 0) {
                    return {
                        data: {
                            status: 'INVALID_ARGS',
                            mensaje: 'Cada producto debe tener un nombre válido y una cantidad mayor a 0.'
                        }
                    };
                }

                const searchVariants = getSearchVariants(search);
                const target = normalize(search);

                const candidateProducts = await prisma.product.findMany({
                    where: {
                        businessId,
                        isActive: true,
                        OR: [
                            ...searchVariants.map(term => ({ name: { contains: term, mode: 'insensitive' as const } })),
                            ...searchVariants.map(term => ({ sku: { contains: term, mode: 'insensitive' as const } })),
                            ...searchVariants.map(term => ({ secondaryCode: { contains: term, mode: 'insensitive' as const } }))
                        ]
                    },
                    include: {
                        tax: true,
                        stockLots: {
                            where: {
                                quantity: { gt: 0 },
                                depot: { isActive: true }
                            },
                            include: { depot: { select: { id: true, name: true } } }
                        }
                    }
                });

                if (candidateProducts.length === 0) {
                    return {
                        data: {
                            status: 'PRODUCT_NOT_FOUND',
                            mensaje: `No encontré ningún producto activo con el término "${search}" en el catálogo. Verifica el nombre o código SKU.`
                        }
                    };
                }

                // Buscar coincidencia exacta única por nombre, SKU o código secundario
                const exactMatches = candidateProducts.filter(p =>
                    normalize(p.name) === target
                    || normalize(p.sku || '') === target
                    || normalize(p.secondaryCode || '') === target
                );

                // Si NO hay match exacto y hay múltiples productos candidatos que coinciden -> DESAMBIGUAR con el usuario
                if (exactMatches.length === 0 && candidateProducts.length > 1) {
                    const topCandidates = candidateProducts.slice(0, 6).map(p => {
                        const stockSelected = p.stockLots
                            .filter(l => l.depotId === selectedDepot.id)
                            .reduce((acc, l) => acc + Number(l.quantity), 0);
                        const stockAll = p.stockLots.reduce((acc, l) => acc + Number(l.quantity), 0);
                        return {
                            nombre: p.name,
                            sku: p.sku || 'S/N',
                            precio_usd: Number(p.salePrice),
                            precio_bs: Number(new Decimal(p.salePrice).mul(rateDec).toFixed(2)),
                            stock_deposito_actual: stockSelected,
                            stock_total_empresa: stockAll
                        };
                    });

                    return {
                        data: {
                            status: 'AMBIGUOUS_PRODUCT',
                            termino_buscado: search,
                            mensaje: `Encontré varios productos que coinciden con "${search}". ¿Cuál deseas vender exactamente?`,
                            candidatos: topCandidates
                        },
                        suggestedOptions: topCandidates.slice(0, 5).map(c => c.nombre)
                    };
                }

                const prod = exactMatches.length > 0 ? exactMatches[0] : candidateProducts[0];

                // Evaluar depósito con stock disponible (si el usuario no forzó depósito y el primario no alcanza, buscar en otros activos)
                let itemDepot = selectedDepot;
                let stockInItemDepot = prod.stockLots
                    .filter(l => l.depotId === itemDepot.id)
                    .reduce((acc: number, l: any) => acc + Number(l.quantity), 0);

                if (stockInItemDepot < qty && !depotName && activeDepots.length > 1) {
                    const depotWithEnough = activeDepots.find(d =>
                        prod.stockLots
                            .filter(l => l.depotId === d.id)
                            .reduce((acc: number, l: any) => acc + Number(l.quantity), 0) >= qty
                    );
                    if (depotWithEnough) {
                        itemDepot = depotWithEnough;
                        stockInItemDepot = prod.stockLots
                            .filter(l => l.depotId === itemDepot.id)
                            .reduce((acc: number, l: any) => acc + Number(l.quantity), 0);
                    }
                }

                if (stockInItemDepot < qty) {
                    const otherStock = prod.stockLots.reduce((acc: number, l: any) => acc + Number(l.quantity), 0);
                    return {
                        data: {
                            status: 'STOCK_INSUFICIENTE',
                            mensaje: `Stock insuficiente para "${prod.name}" en ${itemDepot.name}. Solicitaste ${qty} y hay ${stockInItemDepot} disponibles${otherStock > stockInItemDepot ? ` (stock total entre almacenes: ${otherStock})` : ''}.`,
                            producto: prod.name,
                            stock_disponible: stockInItemDepot,
                            solicitado: qty
                        }
                    };
                }

                const customPrice = item.unitPriceUSD !== undefined && item.unitPriceUSD !== null && !isNaN(Number(item.unitPriceUSD)) && Number(item.unitPriceUSD) > 0
                    ? new Decimal(item.unitPriceUSD)
                    : null;
                const unitPrice = customPrice || new Decimal(prod.salePrice);
                const lineGross = unitPrice.mul(qty);
                rawSubTotal = rawSubTotal.add(lineGross);

                itemsWithMeta.push({
                    prod,
                    qty,
                    unitPrice,
                    lineGross,
                    depotId: itemDepot.id,
                    depotName: itemDepot.name
                });
            }

            // 5. Verificar Condición, Cliente y Método de Pago SIN INVENTAR NADA AL AZAR
            const missingRequirements: string[] = [];

            let effectiveCondition: 'CASH' | 'CREDIT' | '' = '';
            if (rawCondition === 'CASH' || rawCondition === 'CONTADO') {
                effectiveCondition = 'CASH';
            } else if (rawCondition === 'CREDIT' || rawCondition === 'CREDITO' || rawCondition === 'CRÉDITO') {
                effectiveCondition = 'CREDIT';
            } else if (paymentMethodName) {
                // Si especificó método de pago explícito (ej. Pago Móvil / Zelle) sin decir crédito, es Contado
                effectiveCondition = 'CASH';
            } else {
                missingRequirements.push('Condición de venta (Contado o Crédito)');
            }

            // Validar Cliente (SIN hacer fallback a orderBy id asc!)
            let client: any = null;
            let willCreateCounterClient = false;
            const normClient = normalize(clientSearch);
            const isExplicitCounter = ['consumidor final', 'mostrador', 'general', 'varios'].includes(normClient);

            if (!clientSearch) {
                missingRequirements.push('Cliente (nombre, cédula o "Consumidor Final")');
            } else if (isExplicitCounter) {
                client = await prisma.client.findFirst({
                    where: {
                        businessId,
                        isActive: true,
                        OR: [
                            { name: { contains: 'Consumidor', mode: 'insensitive' } },
                            { name: { contains: 'Varios', mode: 'insensitive' } },
                            { name: { contains: 'General', mode: 'insensitive' } },
                            { name: { contains: 'Mostrador', mode: 'insensitive' } }
                        ]
                    }
                });
                if (!client) {
                    willCreateCounterClient = true;
                }
            } else {
                const { exactMatch, candidates } = await findBusinessClientCandidates(businessId, clientSearch, false);
                if (candidates.length === 0) {
                    return {
                        data: {
                            status: 'CLIENT_NOT_FOUND',
                            cliente_buscado: clientSearch,
                            mensaje: `No encontré ningún cliente activo llamado "${clientSearch}". Verifica el nombre/cédula o indica si deseas facturarlo a "Consumidor Final".`
                        },
                        suggestedOptions: ['Facturar a Consumidor Final']
                    };
                }
                if (!exactMatch && candidates.length > 1) {
                    const topClients = candidates.slice(0, 5).map(c => ({
                        nombre: c.name,
                        cedula: c.ci || 'N/A',
                        telefono: c.phone || 'S/T',
                        permite_credito: Boolean(c.allowCredit)
                    }));
                    return {
                        data: {
                            status: 'AMBIGUOUS_CLIENT',
                            mensaje: `Encontré varios clientes que coinciden con "${clientSearch}". ¿A cuál le facturamos?`,
                            candidatos: topClients
                        },
                        suggestedOptions: topClients.map(c => `Cliente ${c.nombre}`)
                    };
                }
                client = exactMatch || candidates[0];
            }

            // Validar Método de Pago si es Contado (o si falta condición)
            let paymentMethodUsed: any = null;
            if (effectiveCondition === 'CASH') {
                if (!paymentMethodName) {
                    missingRequirements.push('Método de pago (ej. cuál de los métodos activos de la tienda)');
                } else {
                    // Verificar que realmente exista coincidencia en los métodos de esta tienda
                    const normPM = normalize(paymentMethodName);
                    const hasKeywordOrName = activeMethods.some(m => {
                        const mName = normalize(m.name);
                        return mName.includes(normPM)
                            || normPM.includes(mName)
                            || /(efectivo|pago\s*movil|pagomovil|punto|debito|biopago|zelle|cashea|transferencia|dolar|usd|bolivar|\bbs\b|\bves\b|peso|cop)/.test(normPM);
                    });

                    if (!hasKeywordOrName) {
                        return {
                            data: {
                                status: 'PAYMENT_METHOD_NOT_FOUND',
                                metodo_solicitado: paymentMethodName,
                                metodos_disponibles: activeMethods.map(m => `${m.name} (${m.currency})`),
                                mensaje: `No reconocí el método de pago "${paymentMethodName}" entre los configurados en esta empresa. Elige uno de los métodos activos:`
                            },
                            suggestedOptions: activeMethods.slice(0, 6).map(m => m.name)
                        };
                    }

                    paymentMethodUsed = await resolveStorePaymentMethod(businessId, paymentMethodName, 'USD');
                    if (!paymentMethodUsed) {
                        return {
                            data: {
                                status: 'ERROR',
                                mensaje: 'No hay métodos de pago activos registrados en el sistema.'
                            }
                        };
                    }
                }
            }

            // Si falta cliente, condición o método de pago -> PREGUNTAR con los productos ya cotizados y las opciones reales de la tienda
            if (missingRequirements.length > 0) {
                const draftItemsText = itemsWithMeta.map(it =>
                    `${it.qty}x ${it.prod.name} ($${it.unitPrice.toFixed(2)} c/u)`
                );
                const opts: string[] = [];
                if (!clientSearch) opts.push('👤 Consumidor Final');
                if (effectiveCondition !== 'CREDIT' && !paymentMethodName) {
                    for (const m of activeMethods.slice(0, 4)) {
                        opts.push(`💳 ${m.name}`);
                    }
                    opts.push('📝 Venta a Crédito');
                }

                return {
                    data: {
                        status: 'MISSING_FIELDS',
                        mensaje: `Tengo listos los artículos (${draftItemsText.join(', ')}), pero antes de registrar la venta necesito que me indiques: ${missingRequirements.join(' · ')}.`,
                        articulos_verificados: itemsWithMeta.map(it => ({
                            producto: it.prod.name,
                            cantidad: it.qty,
                            precio_unitario_usd: it.unitPrice.toNumber(),
                            subtotal_usd: it.lineGross.toNumber(),
                            almacen: it.depotName
                        })),
                        subtotal_estimado_usd: rawSubTotal.toNumber(),
                        datos_faltantes: missingRequirements,
                        metodos_pago_tienda: activeMethods.map(m => `${m.name} (${m.currency})`)
                    },
                    suggestedOptions: opts.slice(0, 6)
                };
            }

            // 6. Validar crédito si aplica
            const isCredit = effectiveCondition === 'CREDIT';
            if (isCredit && client && !client.allowCredit) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: `El cliente "${client.name}" no tiene habilitado el cupo para compras a crédito en el sistema.`
                    }
                };
            }

            // 7. Cálculo Exacto de Descuento Prorrateado e Impuestos (100% alineado con SaleService.create)
            const discountDec = new Decimal(discountUSD);
            if (discountDec.gt(rawSubTotal)) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: `El descuento ($${discountDec.toFixed(2)}) no puede ser mayor al subtotal ($${rawSubTotal.toFixed(2)}).`
                    }
                };
            }

            const ticketConfig = (business as any)?.ticketConfig;
            const applyTaxes = !(
                ticketConfig?.showTaxDetails === false
                || ticketConfig?.ticketDesign?.showTaxDetails === false
            );

            let finalSubTotal = new Decimal(0);
            let finalTaxAmount = new Decimal(0);
            const itemsSummary: any[] = [];

            for (const it of itemsWithMeta) {
                const weight = rawSubTotal.gt(0) ? it.lineGross.div(rawSubTotal) : new Decimal(0);
                const lineDiscount = discountDec.mul(weight);
                const lineNetAmount = it.lineGross.sub(lineDiscount);

                let lineTax = new Decimal(0);
                if (applyTaxes) {
                    let taxRate = it.prod.tax?.rate ? new Decimal(it.prod.tax.rate) : new Decimal(0);
                    if (taxRate.gte(1)) taxRate = taxRate.div(100);
                    if (taxRate.gt(0)) {
                        lineTax = lineNetAmount.mul(taxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                    }
                }

                finalSubTotal = finalSubTotal.add(lineNetAmount);
                finalTaxAmount = finalTaxAmount.add(lineTax);

                processedSaleItems.push({
                    productId: it.prod.id,
                    quantity: it.qty,
                    price: it.unitPrice,
                    depotId: it.depotId
                });

                itemsSummary.push({
                    producto: it.prod.name,
                    cantidad: it.qty,
                    precio_unitario_usd: it.unitPrice.toNumber(),
                    subtotal_linea_usd: Number(lineNetAmount.toFixed(2)),
                    iva_linea_usd: Number(lineTax.toFixed(2)),
                    almacen: it.depotName
                });
            }

            const totalAmount = finalSubTotal.add(finalTaxAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            const totalVES = totalAmount.mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

            // Calcular monto en moneda nativa del método elegido (USD, VES o COP)
            let copRateDec = new Decimal(4000);
            if ((business as any)?.copExchangeRate && Number((business as any).copExchangeRate) > 0) {
                copRateDec = new Decimal((business as any).copExchangeRate);
            }

            let payAmount = totalAmount.toNumber();
            let payCurrencyLabel = 'USD';
            if (paymentMethodUsed) {
                if (paymentMethodUsed.currency === 'VES') {
                    payAmount = totalAmount.mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
                    payCurrencyLabel = `Bs. ${payAmount.toFixed(2)}`;
                } else if (paymentMethodUsed.currency === 'COP') {
                    payAmount = totalAmount.mul(copRateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
                    payCurrencyLabel = `COP ${payAmount.toFixed(2)}`;
                } else {
                    payCurrencyLabel = `$${payAmount.toFixed(2)} USD`;
                }
            }

            const resolvedClientName = client ? client.name : 'Consumidor Final (Mostrador)';
            const primarySaleDepotId = itemsWithMeta[0].depotId;

            // 8. PUERTA OBLIGATORIA DE CONFIRMACIÓN (PRE-VENTA) ANTES DE DESCONTAR STOCK
            if (!confirmed) {
                const itemsText = itemsSummary.map(s => `${s.cantidad}x ${s.producto}`).join(', ');
                const summaryLines = [
                    { label: 'Artículos', value: itemsText },
                    { label: 'Cliente', value: resolvedClientName },
                    { label: 'Almacén', value: itemsWithMeta[0].depotName },
                    { label: 'Condición', value: isCredit ? `CRÉDITO (${creditDays} días)` : 'CONTADO' },
                    {
                        label: isCredit ? 'Vencimiento' : 'Método de pago',
                        value: isCredit ? `${creditDays} días` : `${paymentMethodUsed.name} (${payCurrencyLabel})`
                    },
                    ...(finalTaxAmount.gt(0) ? [{ label: 'IVA incluido/calculado', value: `$${finalTaxAmount.toFixed(2)} USD` }] : []),
                    ...(discountDec.gt(0) ? [{ label: 'Descuento', value: `-$${discountDec.toFixed(2)} USD` }] : [])
                ];

                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        mensaje: `Resumen de pre-venta listo para confirmar. Verifica que todos los datos sean exactos antes de emitir el ticket y descontar inventario.`,
                        resumen_preventa: {
                            cliente: resolvedClientName,
                            condicion: isCredit ? 'CRÉDITO' : 'CONTADO',
                            metodo_pago: isCredit ? 'A Crédito' : `${paymentMethodUsed.name} (${paymentMethodUsed.currency})`,
                            almacen: itemsWithMeta[0].depotName,
                            articulos: itemsSummary,
                            subtotal_usd: Number(finalSubTotal.toFixed(2)),
                            impuestos_usd: Number(finalTaxAmount.toFixed(2)),
                            descuento_usd: Number(discountDec.toFixed(2)),
                            total_usd: totalAmount.toNumber(),
                            total_ves: totalVES.toFixed(2),
                            tasa_bcv: Number(rateDec.toFixed(2))
                        }
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: '✅ Confirmar y Facturar Venta',
                        summaryLines,
                        totalLabel: `Total: $${totalAmount.toFixed(2)} USD (Bs. ${totalVES.toFixed(2)})`,
                        confirmMessage: `Sí, confirmo y autorizo registrar la venta para ${resolvedClientName} (${isCredit ? 'Crédito' : paymentMethodUsed.name}) tal como está en el resumen.`,
                        cancelMessage: 'Cancelar esta venta.'
                    },
                    suggestedOptions: ['✅ Confirmar venta', '💳 Cambiar método de pago', '👤 Cambiar cliente', '❌ Cancelar']
                };
            }

            // 9. Confirmación recibida -> crear Consumidor Final solo si explícitamente autorizado
            if (!client && willCreateCounterClient) {
                client = await prisma.client.create({
                    data: {
                        businessId,
                        name: 'Consumidor Final',
                        ci: 'V-00000000',
                        phone: '0000000000',
                        email: 'consumidor@guardian.com.ve',
                        address: 'Mostrador',
                        allowCredit: false,
                        currentDebt: 0
                    }
                });
            }

            let paymentsDto: any[] = [];
            if (!isCredit && paymentMethodUsed) {
                paymentsDto = [{
                    paymentMethodId: paymentMethodUsed.id,
                    amount: payAmount,
                    reference,
                    exchangeRateId: currentRateRecord.id,
                    cashRegisterId: openRegister.id
                }];
            }

            const saleCreationData: any = {
                clientId: client.id,
                memberId: cashierMember.id,
                sellerMemberId: cashierMember.id,
                exchangeRateId: currentRateRecord.id,
                type: SaleType.RETAIL,
                depotId: primarySaleDepotId,
                discount: discountDec,
                condition: isCredit ? Conditions.CREDIT : Conditions.CASH,
                items: processedSaleItems,
                payments: paymentsDto,
                subTotal: finalSubTotal,
                taxAmount: finalTaxAmount,
                totalAmount: totalAmount
            };

            if (isCredit) {
                saleCreationData.installments = [{
                    number: 1,
                    amount: totalAmount,
                    dueDate: new Date(Date.now() + creditDays * 86400000)
                }];
            }

            const saleRes = await saleService.create(businessId, cashierMember.id, saleCreationData);

            if (saleRes.status !== 201 || !saleRes.data) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: `No se pudo procesar la venta: ${saleRes.message}`
                    }
                };
            }

            const saleCreated = saleRes.data as any;

            return {
                data: {
                    status: 'VENTA_COMPLETADA',
                    recibo_numero: saleCreated.receiptNumber,
                    cliente: client.name,
                    cajero: cashierMember.user?.name || 'Cajero de turno',
                    caja_id: openRegister.id,
                    almacen: itemsWithMeta[0].depotName,
                    condicion: isCredit ? 'CRÉDITO' : 'CONTADO',
                    metodo_pago: isCredit ? 'Pendiente por cobrar' : paymentMethodUsed?.name,
                    subtotal_usd: Number(finalSubTotal.toFixed(2)),
                    impuestos_usd: Number(finalTaxAmount.toFixed(2)),
                    descuento_usd: Number(discountDec.toFixed(2)),
                    total_usd: totalAmount.toNumber(),
                    total_ves: totalVES.toFixed(2),
                    tasa_cambio: currentRateRecord.rate,
                    articulos_vendidos: itemsSummary,
                    mensaje: `Venta #${saleCreated.receiptNumber} registrada con éxito a ${client.name} (${isCredit ? 'Crédito' : paymentMethodUsed?.name}). Total: $${totalAmount.toFixed(2)} USD (Bs. ${totalVES.toFixed(2)}). Stock actualizado.`
                },
                action: {
                    type: 'NAVIGATE',
                    label: `🧾 Ver Venta #${saleCreated.receiptNumber}`,
                    url: '/sales'
                }
            };
        }

        default:
            return null;
    }
}
