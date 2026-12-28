export interface InternetImageResult {
    title: string;
    image: string;
    thumbnail: string;
}

const BROWSER_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function isHttpsUrl(url: unknown): url is string {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed.startsWith('https://') || trimmed.length > 1500) return false;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export class ImageSearchService {
    /**
     * Busca imágenes en internet (mismo motor probado del proyecto Farmacia):
     * 1. DuckDuckGo Image Search (vqd token + /i.js)
     * 2. Fallback automático a Wikimedia Commons
     */
    static async search(rawQuery: string): Promise<InternetImageResult[]> {
        const query = String(rawQuery || '').trim().slice(0, 120);
        if (!query) return [];

        let results: InternetImageResult[] = [];

        // 1. DuckDuckGo Image Search
        try {
            const tokenUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;
            const tokenRes = await fetch(tokenUrl, {
                headers: { 'User-Agent': BROWSER_UA },
                signal: AbortSignal.timeout(6000),
            });
            if (tokenRes.ok) {
                const html = await tokenRes.text();
                const vqdMatch =
                    html.match(/vqd=([0-9-]+)/) ||
                    html.match(/vqd="([a-zA-Z0-9_-]+)"/) ||
                    html.match(/vqd='([a-zA-Z0-9_-]+)'/) ||
                    html.match(/vqd=([a-zA-Z0-9_-]+)/);

                if (vqdMatch?.[1]) {
                    const vqd = encodeURIComponent(vqdMatch[1]);
                    const apiUrl = `https://duckduckgo.com/i.js?l=es-es&o=json&q=${encodeURIComponent(query)}&vqd=${vqd}&f=,,,;&p=1`;
                    const apiRes = await fetch(apiUrl, {
                        headers: {
                            'User-Agent': BROWSER_UA,
                            Referer: 'https://duckduckgo.com/',
                        },
                        signal: AbortSignal.timeout(6000),
                    });
                    if (apiRes.ok) {
                        const data: any = await apiRes.json();
                        if (data && Array.isArray(data.results)) {
                            const seen = new Set<string>();
                            for (const r of data.results) {
                                const img = r?.image;
                                const thumb = isHttpsUrl(r?.thumbnail) ? r.thumbnail : img;
                                if (!isHttpsUrl(img) || seen.has(img)) continue;
                                seen.add(img);
                                results.push({
                                    title: String(r?.title || query).trim().slice(0, 140),
                                    image: img,
                                    thumbnail: thumb,
                                });
                                if (results.length >= 20) break;
                            }
                        }
                    }
                }
            }
        } catch (err: any) {
            console.warn('[ImageSearch] DDG error, trying Wikimedia fallback:', err?.message || err);
        }

        // 2. Fallback a Wikimedia Commons si DuckDuckGo no devolvió resultados
        if (results.length === 0) {
            try {
                const wikiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=14&prop=imageinfo&iiprop=url|thumburl&iiurlwidth=400&format=json`;
                const wikiRes = await fetch(wikiUrl, {
                    headers: { 'User-Agent': 'GuardianPOS/1.0 (https://guardian.com.ve)' },
                    signal: AbortSignal.timeout(5000),
                });
                if (wikiRes.ok) {
                    const wikiData: any = await wikiRes.json();
                    const pages = wikiData?.query?.pages ? Object.values(wikiData.query.pages) : [];
                    const seen = new Set<string>();
                    for (const p of pages as any[]) {
                        const info = p?.imageinfo?.[0];
                        const img = info?.url;
                        const thumb = isHttpsUrl(info?.thumburl) ? info.thumburl : img;
                        if (!isHttpsUrl(img) || seen.has(img)) continue;
                        seen.add(img);
                        results.push({
                            title: p?.title ? String(p.title).replace(/^File:/i, '').slice(0, 140) : query,
                            image: img,
                            thumbnail: thumb,
                        });
                    }
                }
            } catch (err: any) {
                console.warn('[ImageSearch] Wikimedia fallback error:', err?.message || err);
            }
        }

        return results;
    }
}
