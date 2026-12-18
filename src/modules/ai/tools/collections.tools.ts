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

export const COLLECTIONS_TOOL_DECLARATIONS = [
    {
        name: 'consultar_cuentas_por_cobrar_y_deudores',
        description: 'Consulta el saldo total pendiente por cobrar a clientes a crédito en la empresa y el listado de los principales clientes con deuda pendiente.',
        parameters: {
            type: 'OBJECT',
            properties: {
                limit: { type: 'NUMBER', description: 'Límite de clientes a listar. Por defecto 10.' }
            }
        }
    },
    {
        name: 'consultar_resumen_cobranza',
        description: 'Consulta las estadísticas de cobranza y abonos a créditos en el negocio para un rango de fechas. Proporciona total recaudado, cantidad de abonos y métodos de pago recibidos.',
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
        name: 'generar_pdf_cobranza',
        description: 'Genera el enlace de descarga del documento oficial PDF de cobranza (caja de cobranza y abonos) para el negocio en un rango de fechas.',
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
        name: 'generar_mensaje_cobranza_whatsapp',
        description: 'Genera un mensaje formal y cortés de cobranza para un cliente con cuotas o deuda pendiente, con enlace directo para abrir el chat de WhatsApp listo para enviar.',
        parameters: {
            type: 'OBJECT',
            properties: {
                clientSearch: { type: 'STRING', description: 'Nombre, teléfono o cédula del cliente a cobrar.' },
                tone: { type: 'STRING', description: 'Tono del mensaje: "cordial_recordatorio" o "formal_vencido". Por defecto "cordial_recordatorio".' }
            },
            required: ['clientSearch']
        }
    },
    {
        name: 'ejecutar_abonar_a_cliente',
        description: 'Prepara y registra un abono o pago a crédito de un cliente (FIFO). REGLA ESTRICTA: Nunca inventes método de pago ni elijas cliente al azar. Si falta el método de pago o hay varios clientes con el mismo nombre, devuélvelo al usuario para elegir. Usa confirmed=false primero para mostrar el resumen de abono y confirmed=true SOLO tras confirmación.',
        parameters: {
            type: 'OBJECT',
            properties: {
                clientSearch: { type: 'STRING', description: 'Nombre, apellido, cédula o teléfono del cliente (ej: "Pedro Pérez", "24890123").' },
                amountUSD: { type: 'NUMBER', description: 'Monto a abonar expresado en dólares USD (ej: 10). Usar cuando el usuario indique el monto en dólares o divisas.' },
                amountVES: { type: 'NUMBER', description: 'Monto a abonar expresado en Bolívares VES / Bs (ej: 4500). Usar únicamente si el usuario indicó el monto pagado en bolívares.' },
                payFullDebt: { type: 'BOOLEAN', description: 'Colocar en true si el usuario indica que el cliente pagó o canceló toda su deuda pendiente.' },
                paymentMethodName: { type: 'STRING', description: 'Método de pago exacto indicado por el usuario (ej: "Efectivo Dólares", "Efectivo Bolívares", "Pago Móvil", "Punto de Venta", "Zelle", "Transferencia"). NO inventar si el usuario no lo especificó.' },
                reference: { type: 'STRING', description: 'Número de referencia bancaria o nota del abono. Opcional.' },
                confirmed: { type: 'BOOLEAN', description: 'Pasar false para previsualizar el abono y pedir confirmación; pasar true ÚNICAMENTE cuando el usuario confirme.' }
            },
            required: ['clientSearch']
        }
    },
    {
        name: 'ejecutar_crear_cliente',
        description: 'Crea o registra un cliente nuevo en Guardián. REGLA ESTRICTA: Nunca inventes cédula ni nombre; si falta confirmed=true, muestra primero el resumen con confirmed=false y espera confirmación del usuario.',
        parameters: {
            type: 'OBJECT',
            properties: {
                name: { type: 'STRING', description: 'Nombre completo del cliente.' },
                ci: { type: 'STRING', description: 'Cédula o RIF numérico del cliente (6 a 10 dígitos).' },
                phone: { type: 'STRING', description: 'Número de teléfono del cliente (ej: 04141234567). Opcional.' },
                address: { type: 'STRING', description: 'Dirección del cliente. Opcional.' },
                confirmed: { type: 'BOOLEAN', description: 'false para mostrar resumen y confirmar; true solo tras confirmación.' }
            },
            required: ['name', 'ci']
        }
    }
];

export async function executeCollectionsTool(
    toolName: string,
    args: any,
    ctx: AiToolExecutionContext
): Promise<ToolExecutionResult | null> {
    const { businessId, tzOffset, defaultDate, userId, resolvedContext } = ctx;
    const effectiveUserId = ctx.effectiveUserId ?? userId ?? resolvedContext?.userId;

    switch (toolName) {
        case 'consultar_cuentas_por_cobrar_y_deudores': {
            const limit = Math.min(Number(args?.limit ?? 10), 30);
            const agg = await prisma.client.aggregate({
                where: { businessId, isActive: true, currentDebt: { gt: 0 } },
                _sum: { currentDebt: true },
                _count: { id: true }
            });

            const debtors = await prisma.client.findMany({
                where: { businessId, isActive: true, currentDebt: { gt: 0 } },
                select: {
                    id: true,
                    name: true,
                    ci: true,
                    phone: true,
                    currentDebt: true
                },
                orderBy: { currentDebt: 'desc' },
                take: limit
            });

            return {
                data: {
                    total_deuda_por_cobrar_usd: Number(Number(agg._sum.currentDebt || 0).toFixed(2)),
                    total_clientes_con_deuda: agg._count.id,
                    principales_deudores: debtors.map(d => ({
                        cliente: d.name,
                        cedula_rif: d.ci,
                        telefono: d.phone || 'No registrado',
                        saldo_pendiente_usd: Number(d.currentDebt)
                    }))
                }
            };
        }

        case 'consultar_resumen_cobranza': {
            const fromDate = args?.fromDate || defaultDate;
            const toDate = args?.toDate || fromDate;
            const res = await collectionsReportService.getOverview(businessId, { fromDate, toDate, tzOffset });
            return {
                data: {
                    periodo: `${fromDate} al ${toDate}`,
                    resultado: res.status === 200 ? res.data : { error: res.message }
                }
            };
        }

        case 'generar_pdf_cobranza': {
            const fromDate = args?.fromDate || defaultDate;
            const toDate = args?.toDate || fromDate;
            const endpoint = `/report/collections/pdf?fromDate=${fromDate}&toDate=${toDate}&tzOffset=${tzOffset}`;
            const action: AiChatAction = {
                type: 'DOWNLOAD_PDF',
                label: `📄 Descargar Reporte PDF de Cobranza (${fromDate} - ${toDate})`,
                endpoint,
                filename: `Reporte_Cobranza_${fromDate}_${toDate}.pdf`,
                params: { fromDate, toDate }
            };
            return {
                data: {
                    status: 'PDF_READY',
                    mensaje: `Reporte PDF de cobranza generado exitosamente para el período ${fromDate} a ${toDate}.`,
                    enlace_descarga: endpoint
                },
                action
            };
        }

        case 'generar_mensaje_cobranza_whatsapp': {
            const clientSearch = String(args?.clientSearch || '').trim();
            const tone = args?.tone || 'cordial_recordatorio';

            const { exactMatch, candidates } = await findBusinessClientCandidates(businessId, clientSearch, true);

            if (candidates.length === 0) {
                return {
                    data: {
                        status: 'NOT_FOUND',
                        mensaje: `No se encontró ningún cliente registrado que coincida con "${clientSearch}".`
                    }
                };
            }

            if (!exactMatch && candidates.length > 1) {
                const top = candidates.slice(0, 5);
                return {
                    data: {
                        status: 'AMBIGUOUS_CLIENT',
                        mensaje: `Encontré varios clientes que coinciden con "${clientSearch}". ¿A cuál deseas enviarle el mensaje de cobranza?`,
                        candidatos: top.map(c => ({
                            nombre: c.name,
                            cedula: c.ci || 'N/A',
                            telefono: c.phone || 'Sin teléfono',
                            deuda_pendiente_usd: Number(
                                (c.sales?.length
                                    ? c.sales.reduce((acc: number, s: any) => acc + Number(s.remainingBalance), 0)
                                    : Number(c.currentDebt || 0)
                                ).toFixed(2)
                            )
                        }))
                    },
                    suggestedOptions: top.map(c => `Cobranza WhatsApp a ${c.name}`)
                };
            }

            const client = exactMatch || candidates[0];
            const salesPendingUSD = Array.isArray(client.sales) && client.sales.length > 0
                ? client.sales.reduce((acc: number, s: any) => acc + Number(s.remainingBalance), 0)
                : Number(client.currentDebt || 0);
            const totalDeudaUSD = Number(salesPendingUSD.toFixed(2));

            const [business, rateRecord] = await Promise.all([
                prisma.business.findUnique({
                    where: { id: businessId },
                    select: { name: true, currentExchangeRate: true, document: true }
                }),
                resolveBusinessExchangeRate(businessId, prisma).catch(() => null)
            ]);

            const bcvRate = Number(rateRecord?.rate || business?.currentExchangeRate || 0);
            const totalBs = bcvRate > 0 ? Number((totalDeudaUSD * bcvRate).toFixed(2)) : 0;
            const bizName = business?.name || 'nuestra empresa';

            let msg = '';
            if (tone === 'formal_vencido' || totalDeudaUSD > 0) {
                const bsDetail = bcvRate > 0
                    ? ` (equivalente a Bs. ${totalBs.toLocaleString('es-VE')} a tasa oficial BCV de ${bcvRate.toFixed(2)})`
                    : '';
                msg = `Estimado(a) ${client.name}, le saludamos formalmente de ${bizName}. Le recordamos que presenta un saldo pendiente por un total de $${totalDeudaUSD.toFixed(2)} USD${bsDetail}. Agradecemos coordinar su pago a la brevedad para mantener su crédito y récord comercial al día. Quedamos atentos a su comprobante. ¡Muchas gracias!`;
            } else {
                msg = `Hola ${client.name}, te saludamos de ${bizName}. Esperamos te encuentres muy bien. Te escribimos cordialmente para consultar si requieres alguna cotización o pedido. ¡Feliz día!`;
            }

            const cleanPhone = (client.phone || '').replace(/[^0-9]/g, '');
            const waPhone = cleanPhone.startsWith('58') ? cleanPhone : (cleanPhone.startsWith('0') ? '58' + cleanPhone.slice(1) : cleanPhone);
            const waUrl = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;

            return {
                data: {
                    cliente: client.name,
                    cedula_rif: client.ci,
                    telefono: client.phone || 'Sin número registrado',
                    deuda_total_usd: Number(totalDeudaUSD.toFixed(2)),
                    deuda_total_bs: totalBs,
                    tasa_bcv_aplicada: bcvRate > 0 ? bcvRate : undefined,
                    mensaje_propuesto: msg,
                    enlace_whatsapp: waUrl
                },
                action: {
                    type: 'OPEN_WHATSAPP',
                    label: `📲 Abrir WhatsApp y Enviar a ${client.name}`,
                    url: waUrl
                }
            };
        }

        case 'ejecutar_abonar_a_cliente': {
            const clientSearch = String(args?.clientSearch || '').trim();
            const rawAmountUSD = args?.amountUSD !== undefined && args?.amountUSD !== null ? Number(args.amountUSD) : NaN;
            const rawAmountVES = args?.amountVES !== undefined && args?.amountVES !== null ? Number(args.amountVES) : NaN;
            const payFullDebt = Boolean(args?.payFullDebt);
            const paymentMethodName = String(args?.paymentMethodName || '').trim();
            const reference = String(args?.reference || 'Abono registrado por Guardián AI').trim();
            const confirmed = args?.confirmed === true;

            if (!clientSearch) {
                return { data: { status: 'ERROR', mensaje: 'Debes indicar el nombre, cédula o teléfono del cliente a abonar.' } };
            }

            // 1. Buscar cliente de la tienda (insensible a tildes/acentos y desambiguando homónimos)
            const { exactMatch, candidates } = await findBusinessClientCandidates(businessId, clientSearch, true);

            if (candidates.length === 0) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: `No se encontró ningún cliente activo en esta tienda que coincida con "${clientSearch}". Verifica el nombre o regístralo primero.`
                    }
                };
            }

            if (!exactMatch && candidates.length > 1) {
                const top = candidates.slice(0, 5);
                return {
                    data: {
                        status: 'AMBIGUOUS_CLIENT',
                        mensaje: `Encontré varios clientes que coinciden con "${clientSearch}". Indica exactamente a cuál se aplica el abono:`,
                        candidatos: top.map(c => ({
                            nombre: c.name,
                            cedula: c.ci || 'N/A',
                            telefono: c.phone || 'S/T',
                            deuda_usd: Number(
                                (c.sales?.length
                                    ? c.sales.reduce((acc: number, s: any) => acc + Number(s.remainingBalance), 0)
                                    : Number(c.currentDebt || 0)
                                ).toFixed(2)
                            )
                        }))
                    },
                    suggestedOptions: top.map(c => `Abonar a ${c.name} (CI: ${c.ci})`)
                };
            }

            const client = exactMatch || candidates[0];

            // 2. Buscar ventas a crédito pendientes (con saldo mayor a 0)
            const pendingSales = await prisma.sale.findMany({
                where: {
                    businessId,
                    clientId: client.id,
                    status: { not: 'CANCELLED' },
                    deletedAt: null,
                    remainingBalance: { gt: 0 }
                },
                orderBy: { createdAt: 'asc' },
                include: {
                    installments: {
                        where: { status: { not: InstallmentStatus.PAID } },
                        orderBy: { dueDate: 'asc' }
                    }
                }
            });

            if (pendingSales.length === 0) {
                return {
                    data: {
                        status: 'SIN_DEUDA',
                        cliente: client.name,
                        cedula_rif: client.ci,
                        deuda_actual_usd: 0,
                        mensaje: `El cliente ${client.name} está al día. No tiene facturas ni cuentas pendientes por cobrar.`
                    }
                };
            }

            // 3. Resolver Tasa de Cambio Oficial de la tienda
            const exchangeRate = await resolveBusinessExchangeRate(businessId, prisma);
            if (!exchangeRate || Number(exchangeRate.rate) <= 0) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'No hay una tasa de cambio activa configurada en el sistema para procesar el abono.'
                    }
                };
            }
            const rateDec = new Decimal(exchangeRate.rate);

            // Calcular deuda total real acumulada en facturas pendientes
            const totalPendingDebtDec = pendingSales.reduce(
                (acc, s) => acc.add(new Decimal(s.remainingBalance)),
                new Decimal(0)
            ).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

            // Determinar el monto en USD a abonar (desde amountUSD, amountVES o payFullDebt)
            let targetAmountUSDDec: Decimal;
            let preferredCurrency: 'USD' | 'VES' = 'USD';

            if (payFullDebt && (isNaN(rawAmountUSD) || rawAmountUSD <= 0) && (isNaN(rawAmountVES) || rawAmountVES <= 0)) {
                targetAmountUSDDec = totalPendingDebtDec;
            } else if (!isNaN(rawAmountUSD) && rawAmountUSD > 0) {
                targetAmountUSDDec = new Decimal(rawAmountUSD).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                preferredCurrency = 'USD';
            } else if (!isNaN(rawAmountVES) && rawAmountVES > 0) {
                targetAmountUSDDec = new Decimal(rawAmountVES).div(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                preferredCurrency = 'VES';
            } else {
                return {
                    data: {
                        status: 'MISSING_FIELDS',
                        cliente: client.name,
                        deuda_pendiente_usd: Number(totalPendingDebtDec.toFixed(2)),
                        mensaje: `${client.name} tiene una deuda pendiente de $${totalPendingDebtDec.toFixed(2)} USD. ¿Cuánto va a abonar (en $ o Bs.) y con qué método de pago?`
                    },
                    suggestedOptions: [
                        `Cancelar deuda completa ($${totalPendingDebtDec.toFixed(2)})`,
                        `Abonar $10 a ${client.name}`
                    ]
                };
            }

            // 4. Exigir método de pago real de esta tienda (cero suposiciones silenciosas)
            const activeMethods = await listActiveStorePaymentMethods(businessId);
            if (!paymentMethodName) {
                return {
                    data: {
                        status: 'MISSING_FIELDS',
                        cliente: client.name,
                        monto_a_abonar_usd: Number(targetAmountUSDDec.toFixed(2)),
                        deuda_actual_usd: Number(totalPendingDebtDec.toFixed(2)),
                        metodos_pago_disponibles: activeMethods.map(m => `${m.name} (${m.currency})`),
                        mensaje: `Para abonar $${targetAmountUSDDec.toFixed(2)} USD a ${client.name} (deuda actual: $${totalPendingDebtDec.toFixed(2)}), ¿con qué método de pago canceló?`
                    },
                    suggestedOptions: activeMethods.slice(0, 6).map(m => m.name)
                };
            }

            const paymentMethod = await resolveStorePaymentMethod(
                businessId,
                paymentMethodName,
                preferredCurrency
            );

            if (!paymentMethod) {
                return {
                    data: {
                        status: 'ERROR',
                        mensaje: 'No hay métodos de pago activos configurados en la empresa.'
                    }
                };
            }

            // Si el método es COP, obtener tasa COP de la tienda
            let copRateDec = new Decimal(4000);
            if (paymentMethod.currency === 'COP') {
                const biz = await prisma.business.findUnique({ where: { id: businessId } });
                if ((biz as any)?.copExchangeRate && Number((biz as any).copExchangeRate) > 0) {
                    copRateDec = new Decimal((biz as any).copExchangeRate);
                }
            }

            // 5. Buscar caja registradora abierta (priorizando la del usuario que ejecuta)
            const myMember = await resolveActiveMemberForUser(businessId, effectiveUserId);
            let openRegister = myMember ? await prisma.cashRegister.findFirst({
                where: { businessId, memberId: myMember.id, status: CashStatus.OPEN },
                include: { member: { select: { user: { select: { name: true } } } } }
            }) : null;
            if (!openRegister) {
                openRegister = await prisma.cashRegister.findFirst({
                    where: { businessId, status: CashStatus.OPEN },
                    include: { member: { select: { user: { select: { name: true } } } } }
                });
            }

            const previewAppliedUSD = targetAmountUSDDec.gt(totalPendingDebtDec) ? totalPendingDebtDec : targetAmountUSDDec;
            const previewAppliedBs = previewAppliedUSD.mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            const previewRemainingUSD = totalPendingDebtDec.sub(previewAppliedUSD).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

            if (!confirmed) {
                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        mensaje: `Resumen del abono para ${client.name} listo para confirmar.`,
                        resumen_abono: {
                            cliente: client.name,
                            cedula_rif: client.ci,
                            deuda_actual_usd: Number(totalPendingDebtDec.toFixed(2)),
                            monto_abono_usd: Number(previewAppliedUSD.toFixed(2)),
                            monto_abono_bs: Number(previewAppliedBs.toFixed(2)),
                            metodo_pago: `${paymentMethod.name} (${paymentMethod.currency})`,
                            saldo_restante_usd: Number(previewRemainingUSD.toFixed(2)),
                            caja_destino: openRegister ? (openRegister.member?.user?.name || `Caja #${openRegister.id}`) : 'Ingreso directo en Cobranzas'
                        }
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: '✅ Confirmar y Aplicar Abono',
                        summaryLines: [
                            { label: 'Cliente', value: `${client.name} (${client.ci})` },
                            { label: 'Deuda actual', value: `$${totalPendingDebtDec.toFixed(2)} USD` },
                            { label: 'Método de pago', value: `${paymentMethod.name} (${paymentMethod.currency})` },
                            { label: 'Saldo restante tras abono', value: `$${previewRemainingUSD.toFixed(2)} USD` }
                        ],
                        totalLabel: `Abono: $${previewAppliedUSD.toFixed(2)} USD (Bs. ${previewAppliedBs.toFixed(2)})`,
                        confirmMessage: `Sí, confirmo y autorizo registrar el abono de $${previewAppliedUSD.toFixed(2)} USD a ${client.name} por ${paymentMethod.name}.`,
                        cancelMessage: 'Cancelar el abono.'
                    },
                    suggestedOptions: ['✅ Confirmar abono', '💳 Cambiar método de pago', '❌ Cancelar']
                };
            }

            // 6. Aplicar Abono en Cascada (FIFO) sobre las facturas pendientes
            let remainingToDistributeUSD = targetAmountUSDDec;
            const initialRequestedUSD = targetAmountUSDDec;
            let lastErrorMsg = '';

            const appliedBreakdown: Array<{
                recibo: string;
                ventaId: number;
                montoAplicadoUSD: number;
                montoAplicadoBs: number;
                saldoAnteriorFacturaUSD: number;
                saldoRestanteFacturaUSD: number;
                estadoFinal: string;
            }> = [];

            for (const sale of pendingSales) {
                if (remainingToDistributeUSD.lte(new Decimal(0.01))) break;

                const saleDebtUSD = new Decimal(sale.remainingBalance).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                const paymentForThisSaleUSD = remainingToDistributeUSD.gte(saleDebtUSD)
                    ? saleDebtUSD
                    : remainingToDistributeUSD;

                // IMPORTANTE: SaleService.addPayment espera data.amount en la moneda nativa del PaymentMethod:
                // - Si paymentMethod.currency === 'USD', data.amount va en USD.
                // - Si paymentMethod.currency === 'VES', data.amount va en Bolívares (VES) porque addPayment divide entre rate.
                // - Si paymentMethod.currency === 'COP', data.amount va en Pesos (COP) porque addPayment divide entre copRate.
                let amountInMethodCurrency: number;
                if (paymentMethod.currency === 'USD') {
                    amountInMethodCurrency = Number(paymentForThisSaleUSD.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
                } else if (paymentMethod.currency === 'COP') {
                    amountInMethodCurrency = Number(paymentForThisSaleUSD.mul(copRateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
                } else {
                    // VES
                    amountInMethodCurrency = Number(paymentForThisSaleUSD.mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
                }

                const payResult = await saleService.addPayment(businessId, sale.id, {
                    paymentMethodId: paymentMethod.id,
                    amount: amountInMethodCurrency,
                    exchangeRateId: exchangeRate.id,
                    reference: reference,
                    cashRegisterId: openRegister ? openRegister.id : null
                });

                if (payResult.status === 200) {
                    remainingToDistributeUSD = remainingToDistributeUSD.sub(paymentForThisSaleUSD);
                    const payData = payResult.data as any;
                    const realUpdatedBalance = payData?.sale?.remainingBalance !== undefined
                        ? Math.max(0, Number(Number(payData.sale.remainingBalance).toFixed(2)))
                        : Math.max(0, Number(saleDebtUSD.sub(paymentForThisSaleUSD).toFixed(2)));

                    appliedBreakdown.push({
                        recibo: sale.receiptNumber ? `Factura #${sale.receiptNumber}` : `Venta #${sale.id}`,
                        ventaId: sale.id,
                        montoAplicadoUSD: Number(paymentForThisSaleUSD.toFixed(2)),
                        montoAplicadoBs: Number(paymentForThisSaleUSD.mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)),
                        saldoAnteriorFacturaUSD: Number(saleDebtUSD.toFixed(2)),
                        saldoRestanteFacturaUSD: realUpdatedBalance,
                        estadoFinal: realUpdatedBalance <= 0.05 ? 'TOTALMENTE_PAGADA' : 'ABONADA_PARCIAL'
                    });
                } else {
                    lastErrorMsg = payResult.message || 'No se pudo procesar el abono en la factura.';
                }
            }

            if (appliedBreakdown.length === 0) {
                return {
                    data: {
                        status: 'ERROR',
                        cliente: client.name,
                        mensaje: lastErrorMsg || `No se pudo aplicar el abono a las facturas pendientes de ${client.name}.`
                    }
                };
            }

            const totalAppliedUSD = Number(initialRequestedUSD.sub(remainingToDistributeUSD).toFixed(2));
            const totalAppliedBs = Number(new Decimal(totalAppliedUSD).mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
            const unappliedExcessUSD = Math.max(0, Number(remainingToDistributeUSD.toFixed(2)));

            const updatedClient = await prisma.client.findUnique({
                where: { id: client.id },
                select: { id: true, name: true, ci: true, phone: true, currentDebt: true }
            });

            const newTotalDebtUSD = Number(Number(updatedClient?.currentDebt || 0).toFixed(2));
            const newTotalDebtBs = Number(new Decimal(newTotalDebtUSD).mul(rateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));

            const action: AiChatAction = {
                type: 'NAVIGATE',
                label: `👁️ Ver Cuenta de ${client.name} en Cuentas por Cobrar`,
                url: '/credits/sales'
            };

            const registerName = openRegister
                ? (openRegister.member?.user?.name ? `Caja de ${openRegister.member.user.name}` : `Caja #${openRegister.id}`)
                : 'Ingreso directo en Cobranzas (Sin caja de mostrador abierta)';

            const excessNotice = unappliedExcessUSD > 0.01
                ? ` Nota: El cliente solo debía ${totalAppliedUSD.toFixed(2)} USD, por lo que su deuda quedó en $0.00 USD (excedente no aplicado: ${unappliedExcessUSD.toFixed(2)} USD).`
                : '';

            return {
                data: {
                    status: 'EXITOSO',
                    cliente: client.name,
                    cedula_rif: client.ci,
                    deuda_anterior_global_usd: Number(totalPendingDebtDec.toFixed(2)),
                    monto_total_abonado_usd: totalAppliedUSD,
                    monto_total_abonado_ves: totalAppliedBs,
                    tasa_bcv_aplicada: Number(rateDec.toFixed(2)),
                    metodo_pago_usado: `${paymentMethod.name} (${paymentMethod.currency})`,
                    deuda_restante_global_usd: newTotalDebtUSD,
                    deuda_restante_global_ves: newTotalDebtBs,
                    caja_registradora_ingresada: registerName,
                    desglose_por_factura: appliedBreakdown,
                    mensaje: `¡Abono procesado con éxito! Se descontaron ${totalAppliedUSD.toFixed(2)} USD (Bs. ${totalAppliedBs.toFixed(2)}) de la deuda de ${client.name} mediante ${paymentMethod.name}. Saldo pendiente actual: ${newTotalDebtUSD.toFixed(2)} USD (Bs. ${newTotalDebtBs.toFixed(2)}).${excessNotice}`
                },
                action
            };
        }

        case 'ejecutar_crear_cliente': {
            const rawName = String(args?.name || '').trim();
            const cleanCi = String(args?.ci || '').replace(/\D/g, '');
            const cleanPhone = String(args?.phone || '').trim() || '00000000000';
            const cleanAddress = String(args?.address || '').trim() || 'Sin dirección';
            const confirmed = Boolean(args?.confirmed);

            if (!rawName || !cleanCi || cleanCi.length < 6 || cleanCi.length > 10) {
                return {
                    data: {
                        status: 'MISSING_FIELDS',
                        mensaje: 'Para registrar al cliente necesito su nombre completo y su cédula/RIF numérica (entre 6 y 10 dígitos).'
                    }
                };
            }

            const existing = await prisma.client.findFirst({
                where: { businessId, ci: cleanCi },
                select: { id: true, name: true, ci: true, phone: true }
            });

            if (existing) {
                return {
                    data: {
                        status: 'ALREADY_EXISTS',
                        cliente: existing,
                        mensaje: `El cliente con cédula ${cleanCi} ya existe en la tienda: ${existing.name}.`
                    },
                    action: {
                        type: 'NAVIGATE',
                        label: '👥 Ver Directorio de Clientes',
                        url: '/clients'
                    }
                };
            }

            if (!confirmed) {
                return {
                    data: {
                        status: 'CONFIRMATION_REQUIRED',
                        resumen: { nombre: rawName, cedula: cleanCi, telefono: cleanPhone, direccion: cleanAddress },
                        mensaje: `¿Confirmas registrar al cliente ${rawName} (CI: ${cleanCi})?`
                    },
                    action: {
                        type: 'ACTION_CONFIRM',
                        label: `Confirmar Cliente: ${rawName}`,
                        confirmMessage: `Sí, confirmo registrar al cliente ${rawName} con cédula ${cleanCi}.`,
                        cancelMessage: 'Cancelar registro de cliente.',
                        summaryLines: [
                            { label: 'Nombre', value: rawName },
                            { label: 'Cédula / RIF', value: cleanCi },
                            { label: 'Teléfono', value: cleanPhone },
                            { label: 'Dirección', value: cleanAddress }
                        ]
                    }
                };
            }

            const created = await prisma.client.create({
                data: {
                    businessId,
                    name: rawName,
                    ci: cleanCi,
                    phone: cleanPhone,
                    address: cleanAddress
                }
            });

            return {
                data: {
                    status: 'EXITOSO',
                    cliente: created,
                    mensaje: `¡Cliente ${created.name} (CI: ${created.ci}) registrado correctamente en Guardián!`
                },
                action: {
                    type: 'NAVIGATE',
                    label: '👥 Ir a Clientes',
                    url: '/clients'
                }
            };
        }

        default:
            return null;
    }
}
