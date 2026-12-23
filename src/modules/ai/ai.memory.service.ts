import { prisma } from '@/configs';
import { AiChatAction, AiSubagentInfo } from './ai.interface';

export interface PersistedAiMessage {
    id: string;
    role: 'user' | 'model';
    text: string;
    subagent?: AiSubagentInfo;
    actions?: AiChatAction[];
    suggestedOptions?: string[];
    timestamp: string;
}

export class AiMemoryService {
    async getHistory(businessId: number, userId?: number, limit: number = 24): Promise<PersistedAiMessage[]> {
        if (!userId) return [];
        try {
            const rows = await prisma.aiChatMessage.findMany({
                where: { businessId, userId },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: Math.min(50, Math.max(1, limit))
            });

            return rows.reverse().map((r) => ({
                id: `db-${r.id}`,
                role: r.role === 'user' ? 'user' : 'model',
                text: r.text,
                subagent: (r.subagentJson as unknown as AiSubagentInfo) || undefined,
                actions: (r.actionsJson as unknown as AiChatAction[]) || undefined,
                suggestedOptions: (r.suggestedOptions as unknown as string[]) || undefined,
                timestamp: r.createdAt.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })
            }));
        } catch (err: any) {
            console.warn('[Guardián AI Memory] No se pudo leer historial persistente:', err?.message);
            return [];
        }
    }

    async appendTurn(params: {
        businessId: number;
        userId?: number;
        userText: string;
        modelText: string;
        subagent?: AiSubagentInfo;
        actions?: AiChatAction[];
        suggestedOptions?: string[];
        route?: string;
    }) {
        if (!params.userId) return;
        try {
            await prisma.aiChatMessage.createMany({
                data: [
                    {
                        businessId: params.businessId,
                        userId: params.userId,
                        role: 'user',
                        text: params.userText,
                        route: params.route ? params.route.slice(0, 255) : null
                    },
                    {
                        businessId: params.businessId,
                        userId: params.userId,
                        role: 'model',
                        text: params.modelText,
                        subagentJson: (params.subagent as any) ?? undefined,
                        actionsJson: (params.actions && params.actions.length > 0 ? params.actions : undefined) as any,
                        suggestedOptions: (params.suggestedOptions && params.suggestedOptions.length > 0 ? params.suggestedOptions : undefined) as any,
                        route: params.route ? params.route.slice(0, 255) : null
                    }
                ]
            });
        } catch (err: any) {
            console.warn('[Guardián AI Memory] No se pudo guardar turno en BD:', err?.message);
        }
    }

    async clearHistory(businessId: number, userId?: number) {
        if (!userId) return;
        try {
            await prisma.aiChatMessage.deleteMany({
                where: { businessId, userId }
            });
        } catch (err: any) {
            console.warn('[Guardián AI Memory] No se pudo limpiar historial:', err?.message);
        }
    }
}
