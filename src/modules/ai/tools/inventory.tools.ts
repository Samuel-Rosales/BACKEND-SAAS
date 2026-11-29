import { prisma } from '@/configs';
import { AiChatAction, AiUserContext, ToolExecutionResult } from '../ai.interface';
import { canAccessBusinessPermission, resolveBusinessExchangeRate } from '@/utils';
import { CashStatus, Currency, ProductType, MovementType, InstallmentStatus, Conditions, SaleType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';
import { MovementsReportService } from '../../report/movements/movements-report.service';
import { StockMovementService } from '../../inventory/stock-movement/stock-movement.service';

const movementsReportService = new MovementsReportService();
const stockMovementService = new StockMovementService();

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

export const INVENTORY_TOOL_DECLARATIONS = [
    {
        name: 'consultar_valorizacion_inventario',
        description: 'Calcula el valor financiero total del inventario de la empresa: total invertido a precio de costo, total valor comercial a precio de venta al público, ganancia potencial proyectada, margen de rentabilidad global y total de unidades físicas en stock.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'consultar_informacion_producto',
        description: 'Consulta la ficha, precios y disponibilidad en stock de un producto específico (precio de venta, precio de costo, stock total y por depósito).',
        parameters: {
            type: 'OBJECT',
            properties: {
                search: { type: 'STRING', description: 'Nombre o código SKU del producto a consultar.' }
            },
            required: ['search']
        }
    },
    {
        name: 'consultar_productos_stock_bajo',
        description: 'Consulta los artículos del inventario que tienen stock crítico, bajo o agotado en la empresa.',
        parameters: {
            type: 'OBJECT',
            properties: {
                minStock: { type: 'NUMBER', description: 'Cantidad máxima de stock considerado bajo. Por defecto 5.' },
                limit: { type: 'NUMBER', description: 'Máximo número de productos a listar. Por defecto 10.' }
            }
        }
    },
    {
        name: 'ejecutar_cambiar_precio_producto',
        description: 'Actualiza el precio de venta de un producto en el catálogo e inventario de la empresa. IMPORTANTE: Llama primero con confirmed=false para desambiguar el producto, validar que no quede por debajo del costo y pedir confirmación explícita.',
        parameters: {
            type: 'OBJECT',
            properties: {
                search: { type: 'STRING', description: 'Nombre o código SKU del producto a actualizar.' },
                newSalePriceUSD: { type: 'NUMBER', description: 'Nuevo precio de venta en dólares USD.' },
                confirmed: { type: 'BOOLEAN', description: 'Pasar false para previsualizar el cambio y marginado; pasar true ÚNICAMENTE cuando el usuario haya confirmado.' }
            },
            required: ['search', 'newSalePriceUSD']
        }
    },
    {
        name: 'consultar_reporte_almacenes_depositos',
        description: 'Consulta el estado y valorización de todos los depósitos y almacenes físicos de la empresa: total de depósitos activos, unidades totales en existencia, capital total invertido a costo de reposición y valor comercial proyectado a precio de venta.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'sugerir_reposicion_compras_proveedores',
        description: 'Analiza el inventario del negocio y la velocidad de ventas de los últimos 30 días para predecir cuándo se agotará cada producto. Identifica productos en quiebre o riesgo de agotarse en los próximos 7 días, calcula la cantidad de reposición recomendada y redacta el mensaje de pedido para WhatsApp al proveedor.',
        parameters: {
            type: 'OBJECT',
            properties: {
                daysThreshold: { type: 'NUMBER', description: 'Días de inventario de tolerancia para considerar en riesgo (por defecto 7 días).' }
            }
        }
    },
    {
        name: 'ejecutar_crear_producto',
        description: 'Prepara y crea un nuevo producto en el catálogo e inventario. IMPORTANTE: Llama primero con confirmed=false para mostrar categoría, impuesto asignado, unidad, almacén, costo, venta y margen y pedir confirmación al usuario antes de guardar.',
        parameters: {
            type: 'OBJECT',
            properties: {
                name: { type: 'STRING', description: 'Nombre del producto a crear (ej: "Galletas María 100g").' },
                costPriceUSD: { type: 'NUMBER', description: 'Precio de costo del producto en dólares USD.' },
                salePriceUSD: { type: 'NUMBER', description: 'Precio de venta al público (PVP) en dólares USD.' },
                initialStock: { type: 'NUMBER', description: 'Cantidad inicial de unidades físicas en stock. Opcional, por defecto 0.' },
                sku: { type: 'STRING', description: 'Código de barras o SKU del producto. Opcional.' },
                categoryName: { type: 'STRING', description: 'Nombre de la categoría (ej: "Snacks", "Bebidas", "Víveres"). Opcional.' },
                isExempt: { type: 'BOOLEAN', description: 'true si el producto es exento de IVA; false/omitir para impuesto estándar.' },
                description: { type: 'STRING', description: 'Descripción o notas del producto. Opcional.' },
                confirmed: { type: 'BOOLEAN', description: 'Pasar false para previsualizar los datos antes de crear; pasar true ÚNICAMENTE cuando el usuario confirme.' }
            },
            required: ['name', 'costPriceUSD', 'salePriceUSD']
        }
    },
    {
        name: 'generar_promociones_combos_estancados',
        description: 'Identifica mercancía fría o dinero dormido (productos sin ventas en las últimas semanas con stock disponible) y genera combos promocionales inteligentes combinándolos con los productos más vendidos, calculando precios de oferta atractivos con margen protegido y copy publicitario listo para WhatsApp / Instagram.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    }
    ,
    {
        name: 'consultar_reporte_movimientos',
        description: 'Consulta el reporte de movimientos de inventario (entradas, salidas, traslados, ajustes, devoluciones) con resumen de unidades, valorización al costo y detalle reciente.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD. Opcional, por defecto hoy.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD. Opcional, por defecto hoy.' },
                type: { type: 'STRING', description: 'Tipo opcional: IN, OUT, TRANSFER, ADJUSTMENT, RETURN, REVALUATION.' },
                depotName: { type: 'STRING', description: 'Nombre parcial del depósito o almacén. Opcional.' },
                search: { type: 'STRING', description: 'Término de búsqueda (producto, SKU, motivo). Opcional.' }
            }
        }
    },
    {
        name: 'generar_exportacion_movimientos',
        description: 'Genera enlaces de descarga directa en PDF y Excel (.xlsx) del Reporte de Movimientos de Inventario para un rango de fechas y filtros opcionales.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD. Opcional, por defecto inicio del mes actual.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD. Opcional, por defecto hoy.' },
                type: { type: 'STRING', description: 'Tipo opcional: IN, OUT, TRANSFER, ADJUSTMENT, RETURN, REVALUATION.' },
                depotName: { type: 'STRING', description: 'Nombre parcial del depósito. Opcional.' },
                search: { type: 'STRING', description: 'Término de búsqueda. Opcional.' },
                format: { type: 'STRING', description: 'Formato deseado: "PDF", "EXCEL" o "BOTH". Por defecto "BOTH".' }
            }
        }
    },
    {
        name: 'ejecutar_ajuste_movimiento_stock',
        description: 'Registra un ajuste manual de stock (sumar o restar existencias) o traslado entre almacenes en el Kardex. REGLA: Llama primero con confirmed=false para validar producto, almacén, stock actual y mostrar tarjeta de confirmación.',
        parameters: {
            type: 'OBJECT',
            properties: {
                productSearch: { type: 'STRING', description: 'Nombre o SKU del producto.' },
                movementKind: { type: 'STRING', description: '"ADD" para sumar stock, "SUBTRACT" para restar stock (merma/rotura/ajuste negativo) o "TRANSFER" para trasladar entre almacenes.' },
                quantity: { type: 'NUMBER', description: 'Cantidad positiva de unidades a mover o ajustar.' },
                depotName: { type: 'STRING', description: 'Nombre del almacén de origen (o donde se ajusta). Opcional si solo hay uno.' },
                targetDepotName: { type: 'STRING', description: 'Nombre del almacén destino (obligatorio si movementKind es "TRANSFER").' },
                reason: { type: 'STRING', description: 'Motivo o justificación del movimiento (ej: "Conteo físico", "Merma por daño").' },
                unitCostUSD: { type: 'NUMBER', description: 'Costo unitario en USD si es entrada positiva. Opcional, usa el costo del producto.' },
                confirmed: { type: 'BOOLEAN', description: 'Pasar false para previsualizar y pedir confirmación; true SOLO tras confirmación explícita.' }
            },
            required: ['productSearch', 'movementKind', 'quantity']
        }
    },
    {
        name: 'consultar_ordenes_compra',
        description: 'Consulta las órdenes de compra emitidas a proveedores (pendientes, parciales, recibidas o canceladas), con montos y fechas esperadas.',
        parameters: {
            type: 'OBJECT',
            properties: {
                status: { type: 'STRING', description: 'Estado opcional: PENDING, PARTIAL, RECEIVED, CANCELLED.' },
                limit: { type: 'NUMBER', description: 'Límite de órdenes a mostrar. Por defecto 15.' }
            }
        }
    }
];

export async function executeInventoryTool(
    toolName: string,
    args: any,
    ctx: AiToolExecutionContext
): Promise<ToolExecutionResult | null> {
    const { businessId, tzOffset, defaultDate, userId, resolvedContext } = ctx;
    const effectiveUserId = ctx.effectiveUserId ?? userId ?? resolvedContext?.userId;

    switch (toolName) {
        case 'consultar_valorizacion_inventario': {
            const products = await prisma.product.findMany({
                where: {
                    businessId,
                    isActive: true
                },
                select: {
                    id: true,
                    name: true,
                    costPrice: true,
                    salePrice: true,
                    stockLots: {
                        select: {
                            quantity: true,
                            lotCost: true
                        }
                    }
                }
            });

            let totalInversionCostoUSD = 0;
            let totalValorComercialVentaUSD = 0;
            let totalUnidadesFisicas = 0;
            let productosConExistencia = 0;

            for (const p of products) {
                let pStock = 0;
                for (const lot of p.stockLots) {
                    const qty = Number(lot.quantity);
                    if (qty > 0) {
                        pStock += qty;
                        totalUnidadesFisicas += qty;
                        const unitCost = Number(lot.lotCost) > 0 ? Number(lot.lotCost) : Number(p.costPrice);
                        totalInversionCostoUSD += qty * unitCost;
                        totalValorComercialVentaUSD += qty * Number(p.salePrice);
                    }
                }
                if (pStock > 0) productosConExistencia++;
            }

            const gananciaPotencialUSD = totalValorComercialVentaUSD - totalInversionCostoUSD;
            const margenRentabilidadPct = totalValorComercialVentaUSD > 0
                ? Number(((gananciaPotencialUSD / totalValorComercialVentaUSD) * 100).toFixed(2))
                : 0;

            return {
                data: {
                    total_articulos_catalogo: products.length,
                    articulos_con_stock_disponible: productosConExistencia,
                    total_unidades_fisicas_en_inventario: Number(totalUnidadesFisicas.toFixed(2)),
                    total_invertido_a_precio_de_costo_usd: Number(totalInversionCostoUSD.toFixed(2)),
                    total_inventario_a_precio_de_venta_usd: Number(totalValorComercialVentaUSD.toFixed(2)),
                    ganancia_bruta_potencial_usd: Number(gananciaPotencialUSD.toFixed(2)),
                    margen_rentabilidad_global_porcentaje: margenRentabilidadPct
                }
            };
        }

        case 'consultar_informacion_producto': {
            const search = String(args?.search || '').trim();
            const searchVariants = getSearchVariants(search);
            const normalize = (s: string) => stripAccents(s || '').toLowerCase().trim();
            const target = normalize(search);

            const products = await prisma.product.findMany({
                where: {
                    businessId,
                    isActive: true,
                    OR: [
                        ...searchVariants.map(term => ({ name: { contains: term, mode: 'insensitive' as const } })),
                        ...searchVariants.map(term => ({ sku: { contains: term, mode: 'insensitive' as const } })),
                        ...searchVariants.map(term => ({ secondaryCode: { contains: term, mode: 'insensitive' as const } }))
                    ]
                },
                select: {
                    id: true,
                    name: true,
                    sku: true,
                    secondaryCode: true,
                    salePrice: true,
                    costPrice: true,
                    minStock: true,
                    category: { select: { name: true } },
                    stockLots: {
                        select: {
                            quantity: true,
                            depot: { select: { name: true } }
                        }
                    }
                },
                take: 20
            });

            // Ordenar por relevancia: coincidencias exactas primero, luego las que comienzan con el término y con más stock
            products.sort((a, b) => {
                const aNorm = normalize(a.name);
                const bNorm = normalize(b.name);
                const aExact = (aNorm === target || normalize(a.sku || '') === target || normalize(a.secondaryCode || '') === target) ? 1 : 0;
                const bExact = (bNorm === target || normalize(b.sku || '') === target || normalize(b.secondaryCode || '') === target) ? 1 : 0;
                if (aExact !== bExact) return bExact - aExact;

                const aStarts = aNorm.startsWith(target) ? 1 : 0;
                const bStarts = bNorm.startsWith(target) ? 1 : 0;
                if (aStarts !== bStarts) return bStarts - aStarts;

                const aStock = a.stockLots.reduce((acc, l) => acc + Number(l.quantity), 0);
                const bStock = b.stockLots.reduce((acc, l) => acc + Number(l.quantity), 0);
                return bStock - aStock;
            });
            
            return {
                data: {
                    coincidencias_encontradas: products.length,
                    articulos: products.map(p => {
                        const totalStock = p.stockLots.reduce((acc, lot) => acc + Number(lot.quantity), 0);
                        return {
                            nombre: p.name,
                            sku: p.sku || 'S/C',
                            categoria: p.category?.name || 'General',
                            precio_venta_usd: Number(p.salePrice),
                            precio_costo_usd: Number(p.costPrice),
                            stock_total: totalStock,
                            stock_minimo: p.minStock,
                            desglose_por_deposito: p.stockLots.map(l => ({
                                deposito: l.depot?.name || 'Almacén',
                                cantidad: Number(l.quantity)
                            }))
                        };
                    })
                }
            };
        }

        case 'consultar_productos_stock_bajo': {
            const minStockThreshold = Number(args?.minStock ?? 5);
            const limit = Math.min(Number(args?.limit ?? 10), 30);
            
            const rawProducts = await prisma.product.findMany({
                where: {
                    businessId,
                    isActive: true
                },
                select: {
                    id: true,
                    name: true,
                    sku: true,
                    salePrice: true,
                    minStock: true,
                    stockLots: {
                        select: {
                            quantity: true
                        }
                    }
                },
                take: 100
            });

            const lowStockProducts = rawProducts
                .map(p => {
                    const totalStock = p.stockLots.reduce((acc, lot) => acc + Number(lot.quantity), 0);
                    return {
                        nombre: p.name,
                        sku: p.sku || 'S/C',
                        stock_actual: totalStock,
                        stock_minimo: p.minStock,
                        precio_usd: Number(p.salePrice)
                    };
                })
                .filter(p => p.stock_actual <= (minStockThreshold || p.stock_minimo || 5))
                .sort((a, b) => a.stock_actual - b.stock_actual)
                .slice(0, limit);

            return {
                data: {
                    criterio_stock_minimo: minStockThreshold,
                    total_articulos_encontrados: lowStockProducts.length,
                    articulos: lowStockProducts
                }
            };
        }

        case 'ejecutar_cambiar_precio_producto': {
            const search = String(args?.search || '').trim();
            const newPrice = Number(args?.newSalePriceUSD || 0);
            const confirmed = args?.confirmed === true;

            if (!search || isNaN(newPrice) || newPrice <= 0) {
                return {
                    data: { status: 'INVALID_ARGS', mensaje: 'Debe especificar un nombre de producto y un nuevo precio mayor a 0 en USD.' }
                };
            }

            const normTarget = stripAccents(search).toLowerCase().trim();
            const variants = getSearchVariants(search);
            const candidates = await prisma.product.findMany({
                where: {
                    businessId,
                    isActive: true,
                    OR: [
                        ...variants.map(v => ({ name: { contains: v, mode: 'insensitive' as const } })),
                        ...variants.map(v => ({ sku: { contains: v, mode: 'insensitive' as const } }))
                    ]
                },
                take: 10
            });

            if (candidates.length === 0) {
                return {
                    data: {
                        status: 'NOT_FOUND',
                        mensaje: `No se encontró ningún artículo en catálogo que coincida con "${search}".`
                    }
                };
            }

            const exactMatch = candidates.find(p =>
                stripAccents(p.name).toLowerCase().trim() === normTarget
                || stripAccents(p.sku || '').toLowerCase().trim() === normTarget
            );

            if (!exactMatch && candidates.length > 1) {
                const top = candidates.slice(0, 5);
                return {
                    data: {
                        status: 'AMBIGUOUS_PRODUCT',
                        mensaje: `Encontré varios productos que coinciden con "${search}". Especifica cuál deseas actualizar:`,
                        candidatos: top.map(p => ({
                            nombre: p.name,
                            sku: p.sku || 'S/N',
                            precio_actual_usd: Number(p.salePrice),
                            costo_usd: Number(p.costPrice)
                        }))
                    },
                    suggestedOptions: top.map(p => `Cambiar precio de ${p.name} a $${newPrice.toFixed(2)}`)
                };
            }

            const product = exactMatch || candidates[0];
            const oldPrice = Number(product.salePrice);
            const costPrice = Number(product.costPrice);
            const belowCost = newPrice < costPrice;
            const newMargin = newPrice > 0 ? Math.max(0, (newPrice - costPrice) / newPrice) : 0;

            if (!confirmed) {
                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        alerta_bajo_costo: belowCost ? `⚠️ ADVERTENCIA: El nuevo precio ($${newPrice.toFixed(2)}) es MENOR al costo de reposición ($${costPrice.toFixed(2)}). Habrá pérdida por unidad.` : undefined,
                        resumen_cambio_precio: {
                            producto: product.name,
                            sku: product.sku || 'S/N',
                            precio_anterior_usd: oldPrice,
                            precio_nuevo_usd: newPrice,
                            costo_usd: costPrice,
                            nuevo_margen_pct: `${(newMargin * 100).toFixed(1)}%`
                        },
                        mensaje: `${belowCost ? '⚠️ ALERTA: El precio nuevo queda POR DEBAJO del costo. ' : ''}Confirma si deseas cambiar el precio de "${product.name}" de $${oldPrice.toFixed(2)} a $${newPrice.toFixed(2)} USD.`
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: belowCost ? '⚠️ Confirmar Cambio (Bajo Costo)' : '✅ Confirmar Cambio de Precio',
                        summaryLines: [
                            { label: 'Producto', value: product.name },
                            { label: 'Precio actual', value: `$${oldPrice.toFixed(2)} USD` },
                            { label: 'Costo referencial', value: `$${costPrice.toFixed(2)} USD` },
                            { label: 'Nuevo margen', value: `${(newMargin * 100).toFixed(1)}%` }
                        ],
                        totalLabel: `Nuevo PVP: $${newPrice.toFixed(2)} USD`,
                        confirmMessage: `Sí, confirmo cambiar el precio de ${product.name} a ${newPrice.toFixed(2)} USD.`,
                        cancelMessage: 'Cancelar cambio de precio.'
                    },
                    suggestedOptions: ['✅ Confirmar cambio de precio', '❌ Cancelar']
                };
            }

            const updated = await prisma.product.update({
                where: { id: product.id },
                data: {
                    salePrice: newPrice,
                    profitMargin: new Decimal(newMargin.toFixed(4))
                }
            });

            return {
                data: {
                    status: 'SUCCESS',
                    mensaje: `Precio de venta actualizado exitosamente.`,
                    producto: updated.name,
                    sku: updated.sku || 'S/N',
                    precio_anterior_usd: oldPrice,
                    precio_nuevo_usd: Number(updated.salePrice),
                    costo_referencial_usd: costPrice,
                    margen_nuevo: `${(newMargin * 100).toFixed(1)}%`
                },
                action: {
                    type: 'NAVIGATE',
                    label: '🏷️ Ver en Catálogo',
                    url: '/inventory'
                }
            };
        }

        case 'consultar_reporte_almacenes_depositos': {
            const res = await depositsReportService.getOverview(businessId);
            if (res.status !== 200 || !res.data) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: res.message || 'No se pudo consultar el reporte de depósitos.'
                    }
                };
            }

            const potentialProfit = Math.max(0, res.data.totalSale - res.data.totalCost);
            const marginPct = res.data.totalSale > 0 ? ((potentialProfit / res.data.totalSale) * 100) : 0;

            return {
                data: {
                    total_depositos_activos: res.data.totalDepots,
                    unidades_totales_stock: res.data.totalStock,
                    capital_invertido_costo_usd: Number(res.data.totalCost.toFixed(2)),
                    valor_comercial_venta_usd: Number(res.data.totalSale.toFixed(2)),
                    ganancia_proyectada_usd: Number(potentialProfit.toFixed(2)),
                    margen_promedio_proyectado: `${marginPct.toFixed(2)}%`,
                    productos_unicos_almacenados: res.data.totalProducts
                }
            };
        }

        case 'sugerir_reposicion_compras_proveedores': {
            const daysThreshold = Number(args?.daysThreshold || 7);
            const thirtyDaysAgo = new Date(Date.now() - (30 * 24 * 60 * 60 * 1000));

            const products = await prisma.product.findMany({
                where: { businessId, isActive: true },
                select: {
                    id: true,
                    name: true,
                    sku: true,
                    minStock: true,
                    costPrice: true,
                    salePrice: true,
                    category: { select: { name: true } },
                    stockLots: { select: { quantity: true } },
                    purchaseItems: {
                        select: {
                            purchase: {
                                select: {
                                    supplier: { select: { id: true, nameCompany: true, contactName: true, phone: true } }
                                }
                            }
                        },
                        orderBy: { id: 'desc' },
                        take: 1
                    }
                }
            });

            const recentSaleItems = await prisma.saleItem.findMany({
                where: {
                    sale: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        deletedAt: null,
                        createdAt: { gte: thirtyDaysAgo }
                    }
                },
                select: {
                    productId: true,
                    quantity: true,
                    productPresentation: {
                        select: { factor: true }
                    }
                }
            });

            const salesByProduct = new Map<number, number>();
            for (const item of recentSaleItems) {
                const factor = item.productPresentation ? Number(item.productPresentation.factor) : 1;
                const effectiveQty = Number(item.quantity) * factor;
                salesByProduct.set(item.productId, (salesByProduct.get(item.productId) || 0) + effectiveQty);
            }

            const suggestions: any[] = [];
            let totalEstimatedInvestmentUSD = 0;

            for (const prod of products) {
                const totalStock = prod.stockLots.reduce((acc, lot) => acc + Number(lot.quantity), 0);
                const sold30d = salesByProduct.get(prod.id) || 0;
                const dailyVelocity = sold30d / 30;
                const daysRemaining = dailyVelocity > 0 ? (totalStock / dailyVelocity) : (totalStock > 0 ? 999 : 0);

                const isCriticallyLow = totalStock <= Number(prod.minStock);
                const isExhaustingSoon = daysRemaining <= daysThreshold && (dailyVelocity > 0 || totalStock === 0);

                if (isCriticallyLow || isExhaustingSoon) {
                    const targetBufferDays = 15;
                    const suggestedUnits = Math.max(
                        Number(prod.minStock) * 2,
                        Math.ceil(dailyVelocity * targetBufferDays)
                    ) || 10;

                    const cost = Number(prod.costPrice || 0);
                    const estimatedCost = Number((suggestedUnits * cost).toFixed(2));
                    totalEstimatedInvestmentUSD += estimatedCost;

                    const supplier = prod.purchaseItems[0]?.purchase?.supplier;

                    suggestions.push({
                        productoId: prod.id,
                        producto: prod.name,
                        sku: prod.sku || 'S/C',
                        stockActual: totalStock,
                        stockMinimo: Number(prod.minStock),
                        ventasUltimos30Dias: sold30d,
                        velocidadDiaria: Number(dailyVelocity.toFixed(1)),
                        diasRestantesEstimados: daysRemaining === 999 ? 'Sin ventas recientes' : Number(daysRemaining.toFixed(1)),
                        cantidadSugeridaPedir: suggestedUnits,
                        costoUnitarioUSD: cost,
                        inversionEstimadaUSD: estimatedCost,
                        proveedor: supplier ? {
                            nombre: supplier.nameCompany,
                            contacto: supplier.contactName,
                            telefono: supplier.phone
                        } : null
                    });
                }
            }

            suggestions.sort((a, b) => {
                const dA = typeof a.diasRestantesEstimados === 'number' ? a.diasRestantesEstimados : 99;
                const dB = typeof b.diasRestantesEstimados === 'number' ? b.diasRestantesEstimados : 99;
                return dA - dB;
            });

            let whatsappDraft = `*SOLICITUD DE REPOSICIÓN DE MERCANCÍA*\nHola estimado proveedor, requerimos cotización/despacho para los siguientes artículos prioritarios:\n\n`;
            suggestions.slice(0, 8).forEach((s, idx) => {
                whatsappDraft += `${idx + 1}. *${s.producto}* (${s.sku}) -> Cantidad: *${s.cantidadSugeridaPedir} unids*\n`;
            });
            whatsappDraft += `\nFavor confirmar disponibilidad y precio. Saludos cordiales.`;

            return {
                data: {
                    status: 'OK',
                    total_articulos_en_riesgo: suggestions.length,
                    inversion_total_estimada_usd: Number(totalEstimatedInvestmentUSD.toFixed(2)),
                    productos_a_reponer: suggestions.slice(0, 15),
                    borrador_mensaje_whatsapp: whatsappDraft
                }
            };
        }

        case 'ejecutar_crear_producto': {
            const name = String(args?.name || '').trim();
            const costPriceUSD = Number(args?.costPriceUSD);
            const salePriceUSD = Number(args?.salePriceUSD);
            const initialStock = Number(args?.initialStock || 0);
            const sku = args?.sku ? String(args.sku).trim() : `SKU-${Date.now().toString().slice(-6)}`;
            const categoryName = args?.categoryName ? String(args.categoryName).trim() : '';
            const description = args?.description ? String(args.description).trim() : 'Producto registrado por Guardián AI';
            const isExempt = Boolean(args?.isExempt);
            const confirmed = args?.confirmed === true;

            if (!name) return { data: { status: 'ERROR', mensaje: 'Debes indicar el nombre del producto.' } };
            if (isNaN(costPriceUSD) || costPriceUSD < 0) return { data: { status: 'ERROR', mensaje: 'Precio de costo inválido.' } };
            if (isNaN(salePriceUSD) || salePriceUSD <= 0) return { data: { status: 'ERROR', mensaje: 'Precio de venta inválido.' } };

            let category = categoryName ? await prisma.category.findFirst({
                where: { businessId, name: { contains: categoryName, mode: 'insensitive' } }
            }) : null;

            if (!category && !categoryName) {
                category = await prisma.category.findFirst({ where: { businessId } });
            }

            const unit = await prisma.measurementUnit.findFirst({ where: { isActive: true } }) 
                      || await prisma.measurementUnit.findFirst();
            if (!unit) return { data: { status: 'ERROR', mensaje: 'No hay unidades de medida configuradas en la base de datos.' } };

            const tax = isExempt
                ? (await prisma.tax.findFirst({ where: { isActive: true, rate: 0 } }) || await prisma.tax.findFirst({ where: { isActive: true } }))
                : (await prisma.tax.findFirst({ where: { isActive: true, rate: { gt: 0 } } }) || await prisma.tax.findFirst({ where: { isActive: true } }) || await prisma.tax.findFirst());
            if (!tax) return { data: { status: 'ERROR', mensaje: 'No hay tipos de impuesto configurados en la base de datos.' } };

            const primaryDepot = await prisma.depot.findFirst({
                where: { businessId, isActive: true },
                orderBy: { id: 'asc' }
            }) || await prisma.depot.findFirst({ where: { businessId } });

            const margin = salePriceUSD > 0 ? Math.max(0, (salePriceUSD - costPriceUSD) / salePriceUSD) : 0;
            const catLabel = category ? category.name : (categoryName || 'General');

            if (!confirmed) {
                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        mensaje: `Previsualización del nuevo producto lista para confirmar.`,
                        resumen_producto: {
                            nombre: name,
                            sku,
                            categoria: catLabel,
                            unidad: unit.name,
                            impuesto: `${tax.name} (${Number(tax.rate)}%)`,
                            costo_usd: costPriceUSD,
                            precio_venta_usd: salePriceUSD,
                            margen_pct: `${(margin * 100).toFixed(1)}%`,
                            stock_inicial: initialStock,
                            almacen: primaryDepot?.name || 'Sin almacén'
                        }
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: '✅ Confirmar y Crear Producto',
                        summaryLines: [
                            { label: 'Producto', value: name },
                            { label: 'Categoría / Unidad', value: `${catLabel} · ${unit.name}` },
                            { label: 'Impuesto', value: `${tax.name} (${Number(tax.rate)}%)` },
                            { label: 'Costo / Margen', value: `$${costPriceUSD.toFixed(2)} (${(margin * 100).toFixed(1)}%)` },
                            { label: 'Stock inicial', value: `${initialStock} en ${primaryDepot?.name || 'Principal'}` }
                        ],
                        totalLabel: `PVP: $${salePriceUSD.toFixed(2)} USD`,
                        confirmMessage: `Sí, confirmo crear el producto "${name}" con precio $${salePriceUSD.toFixed(2)} USD.`,
                        cancelMessage: 'Cancelar creación de producto.'
                    },
                    suggestedOptions: ['✅ Confirmar creación', '❌ Cancelar']
                };
            }

            if (!category) {
                category = await prisma.category.create({
                    data: { businessId, name: categoryName || 'General', description: 'Categoría principal' }
                });
            }

            let member = effectiveUserId ? await resolveActiveMemberForUser(businessId, effectiveUserId) : null;
            if (!member) {
                member = await prisma.businessMember.findFirst({
                    where: { businessId, isActive: true },
                    orderBy: { id: 'asc' },
                    include: {
                        user: { select: { id: true, name: true } },
                        role: { select: { code: true, name: true } }
                    }
                });
            }
            const memberId = member ? member.id : 1;

            const created = await prisma.$transaction(async (tx) => {
                const prod = await tx.product.create({
                    data: {
                        businessId,
                        name,
                        sku,
                        description,
                        categoryId: category!.id,
                        unitId: unit.id,
                        taxId: tax.id,
                        type: ProductType.SIMPLE,
                        costPrice: new Decimal(costPriceUSD),
                        salePrice: new Decimal(salePriceUSD),
                        profitMargin: new Decimal(margin.toFixed(4)),
                        minStock: 5,
                        isActive: true
                    }
                });

                if (initialStock > 0 && primaryDepot) {
                    const lot = await tx.stockLot.create({
                        data: {
                            productId: prod.id,
                            depotId: primaryDepot.id,
                            quantity: initialStock,
                            expirationDate: new Date('2099-12-31'),
                            lotCost: new Decimal(costPriceUSD)
                        }
                    });

                    await tx.stockMovement.create({
                        data: {
                            businessId,
                            depotId: primaryDepot.id,
                            productId: prod.id,
                            quantity: initialStock,
                            type: MovementType.IN,
                            reason: 'Stock inicial registrado por comando Guardián AI',
                            memberId: memberId,
                            historicalCost: new Decimal(costPriceUSD),
                            stockLotId: lot.id
                        }
                    });
                }

                return prod;
            });

            return {
                data: {
                    status: 'EXITOSO',
                    mensaje: `Producto "${created.name}" creado exitosamente en el inventario.`,
                    producto: {
                        id: created.id,
                        nombre: created.name,
                        sku: created.sku,
                        categoria: category.name,
                        impuesto: `${tax.name} (${Number(tax.rate)}%)`,
                        precio_costo_usd: costPriceUSD,
                        precio_venta_usd: salePriceUSD,
                        margen_ganancia: `${(margin * 100).toFixed(1)}%`,
                        stock_inicial: initialStock,
                        almacen: primaryDepot ? primaryDepot.name : 'Sin almacén'
                    }
                },
                action: {
                    type: 'NAVIGATE',
                    label: '📦 Ver Inventario',
                    url: '/inventory'
                }
            };
        }

        case 'generar_promociones_combos_estancados': {
            const fortyFiveDaysAgo = new Date(Date.now() - (45 * 24 * 60 * 60 * 1000));

            const allProducts = await prisma.product.findMany({
                where: { businessId, isActive: true },
                select: {
                    id: true,
                    name: true,
                    sku: true,
                    costPrice: true,
                    salePrice: true,
                    stockLots: { select: { quantity: true } }
                }
            });

            const recentSales = await prisma.saleItem.findMany({
                where: {
                    sale: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        deletedAt: null,
                        createdAt: { gte: fortyFiveDaysAgo }
                    }
                },
                select: { productId: true, quantity: true }
            });

            const activeSoldProductIds = new Set(recentSales.map(s => s.productId));

            const slowMoving = allProducts.filter(p => {
                const totalStock = p.stockLots.reduce((acc, lot) => acc + Number(lot.quantity), 0);
                return totalStock > 0 && !activeSoldProductIds.has(p.id);
            });

            const sales30d = new Map<number, number>();
            for (const s of recentSales) {
                sales30d.set(s.productId, (sales30d.get(s.productId) || 0) + Number(s.quantity));
            }

            const topSellers = allProducts
                .filter(p => (sales30d.get(p.id) || 0) > 0)
                .sort((a, b) => (sales30d.get(b.id) || 0) - (sales30d.get(a.id) || 0))
                .slice(0, 5);

            if (slowMoving.length === 0) {
                return {
                    data: {
                        status: 'SIN_STOCK_ESTANCADO',
                        mensaje: '¡Excelente noticia! Tu inventario tiene alta rotación. No se detectaron productos con más de 45 días sin venderse.'
                    }
                };
            }

            const combos: any[] = [];
            for (let i = 0; i < Math.min(3, slowMoving.length); i++) {
                const cold = slowMoving[i];
                const hot = topSellers[i % topSellers.length] || allProducts.find(p => p.id !== cold.id);

                const coldPrice = Number(cold.salePrice);
                const coldCost = Number(cold.costPrice);
                const hotPrice = hot ? Number(hot.salePrice) : coldPrice;
                const hotCost = hot ? Number(hot.costPrice) : coldCost;

                const originalTotal = coldPrice + (hot ? hotPrice : 0);
                const totalCost = coldCost + (hot ? hotCost : 0);

                const promoPrice = Number((originalTotal * 0.88).toFixed(2));
                const profit = Number((promoPrice - totalCost).toFixed(2));
                const marginPct = promoPrice > 0 ? Number(((profit / promoPrice) * 100).toFixed(1)) : 0;

                const comboTitle = hot ? `Combo Dúo Ahorro: ${hot.name} + ${cold.name}` : `Oferta Especial: ${cold.name}`;
                const copyText = `🔥 ¡OFERTA LIMITADA EN NUESTRA TIENDA! 🔥\n` +
                                `Lleva tu *${comboTitle}*\n` +
                                `❌ Antes: $${originalTotal.toFixed(2)} USD\n` +
                                `✅ Ahora SOLO: *$${promoPrice.toFixed(2)} USD* (Ahorras ${(originalTotal - promoPrice).toFixed(2)}$)\n` +
                                `🏃‍♂️ ¡Válido hasta agotarse la existencia! Visítanos o pide por delivery.`;

                combos.push({
                    comboNumero: i + 1,
                    titulo: comboTitle,
                    productoEstancado: cold.name,
                    productoEstrella: hot ? hot.name : 'Individual',
                    precioOriginalUSD: Number(originalTotal.toFixed(2)),
                    precioPromocionalUSD: promoPrice,
                    ahorroClienteUSD: Number((originalTotal - promoPrice).toFixed(2)),
                    gananciaNetaUSD: profit,
                    margenGanancia: `${marginPct}%`,
                    copyParaRedesYWhatsApp: copyText
                });
            }

            return {
                data: {
                    status: 'COMBOS_GENERADOS',
                    total_productos_estancados_detectados: slowMoving.length,
                    combos_estrategicos: combos
                }
            };
        }

        case 'consultar_reporte_movimientos': {
            const fromDate = args?.fromDate || defaultDate;
            const toDate = args?.toDate || fromDate;
            let depotId: number | undefined;

            if (args?.depotName) {
                const depot = await prisma.depot.findFirst({
                    where: {
                        businessId,
                        isActive: true,
                        name: { contains: String(args.depotName).trim(), mode: 'insensitive' }
                    },
                    select: { id: true }
                });
                if (depot) depotId = depot.id;
            }

            const query = {
                fromDate,
                toDate,
                tzOffset,
                type: args?.type ? String(args.type).toUpperCase() : undefined,
                depotId,
                search: args?.search ? String(args.search).trim() : undefined,
                page: 1,
                limit: 15
            };

            const [overviewRes, listRes] = await Promise.all([
                movementsReportService.getOverview(businessId, query),
                movementsReportService.getMovements(businessId, query)
            ]);

            return {
                data: {
                    periodo: `${fromDate} al ${toDate}`,
                    resumen: overviewRes.data,
                    movimientos_recientes: (listRes.data || []).map((m) => ({
                        fecha: m.date.slice(0, 16).replace('T', ' '),
                        producto: m.product.name,
                        sku: m.product.sku,
                        deposito: m.depot.name,
                        tipo: m.type,
                        cantidad: m.quantity,
                        unidad: m.product.unitSymbol,
                        valor_usd: Number(m.totalValue.toFixed(2)),
                        responsable: m.member.user.name,
                        motivo: m.reason || '-'
                    }))
                },
                action: {
                    type: 'NAVIGATE',
                    label: '📊 Abrir Reporte de Movimientos',
                    url: '/reports/movements'
                },
                suggestedOptions: ['📥 Descargar Excel y PDF de movimientos', '📦 Stock bajo / agotado']
            };
        }

        case 'generar_exportacion_movimientos': {
            const localMonthStart = `${defaultDate.slice(0, 7)}-01`;
            const fromDate = args?.fromDate || localMonthStart;
            const toDate = args?.toDate || defaultDate;
            const fmt = String(args?.format || 'BOTH').toUpperCase();

            let depotId: number | undefined;
            if (args?.depotName) {
                const depot = await prisma.depot.findFirst({
                    where: {
                        businessId,
                        isActive: true,
                        name: { contains: String(args.depotName).trim(), mode: 'insensitive' }
                    },
                    select: { id: true }
                });
                if (depot) depotId = depot.id;
            }

            const params = new URLSearchParams();
            params.set('fromDate', fromDate);
            params.set('toDate', toDate);
            params.set('tzOffset', String(tzOffset));
            if (args?.type) params.set('type', String(args.type).toUpperCase());
            if (depotId) params.set('depotId', String(depotId));
            if (args?.search) params.set('search', String(args.search).trim());

            const qs = params.toString();
            const actions: AiChatAction[] = [];

            if (fmt === 'EXCEL' || fmt === 'BOTH') {
                actions.push({
                    type: 'DOWNLOAD_EXCEL',
                    label: `📊 Descargar Excel de Movimientos (${fromDate} - ${toDate})`,
                    endpoint: `/report/movements/export?${qs}`,
                    filename: `Reporte_Movimientos_${fromDate}_${toDate}.xlsx`
                });
            }
            if (fmt === 'PDF' || fmt === 'BOTH') {
                actions.push({
                    type: 'DOWNLOAD_PDF',
                    label: `📄 Descargar PDF de Movimientos (${fromDate} - ${toDate})`,
                    endpoint: `/report/movements/pdf?${qs}`,
                    filename: `Reporte_Movimientos_${fromDate}_${toDate}.pdf`
                });
            }

            return {
                data: {
                    status: 'EXPORTACION_LISTA',
                    periodo: `${fromDate} al ${toDate}`,
                    mensaje: `Aquí tienes los botones directos para descargar el Reporte de Movimientos (${fromDate} al ${toDate}).`
                },
                actions
            };
        }

        case 'ejecutar_ajuste_movimiento_stock': {
            const productSearch = String(args?.productSearch || '').trim();
            const movementKind = String(args?.movementKind || '').toUpperCase();
            const rawQty = Math.abs(Number(args?.quantity || 0));
            const reason = String(args?.reason || 'Ajuste desde Guardián AI').trim();
            const confirmed = Boolean(args?.confirmed);

            if (!productSearch || !rawQty || !['ADD', 'SUBTRACT', 'TRANSFER'].includes(movementKind)) {
                return {
                    data: {
                        status: 'MISSING_FIELDS',
                        mensaje: 'Indica el producto, la cantidad positiva y si deseas sumar (ADD), restar (SUBTRACT) o trasladar (TRANSFER) stock.'
                    }
                };
            }

            const prodMatches = await prisma.product.findMany({
                where: {
                    businessId,
                    isActive: true,
                    OR: [
                        { name: { contains: productSearch, mode: 'insensitive' } },
                        { sku: { contains: productSearch, mode: 'insensitive' } }
                    ]
                },
                take: 5,
                include: {
                    unit: { select: { symbol: true } },
                    stockLots: {
                        where: { quantity: { gt: 0 } },
                        select: { depotId: true, quantity: true }
                    }
                }
            });

            if (prodMatches.length === 0) {
                return {
                    data: {
                        status: 'PRODUCT_NOT_FOUND',
                        mensaje: `No encontré ningún producto activo que coincida con "${productSearch}".`
                    }
                };
            }

            if (prodMatches.length > 1 && !prodMatches.some(p => stripAccents(p.name).toLowerCase() === stripAccents(productSearch).toLowerCase())) {
                return {
                    data: {
                        status: 'AMBIGUOUS_PRODUCT',
                        mensaje: `Encontré varios productos para "${productSearch}". Indica cuál deseas ajustar:`,
                        candidatos: prodMatches.map(p => ({ id: p.id, nombre: p.name, sku: p.sku || 'S/N' }))
                    }
                };
            }

            const product = prodMatches.find(p => stripAccents(p.name).toLowerCase() === stripAccents(productSearch).toLowerCase()) || prodMatches[0];
            const depots = await prisma.depot.findMany({
                where: { businessId, isActive: true },
                orderBy: { id: 'asc' }
            });

            if (depots.length === 0) {
                return { data: { status: 'ERROR', mensaje: 'No hay depósitos activos configurados en el negocio.' } };
            }

            let originDepot = depots[0];
            if (args?.depotName) {
                const found = depots.find(d => stripAccents(d.name).toLowerCase().includes(stripAccents(String(args.depotName)).toLowerCase()));
                if (!found) {
                    return {
                        data: {
                            status: 'DEPOT_NOT_FOUND',
                            mensaje: `No encontré el almacén "${args.depotName}". Disponibles: ${depots.map(d => d.name).join(', ')}`
                        }
                    };
                }
                originDepot = found;
            } else if (depots.length > 1 && movementKind !== 'ADD') {
                const depotWithStock = depots.find(d => product.stockLots.some(l => l.depotId === d.id && Number(l.quantity) > 0));
                if (depotWithStock) originDepot = depotWithStock;
            }

            let targetDepot: typeof depots[0] | null = null;
            if (movementKind === 'TRANSFER') {
                if (!args?.targetDepotName) {
                    return {
                        data: {
                            status: 'MISSING_FIELDS',
                            mensaje: `Indica el almacén destino para el traslado. Disponibles: ${depots.filter(d => d.id !== originDepot.id).map(d => d.name).join(', ')}`
                        }
                    };
                }
                targetDepot = depots.find(d => stripAccents(d.name).toLowerCase().includes(stripAccents(String(args.targetDepotName)).toLowerCase())) || null;
                if (!targetDepot || targetDepot.id === originDepot.id) {
                    return {
                        data: {
                            status: 'DEPOT_NOT_FOUND',
                            mensaje: `El almacén destino "${args.targetDepotName}" no es válido o coincide con el origen (${originDepot.name}).`
                        }
                    };
                }
            }

            const currentOriginStock = product.stockLots
                .filter(l => l.depotId === originDepot.id)
                .reduce((acc, l) => acc + Number(l.quantity), 0);

            if ((movementKind === 'SUBTRACT' || movementKind === 'TRANSFER') && currentOriginStock < rawQty) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: `Stock insuficiente de "${product.name}" en "${originDepot.name}". Disponible: ${currentOriginStock}, solicitado: ${rawQty}.`
                    }
                };
            }

            const effectiveUnitCost = Number(args?.unitCostUSD ?? product.costPrice ?? 0);
            const actionLabel = movementKind === 'ADD' ? 'Entrada / Ajuste (+)' : movementKind === 'SUBTRACT' ? 'Salida / Ajuste (-)' : 'Traslado entre Almacenes';

            if (!confirmed) {
                if (movementKind === 'ADD' && effectiveUnitCost <= 0) {
                    return {
                        data: {
                            status: 'MISSING_FIELDS',
                            mensaje: `El producto "${product.name}" no tiene costo configurado. Indica el costo unitario en USD para registrar la entrada.`
                        }
                    };
                }
                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        mensaje: `Previsualización lista para confirmar movimiento de inventario.`
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: '✅ Confirmar Movimiento',
                        summaryLines: [
                            { label: 'Operación', value: actionLabel },
                            { label: 'Producto', value: `${product.name} (${product.sku || 'S/N'})` },
                            { label: 'Almacén Origen', value: `${originDepot.name} (Stock actual: ${currentOriginStock})` },
                            ...(targetDepot ? [{ label: 'Almacén Destino', value: targetDepot.name }] : []),
                            { label: 'Cantidad', value: `${movementKind === 'SUBTRACT' ? '-' : '+'}${rawQty} ${product.unit?.symbol || 'und'}` },
                            { label: 'Motivo', value: reason }
                        ],
                        totalLabel: movementKind === 'ADD' ? `Costo Unitario: $${effectiveUnitCost.toFixed(2)} USD` : undefined,
                        confirmMessage: `Sí, confirmo registrar el movimiento (${actionLabel}) de ${rawQty} ${product.name} en ${originDepot.name}${targetDepot ? ` hacia ${targetDepot.name}` : ''}.`,
                        cancelMessage: 'Cancelar movimiento de inventario.'
                    },
                    suggestedOptions: ['✅ Confirmar movimiento', '❌ Cancelar']
                };
            }

            let membershipId = resolvedContext?.membershipId;
            if (!membershipId && userId) {
                const m = await prisma.businessMember.findFirst({ where: { businessId, userId, isActive: true }, select: { id: true } });
                membershipId = m?.id;
            }
            if (!membershipId) {
                const ownerMember = await prisma.businessMember.findFirst({ where: { businessId, isActive: true }, select: { id: true } });
                membershipId = ownerMember?.id;
            }
            if (!membershipId) {
                return { data: { status: 'ERROR', mensaje: 'No se encontró un miembro activo del negocio para firmar el movimiento.' } };
            }

            const moveType = movementKind === 'TRANSFER' ? MovementType.TRANSFER : MovementType.ADJUSTMENT;
            const moveQty = movementKind === 'SUBTRACT' ? -rawQty : rawQty;

            const moveRes = await stockMovementService.create(businessId, membershipId, {
                businessId,
                productId: product.id,
                depotId: originDepot.id,
                targetDepotId: targetDepot?.id,
                type: moveType,
                quantity: moveQty,
                reason,
                unitCost: effectiveUnitCost > 0 ? effectiveUnitCost : undefined
            });

            if (moveRes.status !== 201) {
                return { data: { status: 'ERROR', mensaje: moveRes.message } };
            }

            return {
                data: {
                    status: 'MOVIMIENTO_REGISTRADO',
                    operacion: actionLabel,
                    producto: product.name,
                    deposito_origen: originDepot.name,
                    deposito_destino: targetDepot?.name || null,
                    cantidad: moveQty,
                    motivo: reason,
                    mensaje: `Movimiento registrado correctamente en el Kardex para "${product.name}".`
                },
                action: {
                    type: 'NAVIGATE',
                    label: '📦 Ver Movimientos',
                    url: '/movements'
                }
            };
        }

        case 'consultar_ordenes_compra': {
            const limit = Math.min(30, Math.max(1, Number(args?.limit || 15)));
            const rawStatus = args?.status ? String(args.status).toUpperCase() : '';
            const validStatuses = ['PENDING', 'PARTIAL', 'RECEIVED', 'CANCELLED'];
            const statusFilter = validStatuses.includes(rawStatus) ? rawStatus : undefined;

            const orders = await prisma.purchaseOrder.findMany({
                where: {
                    businessId,
                    ...(statusFilter ? { status: statusFilter as any } : {})
                },
                take: limit,
                orderBy: { createdAt: 'desc' },
                include: {
                    supplier: { select: { nameCompany: true } },
                    depot: { select: { name: true } }
                }
            });

            return {
                data: {
                    total_encontradas: orders.length,
                    filtro_estado: statusFilter || 'TODAS',
                    ordenes: orders.map(o => ({
                        numero: `#${o.orderNumber}`,
                        proveedor: o.supplier?.nameCompany || 'N/A',
                        almacen: o.depot?.name || 'N/A',
                        estado: o.status,
                        total_usd: Number(o.totalCost || 0),
                        entrega_esperada: o.expectedDeliveryDate ? o.expectedDeliveryDate.toISOString().split('T')[0] : '-'
                    }))
                },
                action: {
                    type: 'NAVIGATE',
                    label: '📋 Ir a Órdenes de Compra',
                    url: '/purchase-orders'
                }
            };
        }

        default:
            return null;
    }
}
