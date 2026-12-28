import { prisma } from '@/configs';

class ImageBankError extends Error {
    statusCode: number;
    constructor(message: string, statusCode = 400) {
        super(message);
        this.statusCode = statusCode;
    }
}

export interface ImageBankItem {
    imageUrl: string;
    displayName: string;
    barcode?: string | null;
    source: 'SHARED' | 'OPEN_FOOD_FACTS';
    confidence: 'EXACT' | 'NAME';
}

export interface AutocompleteMatch {
    productId: number;
    productName: string;
    sku: string | null;
    suggestedImageUrl: string;
    matchedName: string;
    source: 'SHARED' | 'OPEN_FOOD_FACTS';
    confidence: 'EXACT' | 'NAME';
}

function normalizeName(raw: string): string {
    return String(raw || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

const ALLOWED_IMAGE_HOSTS = [
    'res.cloudinary.com',
    'images.openfoodfacts.org',
    'static.openfoodfacts.org',
    'openfoodfacts.org',
];

function isSafeHttpsImageUrl(url: unknown): url is string {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed.startsWith('https://') || trimmed.length > 1000) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        return ALLOWED_IMAGE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
    } catch {
        return false;
    }
}

function isNumericBarcode(val: string): boolean {
    const clean = val.trim();
    return /^\d{8,14}$/.test(clean);
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4000): Promise<any | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            signal: controller.signal,
            headers: {
                'User-Agent': 'GuardianPOS/1.0 (https://guardian.com.ve)',
                Accept: 'application/json',
            },
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function lookupOpenFoodFactsByBarcode(barcode: string): Promise<ImageBankItem | null> {
    if (!isNumericBarcode(barcode)) return null;
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode.trim())}.json?fields=code,product_name,image_front_small_url,image_front_url`;
    const data = await fetchJsonWithTimeout(url, 3800);
    const prod = data?.product;
    const imgUrl = prod?.image_front_small_url || prod?.image_front_url;
    if (!isSafeHttpsImageUrl(imgUrl)) return null;
    return {
        imageUrl: imgUrl,
        displayName: String(prod?.product_name || barcode).trim(),
        barcode: barcode.trim(),
        source: 'OPEN_FOOD_FACTS',
        confidence: 'EXACT',
    };
}

async function searchOpenFoodFactsByName(query: string, limit = 8): Promise<ImageBankItem[]> {
    const clean = query.trim();
    if (clean.length < 3) return [];
    const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(clean)}&search_simple=1&action=process&json=1&page_size=${limit}&fields=code,product_name,image_front_small_url,image_front_url`;
    const data = await fetchJsonWithTimeout(url, 4200);
    const products = Array.isArray(data?.products) ? data.products : [];
    const results: ImageBankItem[] = [];
    for (const p of products) {
        const imgUrl = p?.image_front_small_url || p?.image_front_url;
        if (!isSafeHttpsImageUrl(imgUrl)) continue;
        results.push({
            imageUrl: imgUrl,
            displayName: String(p?.product_name || clean).trim(),
            barcode: p?.code ? String(p.code) : null,
            source: 'OPEN_FOOD_FACTS',
            confidence: 'NAME',
        });
    }
    return results;
}

export class ImageBankService {
    /**
     * Busca imágenes en el Banco Compartido interno (todos los negocios con URL https://)
     * y complementa con OpenFoodFacts (gratis, sin cuenta) cuando aplica.
     */
    static async search(query: string, barcode?: string): Promise<ImageBankItem[]> {
        const cleanQuery = String(query || '').trim();
        const cleanBarcode = String(barcode || '').trim();
        const results: ImageBankItem[] = [];
        const seenUrls = new Set<string>();

        const pushUnique = (item: ImageBankItem) => {
            if (!isSafeHttpsImageUrl(item.imageUrl)) return;
            if (seenUrls.has(item.imageUrl)) return;
            seenUrls.add(item.imageUrl);
            results.push(item);
        };

        // 1) Coincidencia exacta por código de barras / SKU en el banco interno
        const barcodeToCheck = cleanBarcode || (isNumericBarcode(cleanQuery) ? cleanQuery : '');
        if (barcodeToCheck) {
            const exactShared = await prisma.product.findMany({
                where: {
                    isActive: true,
                    imageUrl: { startsWith: 'https://' },
                    OR: [
                        { sku: barcodeToCheck },
                        { secondaryCode: barcodeToCheck },
                    ],
                },
                select: {
                    name: true,
                    sku: true,
                    secondaryCode: true,
                    imageUrl: true,
                },
                take: 6,
            });
            for (const p of exactShared) {
                if (p.imageUrl) {
                    pushUnique({
                        imageUrl: p.imageUrl,
                        displayName: p.name,
                        barcode: p.sku || p.secondaryCode,
                        source: 'SHARED',
                        confidence: 'EXACT',
                    });
                }
            }
        }

        // 2) Búsqueda por nombre en el banco interno
        if (cleanQuery.length >= 2 && !isNumericBarcode(cleanQuery)) {
            const sharedByName = await prisma.product.findMany({
                where: {
                    isActive: true,
                    imageUrl: { startsWith: 'https://' },
                    name: { contains: cleanQuery, mode: 'insensitive' },
                },
                select: {
                    name: true,
                    sku: true,
                    secondaryCode: true,
                    imageUrl: true,
                },
                take: 24,
            });
            for (const p of sharedByName) {
                if (p.imageUrl) {
                    pushUnique({
                        imageUrl: p.imageUrl,
                        displayName: p.name,
                        barcode: p.sku || p.secondaryCode,
                        source: 'SHARED',
                        confidence: 'NAME',
                    });
                }
            }
        }

        // 3) OpenFoodFacts por código de barras exacto si no hubo coincidencia exacta interna
        if (barcodeToCheck && !results.some((r) => r.confidence === 'EXACT')) {
            const offExact = await lookupOpenFoodFactsByBarcode(barcodeToCheck);
            if (offExact) pushUnique(offExact);
        }

        // 4) OpenFoodFacts por nombre si el banco interno devolvió menos de 6 resultados
        if (cleanQuery.length >= 3 && !isNumericBarcode(cleanQuery) && results.length < 6) {
            const offList = await searchOpenFoodFactsByName(cleanQuery, 8);
            for (const item of offList) pushUnique(item);
        }

        return results.slice(0, 24);
    }

    /**
     * Escanea hasta 80 productos SIN imagen de esta tienda y devuelve coincidencias
     * para que el comerciante las apruebe en vista previa antes de aplicarlas.
     */
    static async previewAutocomplete(businessId: number): Promise<{
        totalWithoutImage: number;
        matches: AutocompleteMatch[];
    }> {
        const missingProducts = await prisma.product.findMany({
            where: {
                businessId,
                isActive: true,
                OR: [{ imageUrl: null }, { imageUrl: '' }],
            },
            select: {
                id: true,
                name: true,
                sku: true,
                secondaryCode: true,
            },
            take: 80,
            orderBy: { id: 'asc' },
        });

        const totalWithoutImage = await prisma.product.count({
            where: {
                businessId,
                isActive: true,
                OR: [{ imageUrl: null }, { imageUrl: '' }],
            },
        });

        if (missingProducts.length === 0) {
            return { totalWithoutImage: 0, matches: [] };
        }

        const codes = Array.from(
            new Set(
                missingProducts
                    .flatMap((p) => [p.sku, p.secondaryCode])
                    .map((c) => String(c || '').trim())
                    .filter((c) => c.length >= 4)
            )
        );

        // Buscar coincidencias exactas por código en otros negocios (1 sola query rápida)
        const byCodeMap = new Map<string, { imageUrl: string; name: string }>();
        if (codes.length > 0) {
            const sharedByCode = await prisma.product.findMany({
                where: {
                    businessId: { not: businessId },
                    isActive: true,
                    imageUrl: { startsWith: 'https://' },
                    OR: [{ sku: { in: codes } }, { secondaryCode: { in: codes } }],
                },
                select: {
                    name: true,
                    sku: true,
                    secondaryCode: true,
                    imageUrl: true,
                },
                take: 250,
            });
            for (const sp of sharedByCode) {
                if (!isSafeHttpsImageUrl(sp.imageUrl)) continue;
                if (sp.sku && !byCodeMap.has(sp.sku.trim())) {
                    byCodeMap.set(sp.sku.trim(), { imageUrl: sp.imageUrl, name: sp.name });
                }
                if (sp.secondaryCode && !byCodeMap.has(sp.secondaryCode.trim())) {
                    byCodeMap.set(sp.secondaryCode.trim(), { imageUrl: sp.imageUrl, name: sp.name });
                }
            }
        }

        // Buscar coincidencias exactas por nombre normalizado en otros negocios (orden determinístico)
        const sharedWithImages = await prisma.product.findMany({
            where: {
                businessId: { not: businessId },
                isActive: true,
                imageUrl: { startsWith: 'https://' },
            },
            select: {
                name: true,
                imageUrl: true,
            },
            orderBy: { updatedAt: 'desc' },
            take: 400,
        });
        const byNormNameMap = new Map<string, { imageUrl: string; name: string }>();
        for (const sp of sharedWithImages) {
            if (!isSafeHttpsImageUrl(sp.imageUrl)) continue;
            const norm = normalizeName(sp.name);
            if (norm.length >= 3 && !byNormNameMap.has(norm)) {
                byNormNameMap.set(norm, { imageUrl: sp.imageUrl, name: sp.name });
            }
        }

        const matches: AutocompleteMatch[] = [];
        const offQueue: typeof missingProducts = [];

        for (const p of missingProducts) {
            const skuKey = String(p.sku || '').trim();
            const secKey = String(p.secondaryCode || '').trim();
            const codeMatch = (skuKey && byCodeMap.get(skuKey)) || (secKey && byCodeMap.get(secKey));
            if (codeMatch) {
                matches.push({
                    productId: p.id,
                    productName: p.name,
                    sku: p.sku || p.secondaryCode,
                    suggestedImageUrl: codeMatch.imageUrl,
                    matchedName: codeMatch.name,
                    source: 'SHARED',
                    confidence: 'EXACT',
                });
                continue;
            }

            const norm = normalizeName(p.name);
            const nameMatch = norm.length >= 3 ? byNormNameMap.get(norm) : undefined;
            if (nameMatch) {
                matches.push({
                    productId: p.id,
                    productName: p.name,
                    sku: p.sku || p.secondaryCode,
                    suggestedImageUrl: nameMatch.imageUrl,
                    matchedName: nameMatch.name,
                    source: 'SHARED',
                    confidence: 'NAME',
                });
                continue;
            }

            if (isNumericBarcode(skuKey) || isNumericBarcode(secKey)) {
                offQueue.push(p);
            }
        }

        // Consultar OpenFoodFacts en paralelo para hasta 6 productos con código de barras real (timeout 2.8s para rapidez)
        const offSlice = offQueue.slice(0, 6);
        const offResults = await Promise.all(
            offSlice.map(async (p) => {
                const bc = isNumericBarcode(String(p.sku || ''))
                    ? String(p.sku)
                    : String(p.secondaryCode || '');
                const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(bc.trim())}.json?fields=code,product_name,image_front_small_url,image_front_url`;
                const data = await fetchJsonWithTimeout(url, 2800);
                const prod = data?.product;
                const imgUrl = prod?.image_front_small_url || prod?.image_front_url;
                if (!isSafeHttpsImageUrl(imgUrl)) return null;
                return {
                    productId: p.id,
                    productName: p.name,
                    sku: bc,
                    suggestedImageUrl: imgUrl,
                    matchedName: String(prod?.product_name || bc).trim(),
                    source: 'OPEN_FOOD_FACTS' as const,
                    confidence: 'EXACT' as const,
                };
            })
        );
        for (const r of offResults) {
            if (r) matches.push(r);
        }

        return { totalWithoutImage, matches };
    }

    /**
     * Aplica las imágenes aprobadas por el comerciante.
     * NUNCA toca imagePublicId (para no borrar la foto original de otra tienda si luego se elimina este producto).
     * Por defecto solo actualiza productos sin imagen.
     */
    static async applyImages(
        businessId: number,
        items: Array<{ productId: number; imageUrl: string }>,
        overwrite = false
    ): Promise<{ updatedCount: number }> {
        if (!Array.isArray(items) || items.length === 0) {
            throw new ImageBankError('No hay imágenes para aplicar.', 400);
        }

        const safeItems = items
            .slice(0, 100)
            .filter((it) => Number.isFinite(Number(it?.productId)) && isSafeHttpsImageUrl(it?.imageUrl))
            .map((it) => ({
                productId: Number(it.productId),
                imageUrl: it.imageUrl.trim(),
            }));

        if (safeItems.length === 0) {
            throw new ImageBankError('Las imágenes enviadas no tienen una URL https válida.', 400);
        }

        // Ejecutar updates en lotes mediante $transaction (evita N+1 secuencial y siempre respeta tenant isolation)
        const results = await prisma.$transaction(
            safeItems.map((item) => {
                const whereClause: any = {
                    id: item.productId,
                    businessId,
                };
                if (!overwrite) {
                    whereClause.OR = [{ imageUrl: null }, { imageUrl: '' }];
                }
                return prisma.product.updateMany({
                    where: whereClause,
                    data: {
                        imageUrl: item.imageUrl,
                        ...(overwrite ? {} : { imagePublicId: null }),
                    },
                });
            })
        );
        const updatedCount = results.reduce((acc, r) => acc + r.count, 0);

        return { updatedCount };
    }
}
