import { prisma } from '@/configs';
import { ONLINE_ORDER_PREFIX, parseOnlineOrderNotes } from '@/modules/store/store.service';

const RETENTION_DAYS = 60;

/**
 * Limpia automáticamente las imágenes Base64 (proofImage) de pedidos online
 * con más de 60 días (2 meses), manteniendo intactos todos los datos del pedido.
 */
export async function cleanupExpiredOnlineOrderProofs() {
    try {
        const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);

        const oldOrders = await prisma.order.findMany({
            where: {
                tableId: null,
                createdAt: { lt: cutoff },
                notes: { startsWith: ONLINE_ORDER_PREFIX },
            },
            select: { id: true, notes: true },
            take: 500,
        });

        let cleaned = 0;
        for (const order of oldOrders) {
            const meta = parseOnlineOrderNotes(order.notes);
            if (!meta || !meta.proofImage) continue;

            const updatedMeta = {
                ...meta,
                proofImage: '',
                proofPurgedAt: new Date().toISOString(),
            };

            await prisma.order.update({
                where: { id: order.id },
                data: { notes: `${ONLINE_ORDER_PREFIX}${JSON.stringify(updatedMeta)}` },
            });
            cleaned++;
        }

        if (cleaned > 0) {
            console.log(`[Cron] Capturas de pedidos online depuradas (>60 días): ${cleaned}`);
        }
    } catch (error) {
        console.error('[Cron] Error depurando capturas de pedidos online:', error);
    }
}
