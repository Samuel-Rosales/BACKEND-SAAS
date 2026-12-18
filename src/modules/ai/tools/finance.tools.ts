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

export const FINANCE_TOOL_DECLARATIONS = [
    {
        name: 'consultar_gastos_operativos',
        description: 'Consulta los gastos operativos y egresos registrados en la empresa para un rango de fechas (total en USD y desglose de gastos recientes).',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD.' }
            }
        }
    },
    {
        name: 'consultar_ingresos_consolidados',
        description: 'Consulta el reporte consolidado de ingresos del negocio, diferenciando exactamente cuánto ingresó por concepto de ventas directas de contado y cuánto por cobranza de créditos.',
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
        name: 'consultar_compras_proveedores',
        description: 'Consulta las compras realizadas a proveedores de mercancía, facturas de compras recientes, total gastado en reposición y saldo pendiente por pagar a proveedores.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD.' }
            }
        }
    },
    {
        name: 'consultar_estado_cajas',
        description: 'Consulta el estado operativo de las cajas registradoras de la empresa (si están abiertas o cerradas, cajero responsable, saldo inicial en apertura y montos de cierre).',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'auditar_fugas_y_dinero_dormido',
        description: 'Audita la salud operativa y financiera del negocio detectando: 1) Faltantes o descuadres en cierres de caja recientes, 2) Artículos vendidos por debajo del costo o con margen crítico (< 5%), 3) Dinero dormido / mercancía congelada en inventario que no registra ventas en los últimos 45 días, calculando el capital total paralizado.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'ejecutar_crear_gasto',
        description: 'Registra un gasto operativo real en el sistema Guardián usando la tasa oficial BCV si es en Bolívares. IMPORTANTE: Nunca inventes monto, moneda ni categoría; si falta confirmar, llama primero con confirmed=false para mostrar el resumen y esperar confirmación del usuario.',
        parameters: {
            type: 'OBJECT',
            properties: {
                title: { type: 'STRING', description: 'Título o concepto del gasto (ej: "Compra de bolsas plásticas", "Pago de internet").' },
                amountUSD: { type: 'NUMBER', description: 'Monto del gasto en dólares USD (usar si el usuario indicó USD/$).' },
                amountVES: { type: 'NUMBER', description: 'Monto del gasto en Bolívares Bs/VES (usar si el usuario indicó bolívares).' },
                categoryName: { type: 'STRING', description: 'Nombre de la categoría (ej: "Suministros", "Servicios", "Operativo").' },
                beneficiary: { type: 'STRING', description: 'Beneficiario o persona que recibió el pago. Opcional.' },
                reference: { type: 'STRING', description: 'Comprobante o referencia del pago. Opcional.' },
                confirmed: { type: 'BOOLEAN', description: 'Obligatorio false (o omitir) la primera vez para mostrar resumen y pedir confirmación. Pasar true ÚNICAMENTE cuando el usuario confirme explícitamente.' }
            },
            required: ['title']
        }
    },
    {
        name: 'analizar_punto_equilibrio_y_proyeccion',
        description: 'Director Financiero Virtual (CFO): Calcula el margen bruto real de los últimos 30 días, gastos operativos del período, punto de equilibrio mensual y diario (cuánto se debe vender al día para cubrir gastos), proyección de ventas a 7 y 30 días, y balance de cuentas por cobrar vs cuentas por pagar.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'consultar_cuentas_por_pagar_proveedores',
        description: 'Consulta las cuentas por pagar (CxP) pendientes a proveedores por compras a crédito, agrupadas por proveedor con saldo total pendiente en USD y Bs.',
        parameters: {
            type: 'OBJECT',
            properties: {
                limit: { type: 'NUMBER', description: 'Cantidad máxima de proveedores a mostrar. Por defecto 10.' }
            }
        }
    },
    {
        name: 'consultar_comisiones_vendedores',
        description: 'Consulta el reporte oficial de comisiones ganadas por los vendedores y colaboradores de la empresa en un rango de fechas. Muestra facturas emitidas, volumen vendido en USD, porcentaje de comisión asignado, deducciones por devoluciones y comisión total acumulada a liquidar para cada vendedor.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio formato YYYY-MM-DD. Opcional.' },
                toDate: { type: 'STRING', description: 'Fecha fin formato YYYY-MM-DD. Opcional.' },
                sellerName: { type: 'STRING', description: 'Nombre o filtro del vendedor específico a consultar. Opcional.' }
            }
        }
    },
    {
        name: 'consultar_reporte_financiero',
        description: 'Consulta el balance financiero integral y estado de resultados del negocio: facturación bruta, notas de crédito/devoluciones, ingresos netos reales, costo de mercancía vendida (COGS), utilidad bruta con margen bruto %, gastos operativos, comisiones pagadas a vendedores, y la utilidad o ganancia neta real en USD junto con el margen neto % para un rango de fechas.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio formato YYYY-MM-DD. Opcional.' },
                toDate: { type: 'STRING', description: 'Fecha fin formato YYYY-MM-DD. Opcional.' }
            }
        }
    },
    {
        name: 'consultar_resumen_apertura_matutino',
        description: 'Genera el resumen ejecutivo matutino ("Briefing de Apertura") para el dueño o administrador: 1) Cobranzas y cuotas de crédito que vencen hoy o esta semana, 2) Productos en riesgo crítico de agotarse hoy, 3) Meta de ventas sugerida basada en el mismo día de la semana anterior, 4) Estado operativo de cajas registradoras.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'auditar_fraude_y_anulaciones_caja',
        description: 'Audita las operaciones de caja y facturación para detectar posibles fraudes, mermas o irregularidades: lista ventas canceladas/anuladas, notas de crédito emitidas, cajeros con mayor frecuencia de cancelación y descuentos manuales inusuales.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD. Opcional, por defecto últimos 7 días.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD. Opcional, por defecto hoy.' }
            }
        }
    },
    {
        name: 'comparar_periodos_negocio',
        description: 'Compara métricas clave del negocio (ventas totales, ingresos cobrados, número de facturas, gastos y compras) entre dos rangos de fechas (ej: esta semana vs semana pasada, este mes vs mes anterior).',
        parameters: {
            type: 'OBJECT',
            properties: {
                periodAStart: { type: 'STRING', description: 'Inicio período actual YYYY-MM-DD. Opcional (por defecto últimos 7 días).' },
                periodAEnd: { type: 'STRING', description: 'Fin período actual YYYY-MM-DD. Opcional (por defecto hoy).' },
                periodBStart: { type: 'STRING', description: 'Inicio período anterior a comparar YYYY-MM-DD. Opcional.' },
                periodBEnd: { type: 'STRING', description: 'Fin período anterior a comparar YYYY-MM-DD. Opcional.' }
            }
        }
    }
];

export async function executeFinanceTool(
    toolName: string,
    args: any,
    ctx: AiToolExecutionContext
): Promise<ToolExecutionResult | null> {
    const { businessId, tzOffset, defaultDate, userId, resolvedContext } = ctx;
    const effectiveUserId = ctx.effectiveUserId ?? userId ?? resolvedContext?.userId;

    switch (toolName) {
        case 'consultar_gastos_operativos': {
            const { fromStr, toStr, startDate, endDate } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);

            const agg = await prisma.expense.aggregate({
                where: {
                    businessId,
                    deletedAt: null,
                    expenseDate: { gte: startDate, lte: endDate }
                },
                _sum: { amountInUSD: true },
                _count: { id: true }
            });

            const expenses = await prisma.expense.findMany({
                where: {
                    businessId,
                    deletedAt: null,
                    expenseDate: { gte: startDate, lte: endDate }
                },
                select: {
                    id: true,
                    title: true,
                    amountInUSD: true,
                    expenseDate: true,
                    beneficiary: true
                },
                orderBy: { expenseDate: 'desc' },
                take: 8
            });

            return {
                data: {
                    periodo: `${fromStr} al ${toStr}`,
                    total_gastos_usd: Number(Number(agg._sum.amountInUSD || 0).toFixed(2)),
                    cantidad_registros_gasto: agg._count.id,
                    ultimos_gastos: expenses.map(e => ({
                        concepto: e.title,
                        beneficiario: e.beneficiary || 'N/A',
                        monto_usd: Number(e.amountInUSD),
                        fecha: e.expenseDate.toISOString().split('T')[0]
                    }))
                }
            };
        }

        case 'consultar_ingresos_consolidados': {
            const fromDate = args?.fromDate || defaultDate;
            const toDate = args?.toDate || fromDate;
            const res = await collectionsReportService.getConsolidatedIncome(businessId, { fromDate, toDate, tzOffset });
            return {
                data: {
                    periodo: `${fromDate} al ${toDate}`,
                    resultado: res.status === 200 ? res.data : { error: res.message }
                }
            };
        }

        case 'consultar_compras_proveedores': {
            const { fromStr, toStr, startDate, endDate } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);

            const purchases = await prisma.purchase.findMany({
                where: {
                    businessId,
                    createdAt: { gte: startDate, lte: endDate }
                },
                include: {
                    supplier: { select: { id: true, nameCompany: true, contactName: true } }
                },
                orderBy: { createdAt: 'desc' },
                take: 8
            });

            const agg = await prisma.purchase.aggregate({
                where: {
                    businessId,
                    createdAt: { gte: startDate, lte: endDate }
                },
                _sum: { totalCost: true, remainingBalance: true },
                _count: { id: true }
            });

            return {
                data: {
                    periodo: `${fromStr} al ${toStr}`,
                    total_compras_usd: Number(Number(agg._sum.totalCost || 0).toFixed(2)),
                    saldo_pendiente_a_proveedores_usd: Number(Number(agg._sum.remainingBalance || 0).toFixed(2)),
                    cantidad_facturas_compra: agg._count.id,
                    compras_recientes: purchases.map(p => ({
                        compra_id: p.id,
                        proveedor: p.supplier?.nameCompany || p.supplier?.contactName || 'Proveedor General',
                        monto_total_usd: Number(p.totalCost),
                        saldo_pendiente_usd: Number(p.remainingBalance),
                        condicion: p.conditions,
                        estado_pago: p.paymentStatus,
                        fecha: p.createdAt.toISOString().split('T')[0]
                    }))
                }
            };
        }

        case 'consultar_estado_cajas': {
            const registers = await prisma.cashRegister.findMany({
                where: { businessId },
                include: {
                    member: {
                        select: {
                            user: { select: { id: true, name: true, ci: true } }
                        }
                    }
                },
                orderBy: { openTime: 'desc' },
                take: 6
            });

            return {
                data: {
                    cajas_registradoras: registers.map(r => ({
                        caja_id: r.id,
                        cajero: r.member?.user?.name || 'Usuario',
                        estado: r.status,
                        monto_inicial_usd: Number(r.initialAmount),
                        monto_final_usd: r.finalAmount ? Number(r.finalAmount) : null,
                        hora_apertura: r.openTime.toISOString(),
                        hora_cierre: r.closeTime ? r.closeTime.toISOString() : 'Aún abierta'
                    }))
                }
            };
        }

        case 'auditar_fugas_y_dinero_dormido': {
            const recentClosedBoxes = await prisma.cashRegister.findMany({
                where: { businessId, status: 'CLOSED' },
                orderBy: { openTime: 'desc' },
                take: 5,
                include: { member: { include: { user: true } } }
            });

            const fortyFiveDaysAgo = new Date(Date.now() - (45 * 24 * 60 * 60_000));
            const recentSaleProductIds = await prisma.saleItem.findMany({
                where: {
                    sale: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        createdAt: { gte: fortyFiveDaysAgo }
                    }
                },
                select: { productId: true },
                distinct: ['productId']
            });
            const soldProductIds = new Set(recentSaleProductIds.map(s => s.productId));

            const products = await prisma.product.findMany({
                where: { businessId, isActive: true },
                select: {
                    id: true,
                    name: true,
                    sku: true,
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

            let capitalCongeladoUSD = 0;
            const itemsDormidos: any[] = [];
            const lowMarginRisk: any[] = [];

            for (const p of products) {
                let totalStock = 0;
                for (const lot of p.stockLots) {
                    const q = Number(lot.quantity);
                    if (q > 0) totalStock += q;
                }

                const cost = Number(p.costPrice);
                const sale = Number(p.salePrice);

                if (totalStock > 0 && !soldProductIds.has(p.id)) {
                    const paralizado = totalStock * cost;
                    capitalCongeladoUSD += paralizado;
                    if (itemsDormidos.length < 8) {
                        itemsDormidos.push({
                            producto: p.name,
                            sku: p.sku || 'S/N',
                            unidades_congeladas: totalStock,
                            costo_unitario_usd: cost,
                            precio_venta_usd: sale,
                            capital_inmovilizado_usd: Number(paralizado.toFixed(2))
                        });
                    }
                }

                if (sale > 0 && cost > 0) {
                    if (sale <= cost || ((sale - cost) / sale) < 0.05) {
                        if (lowMarginRisk.length < 5) {
                            lowMarginRisk.push({
                                producto: p.name,
                                costo_reposicion_usd: cost,
                                precio_venta_actual_usd: sale,
                                margen_pct: Number((((sale - cost) / sale) * 100).toFixed(2))
                            });
                        }
                    }
                }
            }

            return {
                data: {
                    resumen_auditoria: 'Auditoría forense de operaciones, cajas y rotación de inventario completada.',
                    dinero_dormido_total_usd: Number(capitalCongeladoUSD.toFixed(2)),
                    productos_sin_rotacion_45_dias: itemsDormidos,
                    productos_con_margen_critico_o_perdida: lowMarginRisk,
                    cajas_recientes_revisadas: recentClosedBoxes.map(b => ({
                        caja_id: b.id,
                        cajero: b.member?.user?.name || 'Cajero',
                        fecha_apertura: b.openTime.toISOString().split('T')[0],
                        fecha_cierre: b.closeTime ? b.closeTime.toISOString().split('T')[0] : 'N/D',
                        estado: b.status
                    }))
                }
            };
        }

        case 'ejecutar_crear_gasto': {
            const title = String(args?.title || '').trim();
            const rawAmountUSD = args?.amountUSD !== undefined && args?.amountUSD !== null ? Number(args.amountUSD) : NaN;
            const rawAmountVES = args?.amountVES !== undefined && args?.amountVES !== null ? Number(args.amountVES) : NaN;
            const categoryName = String(args?.categoryName || '').trim();
            const confirmed = args?.confirmed === true;

            if (!title) {
                return {
                    data: { status: 'INVALID_ARGS', mensaje: 'Debes indicar el concepto o título del gasto.' }
                };
            }

            const hasUSD = !isNaN(rawAmountUSD) && rawAmountUSD > 0;
            const hasVES = !isNaN(rawAmountVES) && rawAmountVES > 0;

            if (!hasUSD && !hasVES) {
                return {
                    data: { status: 'MISSING_FIELDS', mensaje: `Para registrar "${title}", necesito saber el monto exacto y si fue en dólares ($ USD) o en Bolívares (Bs.).` }
                };
            }

            const activeCategories = await prisma.expenseCategory.findMany({
                where: { businessId, isActive: true },
                orderBy: { name: 'asc' }
            });

            let category = categoryName
                ? activeCategories.find(c => stripAccents(c.name).toLowerCase().includes(stripAccents(categoryName).toLowerCase()))
                : undefined;

            if (!category && !categoryName && activeCategories.length > 0) {
                return {
                    data: {
                        status: 'MISSING_FIELDS',
                        mensaje: '¿En qué categoría deseas clasificar este gasto?',
                        categorias_disponibles: activeCategories.map(c => c.name)
                    },
                    suggestedOptions: activeCategories.slice(0, 5).map(c => `Categoría ${c.name}`)
                };
            }

            const targetCurrency = hasVES ? Currency.VES : Currency.USD;
            const targetAmount = hasVES ? rawAmountVES : rawAmountUSD;
            const rateRecord = await resolveBusinessExchangeRate(businessId, prisma).catch(() => null);

            if (targetCurrency === Currency.VES && (!rateRecord || Number(rateRecord.rate) <= 0)) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'No hay tasa de cambio BCV configurada para convertir este gasto en Bolívares a USD.'
                    }
                };
            }

            const equivUSD = targetCurrency === Currency.VES && rateRecord
                ? Number((targetAmount / Number(rateRecord.rate)).toFixed(2))
                : Number(targetAmount.toFixed(2));

            const categoryLabel = category ? category.name : (categoryName || 'Gastos Operativos (se creará nueva)');

            if (!confirmed) {
                const summaryLines = [
                    { label: 'Concepto', value: title },
                    { label: 'Categoría', value: categoryLabel },
                    { label: 'Monto', value: targetCurrency === Currency.VES ? `Bs. ${targetAmount.toFixed(2)} (≈ $${equivUSD.toFixed(2)} USD)` : `$${equivUSD.toFixed(2)} USD` },
                    ...(args?.beneficiary ? [{ label: 'Beneficiario', value: String(args.beneficiary) }] : []),
                    ...(args?.reference ? [{ label: 'Referencia', value: String(args.reference) }] : [])
                ];

                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        mensaje: `Resumen del gasto listo para confirmar. Responde si autorizas registrarlo.`,
                        resumen_gasto: {
                            concepto: title,
                            categoria: categoryLabel,
                            moneda: targetCurrency,
                            monto: targetAmount,
                            equivalente_usd: equivUSD
                        }
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: '✅ Confirmar y Registrar Gasto',
                        summaryLines,
                        totalLabel: targetCurrency === Currency.VES ? `Bs. ${targetAmount.toFixed(2)} ($${equivUSD.toFixed(2)})` : `$${equivUSD.toFixed(2)} USD`,
                        confirmMessage: `Sí, confirmo y autorizo registrar el gasto "${title}".`,
                        cancelMessage: 'Cancelar el registro del gasto.'
                    },
                    suggestedOptions: ['✅ Confirmar gasto', '❌ Cancelar']
                };
            }

            if (!category) {
                category = await prisma.expenseCategory.create({
                    data: { businessId, name: categoryName || 'Gastos Operativos' }
                });
            }

            const member = await resolveActiveMemberForUser(businessId, effectiveUserId)
                || await prisma.businessMember.findFirst({ where: { businessId, isActive: true }, orderBy: { id: 'asc' } });

            if (!member) {
                return { data: { status: 'ERROR', mensaje: 'No se encontró un miembro activo de la empresa para registrar el gasto.' } };
            }

            const expRes = await expenseService.create(businessId, member.id, {
                title,
                categoryId: category.id,
                amount: targetAmount,
                currency: targetCurrency,
                beneficiary: args?.beneficiary ? String(args.beneficiary).trim() : undefined,
                reference: args?.reference ? String(args.reference).trim() : 'Registro Asistente AI'
            });

            if (expRes.status !== 201 && expRes.status !== 200 || !expRes.data) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: expRes.message || 'No se pudo registrar el gasto.'
                    }
                };
            }

            const createdExp: any = expRes.data;
            return {
                data: {
                    status: 'SUCCESS',
                    mensaje: `Gasto registrado con éxito en el sistema.`,
                    gasto_id: createdExp.id,
                    concepto: createdExp.title,
                    moneda: createdExp.currency,
                    monto_original: Number(createdExp.amount),
                    monto_usd: Number(createdExp.amountInUSD),
                    categoria: category.name,
                    fecha: createdExp.expenseDate.toISOString().split('T')[0]
                },
                action: {
                    type: 'NAVIGATE',
                    label: '💸 Ver Gastos Registrados',
                    url: '/expenses'
                }
            };
        }

        case 'consultar_comisiones_vendedores': {
            const { fromStr, toStr } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);
            const sellerFilter = String(args?.sellerName || '').toLowerCase().trim();

            const res = await commissionReportService.getCommissionReport(businessId, {
                fromDate: args?.fromDate || fromStr,
                toDate: args?.toDate || toStr,
                tzOffset
            });

            if (res.status !== 200 || !res.data) {
                return {
                    data: {
                        status: 'UNAVAILABLE',
                        mensaje: res.message || 'El reporte de comisiones requiere el Plan Premium o no se pudo generar.'
                    }
                };
            }

            const { summary, membersBreakdown } = res.data;

            let filteredMembers = membersBreakdown;
            if (sellerFilter) {
                filteredMembers = membersBreakdown.filter(m => 
                    m.name.toLowerCase().includes(sellerFilter) || 
                    (m.ci && m.ci.toLowerCase().includes(sellerFilter))
                );
            }

            return {
                data: {
                    periodo: `${args?.fromDate || fromStr} al ${args?.toDate || toStr}`,
                    resumen_global: {
                        total_ventas_brutas_usd: summary.totalSalesGross,
                        total_base_neta_usd: summary.totalSalesNetBase,
                        total_comisiones_a_pagar_usd: summary.totalCommissions,
                        total_devoluciones_descontadas_usd: summary.totalRefunds,
                        total_facturas_emitidas: summary.totalInvoices,
                        vendedores_activos: summary.activeSellersCount
                    },
                    desglose_vendedores: filteredMembers.map(m => ({
                        vendedor: m.name,
                        cedula: m.ci || 'N/A',
                        rol: m.roleName,
                        porcentaje_comision: `${m.configuredCommissionPct}%`,
                        facturas_cerradas: m.totalInvoices,
                        ventas_brutas_usd: m.totalSalesGross,
                        base_neta_ajustada_usd: m.totalSalesNetBase,
                        comision_ganada_usd: m.totalCommissionEarned,
                        devoluciones_descontadas_usd: m.totalRefunds
                    })),
                    mensaje: filteredMembers.length === 0 && sellerFilter
                        ? `No se encontraron registros de comisión para el vendedor "${sellerFilter}" en este período.`
                        : undefined
                }
            };
        }

        case 'consultar_reporte_financiero': {
            const { fromStr, toStr } = parseDateRange(args?.fromDate, args?.toDate, tzOffset);
            const res = await financialReportService.getFinancialOverview(businessId, {
                fromDate: args?.fromDate || fromStr,
                toDate: args?.toDate || toStr,
                tzOffset
            });

            if (res.status !== 200 || !res.data) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: res.message || 'No se pudo generar el reporte financiero.'
                    }
                };
            }

            const d = res.data;
            return {
                data: {
                    periodo: `${args?.fromDate || fromStr} al ${args?.toDate || toStr}`,
                    ingresos: {
                        facturacion_bruta_usd: d.billedRevenue,
                        notas_credito_devoluciones_usd: d.returns,
                        ingresos_netos_usd: d.netRevenue,
                        total_ventas: d.salesCount,
                        ticket_promedio_usd: d.avgTicket
                    },
                    costos_y_utilidad_bruta: {
                        costo_mercancia_vendida_cogs_usd: d.costOfGoodsSold,
                        utilidad_bruta_usd: d.grossProfit,
                        margen_bruto_porcentaje: `${(d.grossMarginPct || 0).toFixed(2)}%`
                    },
                    egresos_operativos: {
                        gastos_operativos_usd: d.directExpenses,
                        comisiones_pagadas_vendedores_usd: d.salesCommissions,
                        total_egresos_operativos_usd: d.totalExpenses
                    },
                    resultado_neto: {
                        utilidad_neta_real_usd: d.netProfit,
                        margen_neto_real_porcentaje: `${(d.netMarginPct || 0).toFixed(2)}%`,
                        es_rentable: d.netProfit > 0
                    },
                    comparativa_periodo_anterior: {
                        variacion_ingresos_pct: `${(d.revenueVariation || 0).toFixed(2)}%`,
                        variacion_utilidad_neta_pct: `${(d.profitVariation || 0).toFixed(2)}%`
                    }
                }
            };
        }

        case 'consultar_resumen_apertura_matutino': {
            const todayUtc = new Date(Date.now() - (tzOffset * 60_000));
            const todayStr = todayUtc.toISOString().split('T')[0];

            const nextWeek = new Date(todayUtc.getTime() + (7 * 24 * 60 * 60 * 1000));
            const upcomingInstallments = await prisma.saleInstallment.findMany({
                where: {
                    sale: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        deletedAt: null
                    },
                    status: { not: InstallmentStatus.PAID },
                    dueDate: { lte: nextWeek }
                },
                include: {
                    sale: {
                        select: {
                            id: true,
                            receiptNumber: true,
                            client: { select: { id: true, name: true, phone: true } }
                        }
                    }
                },
                orderBy: { dueDate: 'asc' }
            });

            const totalCobranzaSemanaUSD = upcomingInstallments.reduce((acc, i) => acc + (Number(i.amount) - Number(i.amountPaid)), 0);
            const cuotasVencidasHoy = upcomingInstallments.filter(i => new Date(i.dueDate) <= todayUtc);
            const totalVencidoHoyUSD = cuotasVencidasHoy.reduce((acc, i) => acc + (Number(i.amount) - Number(i.amountPaid)), 0);

            const sevenDaysAgoStart = new Date(todayUtc.getTime() - (7 * 24 * 60 * 60 * 1000));
            sevenDaysAgoStart.setUTCHours(0, 0, 0, 0);
            const sevenDaysAgoEnd = new Date(todayUtc.getTime() - (7 * 24 * 60 * 60 * 1000));
            sevenDaysAgoEnd.setUTCHours(23, 59, 59, 999);

            const pastSales = await prisma.sale.findMany({
                where: {
                    businessId,
                    status: { not: 'CANCELLED' },
                    deletedAt: null,
                    createdAt: { gte: sevenDaysAgoStart, lte: sevenDaysAgoEnd }
                },
                select: { totalAmount: true }
            });

            const benchmarkVentasSemanaPasada = pastSales.reduce((acc, s) => acc + Number(s.totalAmount), 0);
            const metaSugeridaHoyUSD = Number((benchmarkVentasSemanaPasada * 1.10).toFixed(2));

            const productsWithStock = await prisma.product.findMany({
                where: { businessId, isActive: true },
                select: {
                    id: true,
                    name: true,
                    sku: true,
                    stockLots: { select: { quantity: true } }
                }
            });

            const outOfStockProducts = productsWithStock
                .filter(p => p.stockLots.reduce((acc, lot) => acc + Number(lot.quantity), 0) <= 0)
                .slice(0, 5);

            const openRegisters = await prisma.cashRegister.findMany({
                where: { businessId, status: CashStatus.OPEN },
                include: {
                    member: { select: { user: { select: { name: true } } } }
                }
            });

            return {
                data: {
                    fecha_apertura: todayStr,
                    estado_cajas: {
                        cajas_abiertas: openRegisters.length,
                        detalle_cajas: openRegisters.map(c => c.member?.user?.name ? `Caja de ${c.member.user.name}` : `Caja #${c.id}`),
                        recomendacion_caja: openRegisters.length > 0 ? 'Cajas operativas listas para vender.' : 'Atención: No hay cajas abiertas aún. Recuerda realizar la apertura de turno.'
                    },
                    cuentas_por_cobrar_prioritarias: {
                        total_por_cobrar_proximos_7_dias_usd: Number(totalCobranzaSemanaUSD.toFixed(2)),
                        total_vencido_hoy_o_retrasado_usd: Number(totalVencidoHoyUSD.toFixed(2)),
                        cuotas_pendientes_conteo: upcomingInstallments.length,
                        clientes_a_cobrar: upcomingInstallments.slice(0, 5).map(inst => ({
                            cliente: inst.sale.client.name,
                            telefono: inst.sale.client.phone,
                            recibo: inst.sale.receiptNumber ? String(inst.sale.receiptNumber) : `#${inst.sale.id}`,
                            montoPendienteUSD: Number((Number(inst.amount) - Number(inst.amountPaid)).toFixed(2)),
                            vencimiento: inst.dueDate.toISOString().split('T')[0]
                        }))
                    },
                    meta_ventas_del_dia: {
                        ventas_mismo_dia_semana_pasada_usd: Number(benchmarkVentasSemanaPasada.toFixed(2)),
                        meta_sugerida_hoy_usd: metaSugeridaHoyUSD,
                        mensaje_motivacional: `Para superar el ritmo de la semana pasada, tu meta de ventas para hoy son $${metaSugeridaHoyUSD.toFixed(2)} USD.`
                    },
                    alertas_de_inventario: {
                        articulos_agotados_total: outOfStockProducts.length,
                        articulos_muestra: outOfStockProducts.map(p => p.name)
                    }
                }
            };
        }

        case 'auditar_fraude_y_anulaciones_caja': {
            const defaultDaysAgo = getLocalDateStr(tzOffset, -7);
            const fromDate = args?.fromDate || defaultDaysAgo;
            const toDate = args?.toDate || defaultDate;
            const { startDate, endDate } = parseDateRange(fromDate, toDate, tzOffset);

            const cancelledSales = await prisma.sale.findMany({
                where: {
                    businessId,
                    status: 'CANCELLED',
                    createdAt: { gte: startDate, lte: endDate }
                },
                include: {
                    client: { select: { name: true } },
                    member: { select: { user: { select: { name: true } } } }
                },
                orderBy: { createdAt: 'desc' }
            });

            const totalMontoAnuladoUSD = cancelledSales.reduce((acc, s) => acc + Number(s.totalAmount), 0);

            const creditNotes = await prisma.creditNote.findMany({
                where: {
                    businessId,
                    createdAt: { gte: startDate, lte: endDate }
                },
                include: {
                    sale: { select: { client: { select: { name: true } } } }
                },
                orderBy: { createdAt: 'desc' }
            });

            const totalDevolucionesUSD = creditNotes.reduce((acc, cn) => acc + Number(cn.totalAmount), 0);

            const salesWithDiscount = await prisma.sale.findMany({
                where: {
                    businessId,
                    status: { not: 'CANCELLED' },
                    deletedAt: null,
                    discount: { gt: 0 },
                    createdAt: { gte: startDate, lte: endDate }
                },
                select: {
                    id: true,
                    receiptNumber: true,
                    totalAmount: true,
                    discount: true,
                    createdAt: true,
                    client: { select: { name: true } }
                },
                orderBy: { discount: 'desc' },
                take: 5
            });

            return {
                data: {
                    periodo: `${fromDate} al ${toDate}`,
                    ventas_canceladas_anuladas: {
                        cantidad_total: cancelledSales.length,
                        monto_total_anulado_usd: Number(totalMontoAnuladoUSD.toFixed(2)),
                        detalle_reciente: cancelledSales.slice(0, 8).map(s => ({
                            recibo: s.receiptNumber ? String(s.receiptNumber) : `#${s.id}`,
                            montoUSD: Number(s.totalAmount),
                            fecha: s.createdAt.toISOString().split('T')[0],
                            cliente: s.client?.name || 'Cliente Ocasional',
                            cajero: s.member?.user?.name || 'Cajero'
                        }))
                    },
                    devoluciones_y_notas_credito: {
                        cantidad_total: creditNotes.length,
                        monto_total_devoluciones_usd: Number(totalDevolucionesUSD.toFixed(2)),
                        detalle_reciente: creditNotes.slice(0, 5).map(cn => ({
                            numero: `#${cn.number}`,
                            montoUSD: Number(cn.totalAmount),
                            cliente: cn.sale?.client?.name || 'N/A',
                            motivo: cn.reason || 'Devolución'
                        }))
                    },
                    ventas_con_descuentos_manuales: {
                        cantidad: salesWithDiscount.length,
                        descuentos_destacados: salesWithDiscount.map(s => ({
                            recibo: s.receiptNumber ? String(s.receiptNumber) : `#${s.id}`,
                            descuentoUSD: Number(s.discount),
                            totalFacturaUSD: Number(s.totalAmount),
                            cliente: s.client?.name || 'Cliente Ocasional'
                        }))
                    },
                    veredicto_auditoria: cancelledSales.length > 5 
                        ? 'ALERTA: Se detectó un volumen elevado de anulaciones en el período. Se sugiere auditar turnos de cajeros.'
                        : 'Nivel de riesgo operativo bajo/normal en cajas y facturación.'
                }
            };
        }

        case 'comparar_periodos_negocio': {
            const pAStart = args?.periodAStart || getLocalDateStr(tzOffset, -6);
            const pAEnd = args?.periodAEnd || defaultDate;
            const pBStart = args?.periodBStart || getLocalDateStr(tzOffset, -13);
            const pBEnd = args?.periodBEnd || getLocalDateStr(tzOffset, -7);

            const rangeA = parseDateRange(pAStart, pAEnd, tzOffset);
            const rangeB = parseDateRange(pBStart, pBEnd, tzOffset);

            const fetchPeriodStats = async (range: ReturnType<typeof parseDateRange>) => {
                const [salesRes, expensesAgg, purchasesAgg] = await Promise.all([
                    salesStatsService.getDetailedReport(businessId, { fromDate: range.fromStr, toDate: range.toStr, tzOffset }),
                    prisma.expense.aggregate({
                        where: { businessId, deletedAt: null, expenseDate: { gte: range.startDate, lte: range.endDate } },
                        _sum: { amountInUSD: true }
                    }),
                    prisma.purchase.aggregate({
                        where: { businessId, status: { not: 'CANCELLED' }, createdAt: { gte: range.startDate, lte: range.endDate } },
                        _sum: { totalCost: true }
                    })
                ]);
                const salesData: any = salesRes.status === 200 ? salesRes.data : {};
                return {
                    ventas_usd: Number(salesData.totalSales || 0),
                    ingresos_cobrados_usd: Number(salesData.totalIncome || 0),
                    ordenes: Number(salesData.totalOrders || 0),
                    ticket_promedio_usd: Number(salesData.averageTicket || 0),
                    gastos_usd: Number(expensesAgg._sum?.amountInUSD || 0),
                    compras_usd: Number(purchasesAgg._sum?.totalCost || 0)
                };
            };

            const [statsA, statsB] = await Promise.all([fetchPeriodStats(rangeA), fetchPeriodStats(rangeB)]);

            const pctDiff = (curr: number, prev: number) => {
                if (prev === 0) return curr > 0 ? 100 : 0;
                return Number((((curr - prev) / prev) * 100).toFixed(1));
            };

            return {
                data: {
                    periodo_actual: { rango: `${rangeA.fromStr} al ${rangeA.toStr}`, ...statsA },
                    periodo_anterior: { rango: `${rangeB.fromStr} al ${rangeB.toStr}`, ...statsB },
                    variacion_porcentual: {
                        ventas_pct: pctDiff(statsA.ventas_usd, statsB.ventas_usd),
                        ingresos_pct: pctDiff(statsA.ingresos_cobrados_usd, statsB.ingresos_cobrados_usd),
                        ordenes_pct: pctDiff(statsA.ordenes, statsB.ordenes),
                        gastos_pct: pctDiff(statsA.gastos_usd, statsB.gastos_usd),
                        compras_pct: pctDiff(statsA.compras_usd, statsB.compras_usd)
                    }
                }
            };
        }

        case 'analizar_punto_equilibrio_y_proyeccion': {
            const from30 = getLocalDateStr(tzOffset, -29);
            const toToday = getLocalDateStr(tzOffset, 0);
            const { startDate, endDate } = parseDateRange(from30, toToday, tzOffset);

            const [salesItems, expensesAgg, cxcAgg, cxpAgg, rateRecord] = await Promise.all([
                prisma.saleItem.findMany({
                    where: {
                        sale: {
                            businessId,
                            status: { not: 'CANCELLED' },
                            createdAt: { gte: startDate, lte: endDate }
                        }
                    },
                    select: {
                        quantity: true,
                        unitPrice: true,
                        subTotal: true,
                        product: { select: { costPrice: true } }
                    }
                }),
                prisma.expense.aggregate({
                    where: { businessId, deletedAt: null, expenseDate: { gte: startDate, lte: endDate } },
                    _sum: { amountInUSD: true }
                }),
                prisma.sale.aggregate({
                    where: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        conditions: Conditions.CREDIT,
                        remainingBalance: { gt: 0 }
                    },
                    _sum: { remainingBalance: true },
                    _count: { id: true }
                }),
                prisma.purchase.aggregate({
                    where: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        conditions: Conditions.CREDIT,
                        remainingBalance: { gt: 0 }
                    },
                    _sum: { remainingBalance: true },
                    _count: { id: true }
                }),
                resolveBusinessExchangeRate(businessId, prisma).catch(() => null)
            ]);

            let ventas30d = 0;
            let costo30d = 0;
            for (const item of salesItems) {
                const qty = Number(item.quantity || 0);
                const lineRev = Number(item.subTotal ?? qty * Number(item.unitPrice || 0));
                const unitCost = Number(item.product?.costPrice ?? 0);
                ventas30d += lineRev;
                costo30d += qty * unitCost;
            }

            const gastos30d = Number(expensesAgg._sum?.amountInUSD || 0);
            const utilidadBruta30d = ventas30d - costo30d;
            const margenBrutoPct = ventas30d > 0 ? (utilidadBruta30d / ventas30d) * 100 : 0;
            const margenRatio = ventas30d > 0 && utilidadBruta30d > 0 ? utilidadBruta30d / ventas30d : 0;
            const ventaDiariaActual = ventas30d / 30;

            const puntoEquilibrioMensualUsd = margenRatio > 0 ? gastos30d / margenRatio : 0;
            const puntoEquilibrioDiarioUsd = puntoEquilibrioMensualUsd / 30;
            const proyeccion7dUsd = ventaDiariaActual * 7;
            const proyeccion30dUsd = ventaDiariaActual * 30;
            const totalCxcUsd = Number(cxcAgg._sum?.remainingBalance || 0);
            const totalCxpUsd = Number(cxpAgg._sum?.remainingBalance || 0);
            const rate = Number(rateRecord?.rate || 0);

            return {
                data: {
                    periodo_analizado: `${from30} al ${toToday} (30 días)`,
                    ventas_30d_usd: Number(ventas30d.toFixed(2)),
                    costo_mercancia_30d_usd: Number(costo30d.toFixed(2)),
                    utilidad_bruta_30d_usd: Number(utilidadBruta30d.toFixed(2)),
                    margen_bruto_promedio_pct: Number(margenBrutoPct.toFixed(1)),
                    gastos_operativos_30d_usd: Number(gastos30d.toFixed(2)),
                    utilidad_neta_estimada_30d_usd: Number((utilidadBruta30d - gastos30d).toFixed(2)),
                    punto_equilibrio_mensual_usd: Number(puntoEquilibrioMensualUsd.toFixed(2)),
                    punto_equilibrio_diario_usd: Number(puntoEquilibrioDiarioUsd.toFixed(2)),
                    venta_diaria_promedio_actual_usd: Number(ventaDiariaActual.toFixed(2)),
                    estado_equilibrio:
                        ventaDiariaActual >= puntoEquilibrioDiarioUsd
                            ? 'SUPERAVIT (Vendes por encima del punto de equilibrio)'
                            : 'DEFICIT (Vendes por debajo del punto de equilibrio necesario para cubrir gastos)',
                    proyeccion_ventas_7d_usd: Number(proyeccion7dUsd.toFixed(2)),
                    proyeccion_ventas_30d_usd: Number(proyeccion30dUsd.toFixed(2)),
                    flujo_pendiente: {
                        por_cobrar_cxc_usd: Number(totalCxcUsd.toFixed(2)),
                        facturas_cxc: cxcAgg._count?.id || 0,
                        por_pagar_cxp_usd: Number(totalCxpUsd.toFixed(2)),
                        compras_cxp: cxpAgg._count?.id || 0,
                        posicion_neta_creditos_usd: Number((totalCxcUsd - totalCxpUsd).toFixed(2)),
                    },
                    tasa_bcv: rate > 0 ? Number(rate.toFixed(2)) : undefined
                },
                action: {
                    type: 'NAVIGATE',
                    label: '📊 Ver Reporte Financiero Completo',
                    url: '/reports/financial'
                }
            };
        }

        case 'consultar_cuentas_por_pagar_proveedores': {
            const limit = Math.min(Math.max(Number(args?.limit) || 10, 1), 30);
            const pendingPurchases = await prisma.purchase.findMany({
                where: {
                    businessId,
                    status: { not: 'CANCELLED' },
                    conditions: Conditions.CREDIT,
                    remainingBalance: { gt: 0 }
                },
                select: {
                    id: true,
                    reference: true,
                    totalCost: true,
                    remainingBalance: true,
                    createdAt: true,
                    supplier: { select: { id: true, nameCompany: true, phone: true } }
                },
                orderBy: { createdAt: 'asc' }
            });

            const rateRecord = await resolveBusinessExchangeRate(businessId, prisma).catch(() => null);
            const rate = Number(rateRecord?.rate || 0);

            const bySupplier = new Map<number, {
                proveedor: string;
                telefono: string;
                facturas_pendientes: number;
                saldo_pendiente_usd: number;
                referencias: string[];
            }>();

            let totalPendienteUsd = 0;
            for (const p of pendingPurchases) {
                const bal = Number(p.remainingBalance || 0);
                totalPendienteUsd += bal;
                const sid = p.supplier?.id || 0;
                const curr = bySupplier.get(sid) || {
                    proveedor: p.supplier?.nameCompany || 'Proveedor',
                    telefono: p.supplier?.phone || 'N/A',
                    facturas_pendientes: 0,
                    saldo_pendiente_usd: 0,
                    referencias: []
                };
                curr.facturas_pendientes += 1;
                curr.saldo_pendiente_usd += bal;
                if (curr.referencias.length < 4) {
                    curr.referencias.push(p.reference || `#${p.id}`);
                }
                bySupplier.set(sid, curr);
            }

            const proveedores = Array.from(bySupplier.values())
                .sort((a, b) => b.saldo_pendiente_usd - a.saldo_pendiente_usd)
                .slice(0, limit)
                .map((s) => ({
                    ...s,
                    saldo_pendiente_usd: Number(s.saldo_pendiente_usd.toFixed(2)),
                    saldo_pendiente_ves: rate > 0 ? Number((s.saldo_pendiente_usd * rate).toFixed(2)) : undefined
                }));

            return {
                data: {
                    total_por_pagar_usd: Number(totalPendienteUsd.toFixed(2)),
                    total_por_pagar_ves: rate > 0 ? Number((totalPendienteUsd * rate).toFixed(2)) : undefined,
                    cantidad_facturas_pendientes: pendingPurchases.length,
                    proveedores_con_deuda: proveedores
                },
                action: {
                    type: 'NAVIGATE',
                    label: '🧾 Ir a Cuentas por Pagar (Proveedores)',
                    url: '/credits/purchases'
                }
            };
        }

        default:
            return null;
    }
}
