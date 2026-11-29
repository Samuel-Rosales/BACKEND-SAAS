import { prisma } from '@/configs';
import { ToolExecutionResult } from '../ai.interface';
import { AiToolExecutionContext, parseDateRange } from './shared';

export const RESTAURANT_TOOL_DECLARATIONS = [
    {
        name: 'consultar_estado_restaurante',
        description: 'Consulta el estado en vivo del módulo de restaurante (mesas disponibles/ocupadas y pedidos activos o del día con montos y estados).',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromDate: { type: 'STRING', description: 'Fecha inicio YYYY-MM-DD. Opcional, por defecto hoy.' },
                toDate: { type: 'STRING', description: 'Fecha fin YYYY-MM-DD. Opcional, por defecto hoy.' }
            }
        }
    }
];

export async function executeRestaurantTool(
    toolName: string,
    args: any,
    ctx: AiToolExecutionContext
): Promise<ToolExecutionResult | null> {
    const { businessId, tzOffset, defaultDate } = ctx;

    switch (toolName) {
        case 'consultar_estado_restaurante': {
            const business = await prisma.business.findUnique({
                where: { id: businessId },
                select: { name: true, businessCategory: { select: { isRestaurant: true } } }
            });

            if (!business?.businessCategory?.isRestaurant) {
                return {
                    data: {
                        status: 'NOT_RESTAURANT',
                        mensaje: `El negocio "${business?.name || 'actual'}" no tiene activado el modo Restaurante.`
                    }
                };
            }

            const { fromStr, toStr, startDate, endDate } = parseDateRange(
                args?.fromDate || defaultDate,
                args?.toDate || args?.fromDate || defaultDate,
                tzOffset
            );

            const [tables, orders] = await Promise.all([
                prisma.restaurantTable.findMany({
                    where: { businessId, isActive: true },
                    orderBy: { name: 'asc' },
                    select: { id: true, name: true, capacity: true, status: true }
                }),
                prisma.order.findMany({
                    where: {
                        businessId,
                        createdAt: { gte: startDate, lte: endDate }
                    },
                    orderBy: { createdAt: 'desc' },
                    take: 30,
                    include: {
                        table: { select: { name: true } },
                        client: { select: { name: true } }
                    }
                })
            ]);

            const availableTables = tables.filter(t => t.status === 'AVAILABLE').length;
            const occupiedTables = tables.filter(t => t.status === 'OCCUPIED').length;
            const activeOrders = orders.filter(o => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
            const totalOrdersAmount = orders
                .filter(o => o.status !== 'CANCELLED')
                .reduce((acc, o) => acc + Number(o.totalAmount || 0), 0);

            return {
                data: {
                    periodo: `${fromStr} al ${toStr}`,
                    mesas: {
                        total: tables.length,
                        disponibles: availableTables,
                        ocupadas: occupiedTables,
                        detalle: tables.map(t => ({
                            nombre: t.name,
                            capacidad: t.capacity || 0,
                            estado: t.status
                        }))
                    },
                    pedidos: {
                        total_periodo: orders.length,
                        activos_en_curso: activeOrders.length,
                        monto_total_usd: Number(totalOrdersAmount.toFixed(2)),
                        recientes: orders.slice(0, 12).map(o => ({
                            numero: o.orderNumber,
                            mesa: o.table?.name || 'Para llevar / Barra',
                            cliente: o.client?.name || 'Mostrador',
                            estado: o.status,
                            pagado: o.isPaid,
                            total_usd: Number(o.totalAmount || 0)
                        }))
                    }
                },
                action: {
                    type: 'NAVIGATE',
                    label: '🍽️ Ir a Pedidos de Restaurante',
                    url: '/restaurant/orders'
                }
            };
        }

        default:
            return null;
    }
}
