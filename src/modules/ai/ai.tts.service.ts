import axios from 'axios';

interface TtsCacheEntry {
    audio: Buffer;
    expiresAt: number;
}

export class AiTtsService {
    private cache = new Map<string, TtsCacheEntry>();
    private static readonly MAX_CACHE = 40;
    private static readonly CACHE_TTL_MS = 15 * 60 * 1000;

    private cleanTextForSpeech(raw: string): string {
        return raw
            .replace(/\|[^\n]+\|/g, ' ') // omitir tablas crudas extensas
            .replace(/###?\s*/g, '')
            .replace(/\*\*/g, '')
            .replace(/\*/g, '')
            .replace(/`([^`]+)`/g, '$1')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/https?:\/\/\S+/g, '')
            .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 1200);
    }

    async synthesizeSpanish(rawText: string, apiKey: string): Promise<Buffer> {
        if (!apiKey) {
            throw new Error('GEMINI_API_KEY no configurada.');
        }

        const text = this.cleanTextForSpeech(rawText);
        if (!text) {
            throw new Error('Texto vacío para síntesis de voz.');
        }

        const now = Date.now();
        const cached = this.cache.get(text);
        if (cached && cached.expiresAt > now) {
            return cached.audio;
        }

        const models = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
        let lastErr: any = null;

        for (const model of models) {
            try {
                const res = await axios.post(
                    'https://generativelanguage.googleapis.com/v1beta/interactions',
                    {
                        model,
                        input: [
                            {
                                type: 'user_input',
                                content: [
                                    {
                                        type: 'text',
                                        text,
                                        annotations: [
                                            {
                                                type: 'speech_metadata',
                                                style: 'clear, warm, professional Latin American Spanish executive assistant'
                                            }
                                        ]
                                    }
                                ]
                            }
                        ],
                        response_format: { type: 'audio' },
                        generation_config: {
                            speech_config: [{ voice: 'Kore' }]
                        }
                    },
                    {
                        headers: {
                            'x-goog-api-key': apiKey,
                            'Content-Type': 'application/json'
                        },
                        timeout: 20000
                    }
                );

                const steps = res.data?.steps || [];
                let audioBase64: string | null = null;
                for (const step of steps) {
                    if (step?.type === 'model_output' && Array.isArray(step.content)) {
                        for (const c of step.content) {
                            if (c?.type === 'audio' && c.data) {
                                audioBase64 = c.data;
                            }
                        }
                    }
                }

                if (audioBase64) {
                    const buf = Buffer.from(audioBase64, 'base64');
                    if (this.cache.size >= AiTtsService.MAX_CACHE) {
                        const firstKey = this.cache.keys().next().value;
                        if (firstKey) this.cache.delete(firstKey);
                    }
                    this.cache.set(text, { audio: buf, expiresAt: now + AiTtsService.CACHE_TTL_MS });
                    return buf;
                }
            } catch (err: any) {
                lastErr = err;
                console.warn(`[Guardián AI TTS] Falló ${model}:`, err?.response?.status || err?.message);
            }
        }

        throw new Error(lastErr?.message || 'No se pudo sintetizar el audio.');
    }
}
