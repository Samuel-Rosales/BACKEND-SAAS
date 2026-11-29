import { Request, Response } from 'express';
import { AiService } from './ai.service';

const aiService = new AiService();

export class AiController {
    chat = async (req: Request, res: Response) => {
        try {
            const { businessId } = req.user;
            const { message, history, tzOffset, localDate, currentRoute, attachments } = req.body;

            const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
            if ((!message || typeof message !== 'string' || !message.trim()) && !hasAttachments) {
                return res.status(400).json({ message: 'Debe proporcionar un mensaje o adjunto válido.' });
            }

            if (history && !Array.isArray(history)) {
                return res.status(400).json({ message: 'El historial debe ser un arreglo de mensajes.' });
            }

            const parsedTzOffset = tzOffset !== undefined && !isNaN(Number(tzOffset)) ? Number(tzOffset) : 240;
            const userId = req.user?.id ? Number(req.user.id) : undefined;
            const isSuperAdmin = Boolean(req.user?.isSuperAdmin);

            const result = await aiService.chat(
                businessId,
                typeof message === 'string' ? message.trim() : '',
                history || [],
                parsedTzOffset,
                localDate,
                userId,
                isSuperAdmin,
                typeof currentRoute === 'string' ? currentRoute : undefined,
                Array.isArray(attachments) ? attachments : []
            );

            return res.status(200).json({
                message: result.text,
                actions: result.actions,
                modelUsed: result.modelUsed,
                subagent: result.subagent,
                suggestedOptions: result.suggestedOptions,
                usage: result.usage
            });
        } catch (error: any) {
            console.error('[AiController] Error en chat:', error.message);
            return res.status(500).json({
                message: error.message || 'Error al procesar la consulta con el asistente.'
            });
        }
    };

    chatStream = async (req: Request, res: Response) => {
        const { businessId } = req.user;
        const { message, history, tzOffset, localDate, currentRoute, attachments } = req.body || {};

        const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
        if ((!message || typeof message !== 'string' || !message.trim()) && !hasAttachments) {
            return res.status(400).json({ message: 'Debe proporcionar un mensaje o adjunto válido.' });
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();

        let clientClosed = false;
        req.on('close', () => {
            clientClosed = true;
        });

        const sendSse = (payload: any) => {
            if (clientClosed || res.writableEnded) return;
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
        };

        try {
            const parsedTzOffset = tzOffset !== undefined && !isNaN(Number(tzOffset)) ? Number(tzOffset) : 240;
            const userId = req.user?.id ? Number(req.user.id) : undefined;
            const isSuperAdmin = Boolean(req.user?.isSuperAdmin);

            await aiService.chatStream(
                {
                    businessId,
                    userMessage: typeof message === 'string' ? message.trim() : '',
                    history: Array.isArray(history) ? history : [],
                    tzOffset: parsedTzOffset,
                    clientLocalDate: localDate,
                    userId,
                    isSuperAdmin,
                    currentRoute: typeof currentRoute === 'string' ? currentRoute : undefined,
                    attachments: Array.isArray(attachments) ? attachments : []
                },
                (ev) => sendSse(ev)
            );
        } catch (error: any) {
            console.error('[AiController] Error en chatStream:', error.message);
            sendSse({
                type: 'error',
                error: error.message || 'Error al transmitir la respuesta del asistente.'
            });
        } finally {
            if (!res.writableEnded) {
                res.end();
            }
        }
    };

    getUsage = async (req: Request, res: Response) => {
        try {
            const { businessId } = req.user;
            const { tzOffset } = req.query;
            const parsedTzOffset = tzOffset !== undefined && !isNaN(Number(tzOffset)) ? Number(tzOffset) : 240;
            const usage = await aiService.getUsage(businessId, parsedTzOffset);
            return res.status(200).json(usage);
        } catch (error: any) {
            console.error('[AiController] Error en getUsage:', error.message);
            return res.status(500).json({ message: 'Error al consultar el consumo de IA.' });
        }
    };

    getHistory = async (req: Request, res: Response) => {
        try {
            const { businessId } = req.user;
            const userId = req.user?.id ? Number(req.user.id) : undefined;
            const limit = req.query.limit ? Number(req.query.limit) : 24;
            const messages = await aiService.getHistory(businessId, userId, isNaN(limit) ? 24 : limit);
            return res.status(200).json({ messages });
        } catch (error: any) {
            console.error('[AiController] Error en getHistory:', error.message);
            return res.status(500).json({ message: 'Error al consultar historial de IA.' });
        }
    };

    clearHistory = async (req: Request, res: Response) => {
        try {
            const { businessId } = req.user;
            const userId = req.user?.id ? Number(req.user.id) : undefined;
            await aiService.clearHistory(businessId, userId);
            return res.status(200).json({ cleared: true });
        } catch (error: any) {
            console.error('[AiController] Error en clearHistory:', error.message);
            return res.status(500).json({ message: 'Error al limpiar historial de IA.' });
        }
    };

    synthesizeSpeech = async (req: Request, res: Response) => {
        try {
            const { text } = req.body || {};
            if (!text || typeof text !== 'string' || !text.trim()) {
                return res.status(400).json({ message: 'Debe proporcionar un texto para sintetizar.' });
            }
            const wavBuffer = await aiService.synthesizeSpeech(text);
            res.setHeader('Content-Type', 'audio/wav');
            res.setHeader('Cache-Control', 'private, max-age=900');
            return res.status(200).send(wavBuffer);
        } catch (error: any) {
            console.warn('[AiController] TTS Neural no disponible:', error.message);
            return res.status(503).json({ message: error.message || 'Síntesis neural temporalmente no disponible.' });
        }
    };
}
