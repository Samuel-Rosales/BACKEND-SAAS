import crypto from 'crypto';
import { prisma } from '@/configs';
import { Conditions, OrderStatus, SaleType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';
import { resolveBusinessExchangeRate } from '@/utils/resolve-exchange-rate';
import { SaleService } from '@/modules/sales/sale/sale.service';

export const ONLINE_ORDER_PREFIX = '__ONLINE_ORDER__:';
const saleService = new SaleService();
const invoicingLocks = new Set<number>();

function resolveFrontendBase(origin?: string | null): string {
    const clean = String(origin || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(clean)) return clean;
    const envUrl = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(envUrl)) return envUrl;
    return 'https://guardian.com.ve';
}

function generateTrackingToken(): string {
    return crypto.randomBytes(12).toString('hex');
}

function generateDeliveryCode(): string {
    return String(crypto.randomInt(1000, 10000));
}

function sortPaymentMethodsPagoMovilFirst<T extends { name: string }>(methods: T[]): T[] {
    const isPagoMovil = (name: string) => /pago\s*m[oó]vil/i.test(name || '');
    return [...methods].sort((a, b) => {
        const am = isPagoMovil(a.name) ? 0 : 1;
        const bm = isPagoMovil(b.name) ? 0 : 1;
        if (am !== bm) return am - bm;
        return (a.name || '').localeCompare(b.name || '', 'es');
    });
}

export interface OnlineStoreConfig {
    enabled: boolean;
    slug?: string;
    welcomeMessage?: string;
    whatsappPhone?: string;
    allowPickup: boolean;
    allowDelivery: boolean;
    deliveryNote?: string;
    primaryColor?: string;
    colorMode?: 'AUTO' | 'CUSTOM';
    bannerUrl?: string;
    instagramUrl?: string;
    scheduleText?: string;
}

export interface OnlineOrderMeta {
    source: 'ONLINE_STORE';
    trackingToken?: string;
    deliveryToken?: string;
    deliveryCode?: string;
    deliveredByCode?: boolean;
    deliveredAt?: string | null;
    invoiced?: boolean;
    saleId?: number | null;
    invoiceNumber?: string | number | null;
    invoicedAt?: string | null;
    customerName: string;
    customerCi: string;
    customerPhone: string;
    deliveryType: 'PICKUP' | 'DELIVERY';
    address?: string;
    referencePoint?: string;
    gpsLat?: number | null;
    gpsLng?: number | null;
    googleMapsUrl?: string | null;
    paymentMethodId: number;
    paymentMethodName: string;
    paymentReference?: string;
    proofImage: string;
    exchangeRate: number;
    totalVes: number;
    createdAt: string;
    approvedAt?: string | null;
    readyAt?: string | null;
}

const DEFAULT_STORE_CONFIG: OnlineStoreConfig = {
    enabled: true,
    welcomeMessage: 'Bienvenido a nuestra tienda online. Haz tu pedido fácil y rápido.',
    whatsappPhone: '',
    allowPickup: true,
    allowDelivery: true,
    deliveryNote: 'Coordinamos el delivery al aprobar tu pedido.',
    primaryColor: '#2563eb',
    colorMode: 'AUTO',
    bannerUrl: '',
    instagramUrl: '',
    scheduleText: '',
};

export function slugifyStoreName(name: string): string {
    return (
        (name || 'tienda')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 50) || 'tienda'
    );
}

export function makeStoreSlug(name: string, _id?: number, customSlug?: string | null): string {
    if (customSlug && slugifyStoreName(customSlug)) {
        return slugifyStoreName(customSlug);
    }
    return slugifyStoreName(name);
}

export function parseBusinessIdFromSlug(slug: string): number | null {
    const s = String(slug || '').trim();
    const match = s.match(/-(\d+)$/);
    if (match) {
        const id = Number(match[1]);
        return id > 0 ? id : null;
    }
    if (/^\d+$/.test(s)) {
        const id = Number(s);
        return id > 0 ? id : null;
    }
    return null;
}

export async function findConflictingBusinessBySlug(
    nameOrSlug: string,
    excludeBusinessId?: number,
    db: any = prisma
) {
    const normalized = slugifyStoreName(nameOrSlug);
    const businesses = await db.business.findMany({
        select: { id: true, name: true, ticketConfig: true },
    });
    return (
        businesses.find((b: any) => {
            if (excludeBusinessId && b.id === excludeBusinessId) return false;
            const customSlug = b.ticketConfig?.onlineStore?.slug;
            const matchesName = slugifyStoreName(b.name) === normalized;
            const matchesCustom = customSlug && slugifyStoreName(customSlug) === normalized;
            return matchesName || matchesCustom;
        }) || null
    );
}

async function resolveBusinessBySlug(slug: string) {
    const normalized = slugifyStoreName(slug);
    const businesses = await prisma.business.findMany({
        include: { subscription: true },
        orderBy: { id: 'asc' },
    });

    // 1. Coincidencia por slug personalizado guardado en ticketConfig.onlineStore.slug
    const byCustom = businesses.find((b: any) => {
        const custom = b.ticketConfig?.onlineStore?.slug;
        return custom && slugifyStoreName(custom) === normalized;
    });
    if (byCustom) return byCustom;

    // 2. Coincidencia exacta por nombre limpio del negocio (ej: /tienda/prueba)
    const byName = businesses.find((b) => slugifyStoreName(b.name) === normalized);
    if (byName) return byName;

    // 3. Fallback legacy por formato nombre-id (ej: /tienda/prueba-46)
    const legacyId = parseBusinessIdFromSlug(slug);
    if (legacyId) {
        return businesses.find((b) => b.id === legacyId) || null;
    }
    return null;
}

function normalizeWhatsappNumber(raw?: string | null): string {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('0') && digits.length === 11) return `58${digits.slice(1)}`;
    if (digits.length === 10 && digits.startsWith('4')) return `58${digits}`;
    return digits;
}

export function buildWhatsappUrl(phone: string, message: string): string | null {
    const clean = normalizeWhatsappNumber(phone);
    if (!clean) return null;
    return `https://wa.me/${clean}?text=${encodeURIComponent(message)}`;
}

function extractStoreConfig(ticketConfig: any, fallbackPhone?: string | null): OnlineStoreConfig {
    const saved = ticketConfig && typeof ticketConfig === 'object' ? ticketConfig.onlineStore : null;
    return {
        ...DEFAULT_STORE_CONFIG,
        whatsappPhone: fallbackPhone || '',
        ...(saved && typeof saved === 'object' ? saved : {}),
    };
}

function isEnterpriseActive(business: any): boolean {
    if (!business) return false;
    if (business.billingExempt || business.isWarehouseHub) return true;
    const sub = business.subscription;
    if (!sub) return false;
    const plan = String(sub.planType || '').toUpperCase();
    const isAllowedPlan = plan === 'PREMIUM' || plan === 'ENTERPRISE';
    const isAct = String(sub.status || '').toUpperCase() === 'ACTIVE';
    const notExpired = !sub.endDate || new Date(sub.endDate).getTime() >= Date.now() - 86400_000;
    return isAllowedPlan && isAct && notExpired;
}

export function parseOnlineOrderNotes(notes?: string | null): OnlineOrderMeta | null {
    if (!notes || !notes.startsWith(ONLINE_ORDER_PREFIX)) return null;
    try {
        return JSON.parse(notes.slice(ONLINE_ORDER_PREFIX.length)) as OnlineOrderMeta;
    } catch {
        return null;
    }
}

export class StoreService {
    async getPublicStorefront(slug: string) {
        const business = await resolveBusinessBySlug(slug);
        if (!business) {
            return { status: 404, message: 'Tienda no encontrada.', data: null };
        }
        const businessId = business.id;

        if (!isEnterpriseActive(business)) {
            return {
                status: 403,
                message: 'La tienda online es exclusiva para negocios con Plan Premium activo.',
                data: { businessName: business.name, planRequired: 'PREMIUM' },
            };
        }

        const storeConfig = extractStoreConfig(business.ticketConfig, business.closingNotificationPhone);
        if (!storeConfig.enabled) {
            return {
                status: 403,
                message: 'Esta tienda online se encuentra pausada temporalmente.',
                data: { businessName: business.name, paused: true },
            };
        }

        const [rateRecord, categories, paymentMethods, products] = await Promise.all([
            resolveBusinessExchangeRate(businessId, prisma),
            prisma.category.findMany({
                where: { businessId },
                orderBy: { name: 'asc' },
                select: { id: true, name: true },
            }),
            prisma.paymentMethod.findMany({
                where: { businessId, isActive: true },
                orderBy: { name: 'asc' },
                select: { id: true, name: true, type: true, currency: true },
            }),
            prisma.product.findMany({
                where: { businessId, isActive: true },
                include: {
                    category: { select: { id: true, name: true } },
                    unit: { select: { id: true, name: true, symbol: true } },
                    tax: { select: { id: true, name: true, rate: true } },
                    stockLots: {
                        where: { quantity: { gt: 0 } },
                        select: { quantity: true },
                    },
                },
                orderBy: { name: 'asc' },
                take: 1000,
            }),
        ]);

        const rate = Number(rateRecord?.rate || 0);
        const mappedProducts = products.map((p: any) => {
            const stock = (p.stockLots || []).reduce(
                (sum: number, l: any) => sum + Number(l.quantity || 0),
                0
            );
            const taxRate = Number(p.tax?.rate || 0);
            const basePrice = Number(p.salePrice || 0);
            return {
                id: p.id,
                name: p.name,
                sku: p.sku,
                description: p.description,
                imageUrl: p.imageUrl,
                type: p.type,
                salePrice: basePrice,
                taxRate,
                priceWithTax: Number((basePrice * (1 + taxRate / 100)).toFixed(2)),
                currentStock: stock,
                categoryId: p.categoryId,
                categoryName: p.category?.name || 'General',
                unitSymbol: p.unit?.symbol || 'Und',
            };
        });

        return {
            status: 200,
            message: 'Tienda cargada exitosamente',
            data: {
                business: {
                    id: business.id,
                    name: business.name,
                    address: business.address,
                    logoUrl: business.logoUrl,
                    document: business.document,
                    slug: makeStoreSlug(business.name, business.id, storeConfig.slug),
                },
                exchangeRate: rate,
                storeConfig,
                categories,
                paymentMethods: sortPaymentMethodsPagoMovilFirst(paymentMethods),
                products: mappedProducts,
            },
        };
    }

    async createPublicOrder(slug: string, body: any, origin?: string | null) {
        const business = await resolveBusinessBySlug(slug);
        if (!business) {
            return { status: 404, message: 'Tienda no encontrada.', data: null };
        }
        const businessId = business.id;
        if (!isEnterpriseActive(business)) {
            return { status: 403, message: 'Tienda disponible solo para plan ENTERPRISE activo.', data: null };
        }

        const storeConfig = extractStoreConfig(business.ticketConfig, business.closingNotificationPhone);
        if (!storeConfig.enabled) {
            return { status: 403, message: 'Esta tienda se encuentra pausada temporalmente.', data: null };
        }

        const customerName = String(body.customerName || '').trim();
        const customerCi = String(body.customerCi || '').trim();
        const customerPhone = String(body.customerPhone || '').trim();
        const deliveryType: 'PICKUP' | 'DELIVERY' = body.deliveryType === 'DELIVERY' ? 'DELIVERY' : 'PICKUP';
        const address = String(body.address || '').trim();
        const referencePoint = String(body.referencePoint || '').trim();
        const gpsLat = body.gpsLat != null && body.gpsLat !== '' ? Number(body.gpsLat) : null;
        const gpsLng = body.gpsLng != null && body.gpsLng !== '' ? Number(body.gpsLng) : null;
        const paymentMethodId = Number(body.paymentMethodId);
        const paymentReference = String(body.paymentReference || '').trim();
        const proofImage = String(body.proofImage || '').trim();
        const items = Array.isArray(body.items) ? body.items : [];

        if (!customerName || !customerCi || !customerPhone) {
            return { status: 400, message: 'Debes indicar nombre, cédula y teléfono (WhatsApp).', data: null };
        }
        if (items.length === 0) {
            return { status: 400, message: 'El carrito está vacío.', data: null };
        }
        if (deliveryType === 'DELIVERY' && (!address || !referencePoint)) {
            return {
                status: 400,
                message: 'Para delivery debes indicar dirección exacta y punto de referencia.',
                data: null,
            };
        }
        if (!paymentMethodId || paymentMethodId <= 0) {
            return { status: 400, message: 'Selecciona un método de pago.', data: null };
        }
        if (!proofImage || !proofImage.startsWith('data:image/')) {
            return {
                status: 400,
                message: 'Debes subir la captura del comprobante de pago.',
                data: null,
            };
        }
        if (proofImage.length > 2_500_000) {
            return {
                status: 400,
                message: 'La imagen del comprobante es demasiado grande. Intenta con otra captura.',
                data: null,
            };
        }

        const [rateRecord, paymentMethod] = await Promise.all([
            resolveBusinessExchangeRate(businessId, prisma),
            prisma.paymentMethod.findFirst({ where: { id: paymentMethodId, businessId, isActive: true } }),
        ]);

        if (!paymentMethod) {
            return { status: 400, message: 'Método de pago inválido.', data: null };
        }

        const productIds: number[] = Array.from(
            new Set(
                items
                    .map((it: any) => Number(it.productId))
                    .filter((id: number) => Number.isFinite(id) && id > 0)
            )
        );
        const dbProducts = await prisma.product.findMany({
            where: { businessId, id: { in: productIds }, isActive: true },
            include: { tax: { select: { rate: true } } },
        });
        const productMap = new Map<number, any>(dbProducts.map((p) => [p.id, p]));

        let subTotalNum = 0;
        let taxAmountNum = 0;
        const orderItemsData: Array<{
            productId: number;
            quantity: number;
            salePrice: number;
            subTotal: number;
            notes: string;
        }> = [];

        for (const reqItem of items) {
            const pid = Number(reqItem.productId);
            const qty = Number(reqItem.quantity);
            const prod = productMap.get(pid);
            if (!prod || !qty || qty <= 0) continue;

            const unitPrice = Number(prod.salePrice || 0);
            const lineSub = unitPrice * qty;
            const lineTax = (lineSub * Number(prod.tax?.rate || 0)) / 100;
            subTotalNum += lineSub;
            taxAmountNum += lineTax;

            orderItemsData.push({
                productId: prod.id,
                quantity: qty,
                salePrice: Number(unitPrice.toFixed(2)),
                subTotal: Number(lineSub.toFixed(2)),
                notes: prod.name,
            });
        }

        if (orderItemsData.length === 0) {
            return { status: 400, message: 'Ninguno de los productos seleccionados está disponible.', data: null };
        }

        const subTotalRounded = Number(subTotalNum.toFixed(2));
        const taxAmountRounded = Number(taxAmountNum.toFixed(2));
        const totalNum = Number((subTotalRounded + taxAmountRounded).toFixed(2));
        const rate = Number(rateRecord?.rate || 0);
        const totalVes = rate > 0 ? Number((totalNum * rate).toFixed(2)) : 0;
        const googleMapsUrl =
            gpsLat != null && gpsLng != null && !isNaN(gpsLat) && !isNaN(gpsLng)
                ? `https://maps.google.com/?q=${gpsLat},${gpsLng}`
                : null;

        // Find or create Client in this business
        let client = await prisma.client.findFirst({
            where: { businessId, ci: customerCi },
        });
        if (!client) {
            client = await prisma.client.create({
                data: {
                    businessId,
                    name: customerName,
                    ci: customerCi,
                    phone: customerPhone,
                    address: deliveryType === 'DELIVERY' ? address : 'Retiro en tienda',
                },
            });
        }

        const lastOrder = await prisma.order.findFirst({
            where: { businessId },
            orderBy: { orderNumber: 'desc' },
            select: { orderNumber: true },
        });
        const nextOrderNumber = (lastOrder?.orderNumber || 0) + 1;

        const trackingToken = generateTrackingToken();
        const deliveryToken = generateTrackingToken();
        const deliveryCode = generateDeliveryCode();
        const trackingPath = `/tienda/seguimiento/${trackingToken}`;
        const trackingUrl = `${resolveFrontendBase(origin || body.origin)}${trackingPath}`;

        const meta: OnlineOrderMeta = {
            source: 'ONLINE_STORE',
            trackingToken,
            deliveryToken,
            deliveryCode,
            deliveredByCode: false,
            deliveredAt: null,
            invoiced: false,
            saleId: null,
            invoiceNumber: null,
            invoicedAt: null,
            customerName,
            customerCi,
            customerPhone,
            deliveryType,
            address: deliveryType === 'DELIVERY' ? address : undefined,
            referencePoint: deliveryType === 'DELIVERY' ? referencePoint : undefined,
            gpsLat,
            gpsLng,
            googleMapsUrl,
            paymentMethodId: paymentMethod.id,
            paymentMethodName: paymentMethod.name,
            paymentReference: paymentReference || undefined,
            proofImage,
            exchangeRate: rate,
            totalVes,
            createdAt: new Date().toISOString(),
            approvedAt: null,
            readyAt: null,
        };

        const order = await prisma.order.create({
            data: {
                businessId,
                tableId: null,
                clientId: client.id,
                orderNumber: nextOrderNumber,
                status: OrderStatus.PENDING,
                isPaid: false,
                notes: `${ONLINE_ORDER_PREFIX}${JSON.stringify(meta)}`,
                subTotal: subTotalRounded,
                taxAmount: taxAmountRounded,
                totalAmount: totalNum,
                items: {
                    create: orderItemsData,
                },
            },
            include: { items: true },
        });

        const deliverySummary =
            deliveryType === 'DELIVERY'
                ? `Delivery\nDir: ${address}\nRef: ${referencePoint}${googleMapsUrl ? `\nGPS: ${googleMapsUrl}` : ''}`
                : 'Retiro en tienda';

        const storeMsg =
            `Nuevo Pedido Online #${order.orderNumber} - ${business.name}\n` +
            `Cliente: ${customerName} (${customerCi})\n` +
            `Tel: ${customerPhone}\n` +
            `Entrega: ${deliverySummary}\n` +
            `Pago: ${paymentMethod.name}${paymentReference ? ` (Ref: ${paymentReference})` : ''}\n` +
            `Total: $${totalNum.toFixed(2)}${totalVes > 0 ? ` (${totalVes.toFixed(2)} Bs)` : ''}\n` +
            `Seguimiento: ${trackingUrl}\n` +
            `Comprobante adjunto en Guardián.`;

        const storeWhatsappUrl = buildWhatsappUrl(
            storeConfig.whatsappPhone || business.closingNotificationPhone || '',
            storeMsg
        );

        return {
            status: 201,
            message: `Pedido #${order.orderNumber} enviado exitosamente.`,
            data: {
                id: order.id,
                orderNumber: order.orderNumber,
                totalAmount: totalNum,
                totalVes,
                deliveryType,
                trackingToken,
                trackingPath,
                storeWhatsappUrl,
            },
        };
    }

    async getPublicOrderTracking(token: string) {
        const cleanToken = String(token || '').trim();
        if (!/^[a-f0-9]{16,48}$/i.test(cleanToken)) {
            return { status: 400, message: 'Enlace de seguimiento inválido.', data: null };
        }

        const order = await prisma.order.findFirst({
            where: {
                tableId: null,
                notes: {
                    contains: `"trackingToken":"${cleanToken}"`,
                },
            },
            include: {
                business: {
                    select: {
                        id: true,
                        name: true,
                        logoUrl: true,
                        address: true,
                        closingNotificationPhone: true,
                        ticketConfig: true,
                    },
                },
                items: {
                    include: {
                        product: { select: { id: true, name: true, imageUrl: true } },
                    },
                },
            },
        });

        if (!order) {
            return { status: 404, message: 'No encontramos un pedido con ese enlace de seguimiento.', data: null };
        }

        const meta = parseOnlineOrderNotes(order.notes);
        if (!meta || meta.trackingToken !== cleanToken) {
            return { status: 404, message: 'No encontramos un pedido con ese enlace de seguimiento.', data: null };
        }

        const storeConfig = extractStoreConfig(order.business.ticketConfig, order.business.closingNotificationPhone);
        const storeSlug = makeStoreSlug(order.business.name, order.business.id, storeConfig.slug);
        const waMsg = `Hola ${order.business.name}, quiero consultar sobre mi Pedido Online #${order.orderNumber}.`;

        return {
            status: 200,
            message: 'Seguimiento obtenido',
            data: {
                orderNumber: order.orderNumber,
                status: order.status,
                isPaid: order.isPaid,
                subTotal: Number(order.subTotal),
                taxAmount: Number(order.taxAmount),
                totalAmount: Number(order.totalAmount),
                exchangeRate: Number(meta.exchangeRate || 0),
                totalVes: Number(meta.totalVes || 0),
                createdAt: order.createdAt,
                approvedAt: meta.approvedAt || null,
                readyAt: meta.readyAt || null,
                completedAt: order.completedAt,
                deliveryCode: meta.deliveryCode || null,
                deliveredByCode: Boolean(meta.deliveredByCode),
                invoiced: Boolean(meta.invoiced),
                invoiceNumber: meta.invoiceNumber || null,
                customerName: meta.customerName,
                deliveryType: meta.deliveryType,
                address: meta.deliveryType === 'DELIVERY' ? meta.address || null : null,
                referencePoint: meta.deliveryType === 'DELIVERY' ? meta.referencePoint || null : null,
                googleMapsUrl: meta.deliveryType === 'DELIVERY' ? meta.googleMapsUrl || null : null,
                paymentMethodName: meta.paymentMethodName,
                paymentReference: meta.paymentReference || null,
                hasProof: Boolean(meta.proofImage),
                items: order.items.map((it) => ({
                    id: it.id,
                    name: it.product?.name || it.notes || `Producto #${it.productId}`,
                    imageUrl: it.product?.imageUrl || null,
                    quantity: Number(it.quantity),
                    salePrice: Number(it.salePrice),
                    subTotal: Number(it.subTotal),
                })),
                business: {
                    name: order.business.name,
                    logoUrl: order.business.logoUrl,
                    address: order.business.address,
                    slug: storeSlug,
                },
                storeWhatsappUrl: buildWhatsappUrl(
                    storeConfig.whatsappPhone || order.business.closingNotificationPhone || '',
                    waMsg
                ),
            },
        };
    }

    async getPublicDeliveryInfo(token: string) {
        const cleanToken = String(token || '').trim();
        if (!/^[a-f0-9]{16,48}$/i.test(cleanToken)) {
            return { status: 400, message: 'Enlace de delivery inválido.', data: null };
        }

        const order = await prisma.order.findFirst({
            where: {
                tableId: null,
                notes: { contains: `"deliveryToken":"${cleanToken}"` },
            },
            include: {
                business: { select: { id: true, name: true, logoUrl: true, address: true, closingNotificationPhone: true } },
                items: { include: { product: { select: { id: true, name: true } } } },
            },
        });

        if (!order) {
            return { status: 404, message: 'No se encontró el pedido asignado a este enlace.', data: null };
        }

        const meta = parseOnlineOrderNotes(order.notes);
        if (!meta || meta.deliveryToken !== cleanToken) {
            return { status: 404, message: 'No se encontró el pedido asignado a este enlace.', data: null };
        }

        // SEGURIDAD: NUNCA devolver deliveryCode ni proofImage al repartidor
        return {
            status: 200,
            message: 'Datos de delivery obtenidos',
            data: {
                orderNumber: order.orderNumber,
                status: order.status,
                deliveryType: meta.deliveryType,
                customerName: meta.customerName,
                customerPhone: meta.customerPhone,
                customerWhatsappUrl: buildWhatsappUrl(
                    meta.customerPhone,
                    `Hola ${meta.customerName}, soy tu delivery de ${order.business.name} con tu Pedido #${order.orderNumber}. Estoy en camino.`
                ),
                address: meta.address || null,
                referencePoint: meta.referencePoint || null,
                googleMapsUrl: meta.googleMapsUrl || null,
                deliveredAt: meta.deliveredAt || order.completedAt || null,
                items: order.items.map((it) => ({
                    id: it.id,
                    name: it.product?.name || it.notes || `Producto #${it.productId}`,
                    quantity: Number(it.quantity),
                })),
                business: {
                    name: order.business.name,
                    logoUrl: order.business.logoUrl,
                    address: order.business.address,
                },
            },
        };
    }

    async confirmPublicDelivery(token: string, rawCode: string) {
        const cleanToken = String(token || '').trim();
        const code = String(rawCode || '').replace(/\D/g, '').trim();

        if (!/^[a-f0-9]{16,48}$/i.test(cleanToken)) {
            return { status: 400, message: 'Enlace de delivery inválido.', data: null };
        }
        if (code.length !== 4) {
            return { status: 400, message: 'Ingresa el código de 4 dígitos que te dio el cliente.', data: null };
        }

        const order = await prisma.order.findFirst({
            where: {
                tableId: null,
                notes: { contains: `"deliveryToken":"${cleanToken}"` },
            },
        });
        if (!order) {
            return { status: 404, message: 'Pedido no encontrado.', data: null };
        }

        const meta = parseOnlineOrderNotes(order.notes);
        if (!meta || meta.deliveryToken !== cleanToken) {
            return { status: 404, message: 'Pedido no encontrado.', data: null };
        }
        if (order.status === OrderStatus.CANCELLED) {
            return { status: 409, message: 'Este pedido fue cancelado y no puede entregarse.', data: null };
        }
        if (order.status === OrderStatus.DELIVERED) {
            return { status: 409, message: 'Este pedido ya fue marcado como entregado.', data: null };
        }
        if (!meta.invoiced) {
            return {
                status: 409,
                message: 'Este pedido aún no ha sido facturado por la tienda. Debe facturarse antes de confirmar la entrega.',
                data: null,
            };
        }
        if (!meta.deliveryCode || meta.deliveryCode !== code) {
            return { status: 400, message: 'Código incorrecto. Pídele al cliente el código de 4 dígitos de su seguimiento.', data: null };
        }

        const nowIso = new Date().toISOString();
        meta.deliveredByCode = true;
        meta.deliveredAt = nowIso;

        await prisma.order.update({
            where: { id: order.id },
            data: {
                status: OrderStatus.DELIVERED,
                completedAt: new Date(nowIso),
                notes: `${ONLINE_ORDER_PREFIX}${JSON.stringify(meta)}`,
            },
        });

        return {
            status: 200,
            message: `Entrega del Pedido #${order.orderNumber} confirmada con éxito.`,
            data: {
                orderNumber: order.orderNumber,
                status: OrderStatus.DELIVERED,
                deliveredAt: nowIso,
            },
        };
    }

    async invoiceOnlineOrder(businessId: number, memberId: number, orderId: number, origin?: string | null) {
        if (invoicingLocks.has(orderId)) {
            return {
                status: 409,
                message: 'Este pedido ya se está facturando en este momento. Espera unos segundos.',
                data: null,
            };
        }
        invoicingLocks.add(orderId);
        try {
        const [business, order] = await Promise.all([
            prisma.business.findUnique({ where: { id: businessId } }),
            prisma.order.findFirst({
                where: {
                    id: orderId,
                    businessId,
                    tableId: null,
                    notes: { startsWith: ONLINE_ORDER_PREFIX },
                },
                include: {
                    items: {
                        include: {
                            product: {
                                select: {
                                    id: true,
                                    name: true,
                                    salePrice: true,
                                    tax: { select: { rate: true } },
                                },
                            },
                        },
                    },
                },
            }),
        ]);

        if (!business || !order) {
            return { status: 404, message: 'Pedido online no encontrado.', data: null };
        }
        if (order.status === OrderStatus.CANCELLED) {
            return { status: 400, message: 'No puedes facturar un pedido cancelado.', data: null };
        }

        const meta = parseOnlineOrderNotes(order.notes);
        if (!meta) {
            return { status: 400, message: 'Metadatos del pedido inválidos.', data: null };
        }
        if (meta.invoiced && meta.saleId) {
            return {
                status: 409,
                message: `Este pedido ya fue facturado (Factura #${meta.invoiceNumber || meta.saleId}).`,
                data: { saleId: meta.saleId, invoiceNumber: meta.invoiceNumber },
            };
        }
        if (!order.clientId) {
            return { status: 400, message: 'El pedido no tiene cliente asociado.', data: null };
        }

        const [rateRecord, paymentMethod, depots, openRegister] = await Promise.all([
            resolveBusinessExchangeRate(businessId, prisma),
            prisma.paymentMethod.findFirst({ where: { id: meta.paymentMethodId, businessId, isActive: true } }),
            prisma.depot.findMany({ where: { businessId, isActive: true }, orderBy: { id: 'asc' } }),
            prisma.cashRegister.findFirst({
                where: { businessId, memberId, status: 'OPEN' },
                orderBy: { id: 'desc' },
            }),
        ]);

        if (!openRegister) {
            return {
                status: 400,
                message: 'Debes abrir tu caja primero para poder facturar y sumar el pago a caja.',
                data: null,
            };
        }
        if (!rateRecord) {
            return { status: 400, message: 'No hay tasa de cambio configurada en el sistema.', data: null };
        }
        if (!paymentMethod) {
            return { status: 400, message: 'El método de pago del pedido ya no está activo.', data: null };
        }
        if (depots.length === 0) {
            return { status: 400, message: 'No hay depósitos activos para descontar inventario.', data: null };
        }

        // Resolver depósito POR CADA PRODUCTO (evita fallar si ítems están en depósitos distintos)
        const depotIds = depots.map((d) => d.id);
        const productIds = Array.from(new Set(order.items.map((it) => it.productId)));
        const stockLots = await prisma.stockLot.findMany({
            where: {
                productId: { in: productIds },
                depotId: { in: depotIds },
                quantity: { gt: 0 },
            },
            select: { productId: true, depotId: true, quantity: true },
        });

        const stockByProductDepot = new Map<string, number>();
        for (const lot of stockLots) {
            const key = `${lot.productId}:${lot.depotId}`;
            stockByProductDepot.set(key, (stockByProductDepot.get(key) || 0) + Number(lot.quantity || 0));
        }

        const resolveDepotForItem = (productId: number, neededQty: number): number => {
            // 1. Buscar un depósito con stock suficiente para la cantidad pedida
            for (const dId of depotIds) {
                if ((stockByProductDepot.get(`${productId}:${dId}`) || 0) >= neededQty) {
                    return dId;
                }
            }
            // 2. Fallback: depósito con mayor stock disponible para este producto
            let bestDepot = depotIds[0];
            let bestQty = -1;
            for (const dId of depotIds) {
                const q = stockByProductDepot.get(`${productId}:${dId}`) || 0;
                if (q > bestQty) {
                    bestQty = q;
                    bestDepot = dId;
                }
            }
            return bestDepot;
        };

        // Calcular subtotal, IVA y total EXACTAMENTE igual que SaleService.create (strict Decimal mode)
        const ticketConfig = (business as any)?.ticketConfig;
        const isTaxDisabledInBusiness =
            ticketConfig?.showTaxDetails === false ||
            ticketConfig?.ticketDesign?.showTaxDetails === false;
        const applyTaxes = !isTaxDisabledInBusiness;

        let calcSubTotal = new Decimal(0);
        let calcTaxAmount = new Decimal(0);

        const resolvedItems = order.items.map((it: any) => {
            const qty = Number(it.quantity);
            const itemDepotId = resolveDepotForItem(it.productId, qty);
            // SaleService usa el precio real del producto en catálogo (product.salePrice)
            const unitPrice = new Decimal(it.product?.salePrice ?? it.salePrice ?? 0);
            const lineGross = unitPrice.mul(qty);
            let lineTax = new Decimal(0);
            if (applyTaxes) {
                let taxRate = it.product?.tax?.rate ? new Decimal(it.product.tax.rate) : new Decimal(0);
                if (taxRate.gte(1)) taxRate = taxRate.div(100);
                if (taxRate.gt(0)) {
                    lineTax = lineGross.mul(taxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
            }
            calcSubTotal = calcSubTotal.add(lineGross);
            calcTaxAmount = calcTaxAmount.add(lineTax);

            return {
                productId: it.productId,
                quantity: qty,
                price: Number(unitPrice.toFixed(2)),
                depotId: itemDepotId,
            };
        });
        const calcTotal = calcSubTotal.add(calcTaxAmount);
        const defaultDepotId = resolvedItems[0]?.depotId || depots[0].id;

        const currentRate = Number(rateRecord.rate || 0);
        const totalUsd = Number(calcTotal.toFixed(2));
        let paymentAmount = totalUsd;
        if (paymentMethod.currency === 'VES') {
            paymentAmount = Number(calcTotal.mul(currentRate).toFixed(2));
        } else if (paymentMethod.currency === 'COP') {
            const copRate = Number((business as any).copExchangeRate || 4000);
            paymentAmount = Number(calcTotal.mul(copRate > 0 ? copRate : 4000).toFixed(2));
        }

        const saleResult = await saleService.create(businessId, memberId, {
            clientId: order.clientId,
            exchangeRateId: rateRecord.id,
            type: SaleType.RETAIL,
            depotId: defaultDepotId,
            condition: Conditions.CASH,
            subTotal: calcSubTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            taxAmount: calcTaxAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            totalAmount: calcTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            showTaxDetails: applyTaxes,
            items: resolvedItems,
            payments: [
                {
                    paymentMethodId: paymentMethod.id,
                    amount: paymentAmount,
                    reference: meta.paymentReference || `ONLINE-#${order.orderNumber}`,
                    exchangeRateId: rateRecord.id,
                    cashRegisterId: openRegister.id,
                },
            ],
            orderIds: [order.id],
        });

        if (!saleResult || (saleResult.status !== 200 && saleResult.status !== 201) || !saleResult.data) {
            return {
                status: saleResult?.status || 400,
                message: saleResult?.message || 'No se pudo generar la factura.',
                data: saleResult?.data || null,
            };
        }

        const createdSale: any = saleResult.data;
        meta.invoiced = true;
        meta.saleId = createdSale.id;
        meta.invoiceNumber = createdSale.invoiceNumber || createdSale.id;
        meta.invoicedAt = new Date().toISOString();
        if (!meta.approvedAt) meta.approvedAt = meta.invoicedAt;
        if (!meta.trackingToken) meta.trackingToken = generateTrackingToken();
        if (!meta.deliveryToken) meta.deliveryToken = generateTrackingToken();
        if (!meta.deliveryCode) meta.deliveryCode = generateDeliveryCode();

        await prisma.order.update({
            where: { id: order.id },
            data: {
                isPaid: true,
                status: order.status === OrderStatus.PENDING ? OrderStatus.PREPARING : order.status,
                notes: `${ONLINE_ORDER_PREFIX}${JSON.stringify(meta)}`,
            },
        });

        const baseOrigin = resolveFrontendBase(origin);
        const trackingPath = `/tienda/seguimiento/${meta.trackingToken}`;
        const trackingUrl = `${baseOrigin}${trackingPath}`;

        const itemsLines = order.items
            .map((it: any) => `• ${Number(it.quantity)}x ${it.product?.name || it.notes || 'Producto'} — $${Number(it.subTotal).toFixed(2)}`)
            .join('\n');

        const buyerMsg =
            `Hola ${meta.customerName || 'cliente'}, te escribimos de ${business.name}.\n\n` +
            `✅ Tu Pedido Online #${order.orderNumber} ha sido *APROBADO y FACTURADO*.\n` +
            `🧾 *Factura Digital #${meta.invoiceNumber}*\n` +
            `💳 Pago verificado: ${meta.paymentMethodName}${meta.paymentReference ? ` (Ref: ${meta.paymentReference})` : ''}\n\n` +
            `Detalle de tu compra:\n${itemsLines}\n\n` +
            `Total pagado: *$${totalUsd.toFixed(2)}*` +
            `${meta.totalVes ? ` (${Number(meta.totalVes).toFixed(2)} Bs)` : ''}\n` +
            (meta.deliveryType === 'DELIVERY' && meta.address
                ? `Entrega: Delivery — ${meta.address}\n`
                : `Entrega: Retiro en tienda\n`) +
            `\nMira tu factura digital y sigue tu pedido en vivo aquí:\n${trackingUrl}`;

        const rateChanged =
            Number(meta.exchangeRate || 0) > 0 &&
            Math.abs(Number(meta.exchangeRate) - currentRate) > 0.01;

        return {
            status: 201,
            message: `Pedido #${order.orderNumber} aprobado y facturado (Factura #${meta.invoiceNumber}). Sumado a caja e inventario descontado.${rateChanged ? ' Nota: la tasa actual difiere de la tasa del pedido.' : ''}`,
            data: {
                orderId: order.id,
                saleId: createdSale.id,
                invoiceNumber: meta.invoiceNumber,
                totalAmount: totalUsd,
                rateChanged,
                trackingPath,
                buyerWhatsappUrl: buildWhatsappUrl(meta.customerPhone || '', buyerMsg),
            },
        };
        } finally {
            invoicingLocks.delete(orderId);
        }
    }

    async getStoreConfig(businessId: number) {
        const business = await prisma.business.findUnique({
            where: { id: businessId },
            include: { subscription: true },
        });
        if (!business) return { status: 404, message: 'Negocio no encontrado.', data: null };

        const isEnterprise = isEnterpriseActive(business);
        const config = extractStoreConfig(business.ticketConfig, business.closingNotificationPhone);
        const slug = makeStoreSlug(business.name, business.id, config.slug);

        return {
            status: 200,
            message: 'Configuración de tienda obtenida',
            data: {
                isEnterprise,
                planType: business.subscription?.planType || 'TRIAL',
                slug,
                storeUrlPath: `/tienda/${slug}`,
                config,
            },
        };
    }

    async updateStoreConfig(businessId: number, body: Partial<OnlineStoreConfig>) {
        const business = await prisma.business.findUnique({
            where: { id: businessId },
            include: { subscription: true },
        });
        if (!business) return { status: 404, message: 'Negocio no encontrado.', data: null };
        if (!isEnterpriseActive(business)) {
            return {
                status: 403,
                message: 'La tienda online es exclusiva para planes ENTERPRISE activos.',
                data: null,
            };
        }

        const currentTicketConfig =
            business.ticketConfig && typeof business.ticketConfig === 'object'
                ? (business.ticketConfig as Record<string, any>)
                : {};
        const currentStore = extractStoreConfig(currentTicketConfig, business.closingNotificationPhone);
        const requestedSlug =
            body.slug !== undefined && String(body.slug).trim() !== ''
                ? slugifyStoreName(String(body.slug))
                : currentStore.slug;

        if (requestedSlug) {
            const conflict = await findConflictingBusinessBySlug(requestedSlug, businessId);
            if (conflict) {
                return {
                    status: 409,
                    message: 'Ya existe otra tienda con ese enlace o nombre. Elige uno distinto.',
                    data: null,
                };
            }
        }

        const nextBanner =
            body.bannerUrl !== undefined ? String(body.bannerUrl || '').trim() : currentStore.bannerUrl;
        if (nextBanner && nextBanner.length > 1_500_000) {
            return {
                status: 400,
                message: 'La imagen del banner es demasiado grande. Usa una imagen más liviana.',
                data: null,
            };
        }

        const nextStore: OnlineStoreConfig = {
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : currentStore.enabled,
            slug: requestedSlug || slugifyStoreName(business.name),
            welcomeMessage: body.welcomeMessage !== undefined ? String(body.welcomeMessage).trim() : currentStore.welcomeMessage,
            whatsappPhone: body.whatsappPhone !== undefined ? String(body.whatsappPhone).trim() : currentStore.whatsappPhone,
            allowPickup: body.allowPickup !== undefined ? Boolean(body.allowPickup) : currentStore.allowPickup,
            allowDelivery: body.allowDelivery !== undefined ? Boolean(body.allowDelivery) : currentStore.allowDelivery,
            deliveryNote: body.deliveryNote !== undefined ? String(body.deliveryNote).trim() : currentStore.deliveryNote,
            primaryColor: body.primaryColor !== undefined ? String(body.primaryColor).trim() : currentStore.primaryColor,
            colorMode: body.colorMode === 'CUSTOM' ? 'CUSTOM' : body.colorMode === 'AUTO' ? 'AUTO' : currentStore.colorMode || 'AUTO',
            bannerUrl: nextBanner || '',
            instagramUrl: body.instagramUrl !== undefined ? String(body.instagramUrl).trim() : currentStore.instagramUrl || '',
            scheduleText: body.scheduleText !== undefined ? String(body.scheduleText).trim() : currentStore.scheduleText || '',
        };

        await prisma.business.update({
            where: { id: businessId },
            data: {
                ticketConfig: {
                    ...currentTicketConfig,
                    onlineStore: nextStore as any,
                } as any,
            },
        });

        const slug = makeStoreSlug(business.name, business.id, nextStore.slug);
        return {
            status: 200,
            message: 'Configuración de tienda online actualizada.',
            data: {
                slug,
                storeUrlPath: `/tienda/${slug}`,
                config: nextStore,
            },
        };
    }

    async getPendingOrdersCount(businessId: number) {
        const [totalPending, pendingVerification, approvedInProgress] = await Promise.all([
            prisma.order.count({
                where: {
                    businessId,
                    tableId: null,
                    notes: { startsWith: ONLINE_ORDER_PREFIX },
                    status: {
                        in: [OrderStatus.PENDING, OrderStatus.PREPARING, OrderStatus.READY],
                    },
                },
            }),
            prisma.order.count({
                where: {
                    businessId,
                    tableId: null,
                    notes: { startsWith: ONLINE_ORDER_PREFIX },
                    status: OrderStatus.PENDING,
                },
            }),
            prisma.order.count({
                where: {
                    businessId,
                    tableId: null,
                    notes: { startsWith: ONLINE_ORDER_PREFIX },
                    status: {
                        in: [OrderStatus.PREPARING, OrderStatus.READY],
                    },
                },
            }),
        ]);

        return {
            status: 200,
            message: 'Conteo de pedidos online pendientes',
            data: {
                count: totalPending,
                pendingVerification,
                approvedInProgress,
            },
        };
    }

    async listOnlineOrders(
        businessId: number,
        origin?: string | null,
        filters?: {
            search?: string;
            status?: string;
            deliveryType?: string;
            invoiced?: string;
            dateFrom?: string;
            dateTo?: string;
            page?: number;
            limit?: number;
        }
    ) {
        const business = await prisma.business.findUnique({
            where: { id: businessId },
            include: { subscription: true },
        });
        if (!business) return { status: 404, message: 'Negocio no encontrado.', data: null };

        const baseOrigin = resolveFrontendBase(origin);
        const where: any = {
            businessId,
            tableId: null,
            notes: { startsWith: ONLINE_ORDER_PREFIX },
        };

        if (filters?.status && ['PENDING', 'PREPARING', 'READY', 'DELIVERED', 'CANCELLED'].includes(filters.status)) {
            where.status = filters.status as OrderStatus;
        }
        if (filters?.dateFrom || filters?.dateTo) {
            where.createdAt = {};
            if (filters.dateFrom) {
                const d = new Date(`${filters.dateFrom}T00:00:00.000`);
                if (!isNaN(d.getTime())) where.createdAt.gte = d;
            }
            if (filters.dateTo) {
                const d = new Date(`${filters.dateTo}T23:59:59.999`);
                if (!isNaN(d.getTime())) where.createdAt.lte = d;
            }
            if (Object.keys(where.createdAt).length === 0) delete where.createdAt;
        }

        const orders = await prisma.order.findMany({
            where,
            include: {
                items: {
                    include: {
                        product: { select: { id: true, name: true, sku: true, imageUrl: true } },
                    },
                },
                client: { select: { id: true, name: true, ci: true, phone: true } },
            },
            orderBy: { createdAt: 'desc' },
        });

        const searchQ = String(filters?.search || '').trim().toLowerCase();
        const deliveryFilter = String(filters?.deliveryType || '').toUpperCase();
        const invoicedFilter = String(filters?.invoiced || '').toLowerCase();

        const filtered = orders.filter((o) => {
            const meta = parseOnlineOrderNotes(o.notes);
            if (deliveryFilter === 'DELIVERY' || deliveryFilter === 'PICKUP') {
                if ((meta?.deliveryType || 'PICKUP') !== deliveryFilter) return false;
            }
            if (invoicedFilter === 'true' && !meta?.invoiced) return false;
            if (invoicedFilter === 'false' && meta?.invoiced) return false;

            if (searchQ) {
                const fields = [
                    String(o.orderNumber),
                    `#${o.orderNumber}`,
                    String(meta?.invoiceNumber || ''),
                    meta?.customerName || '',
                    meta?.customerCi || '',
                    meta?.customerPhone || '',
                    meta?.paymentReference || '',
                    o.client?.name || '',
                    o.client?.ci || '',
                ];
                if (!fields.some((f) => f.toLowerCase().includes(searchQ))) return false;
            }
            return true;
        });

        const page = Math.max(1, Number(filters?.page || 1) || 1);
        const limit = Math.min(50, Math.max(1, Number(filters?.limit || 10) || 10));
        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, totalPages);
        const pageSlice = filtered.slice((safePage - 1) * limit, safePage * limit);

        const formatted = pageSlice.map((o) => {
            const meta = parseOnlineOrderNotes(o.notes);
            const buyerPhone = meta?.customerPhone || o.client?.phone || '';
            const statusText =
                o.status === OrderStatus.PREPARING
                    ? 'APROBADO y en preparación'
                    : o.status === OrderStatus.READY
                    ? meta?.deliveryType === 'DELIVERY'
                        ? 'LISTO y en camino para delivery'
                        : 'LISTO para retirar en tienda'
                    : o.status === OrderStatus.DELIVERED
                    ? 'ENTREGADO'
                    : o.status === OrderStatus.CANCELLED
                    ? 'CANCELADO'
                    : 'PENDIENTE de verificación';

            const trackingPath = meta?.trackingToken ? `/tienda/seguimiento/${meta.trackingToken}` : null;
            const deliveryPath = meta?.invoiced && meta?.deliveryToken ? `/tienda/delivery/${meta.deliveryToken}` : null;
            const trackingLine = trackingPath ? `\n\nSigue el estado de tu pedido aquí:\n${baseOrigin}${trackingPath}` : '';

            const waMsg =
                `Hola ${meta?.customerName || o.client?.name || ''}, te escribimos de ${business.name}. ` +
                `Tu Pedido Online #${o.orderNumber} por $${Number(o.totalAmount).toFixed(2)} ` +
                `ha sido actualizado a: ${statusText}. Gracias por tu compra.${trackingLine}`;

            const deliveryMsg =
                deliveryPath && meta?.deliveryType === 'DELIVERY'
                    ? `Entrega Pedido #${o.orderNumber} - ${business.name}\n` +
                      `Cliente: ${meta.customerName}\n` +
                      `Tel: ${meta.customerPhone}\n` +
                      `Dirección: ${meta.address || '---'}\n` +
                      `Ref: ${meta.referencePoint || '---'}` +
                      (meta.googleMapsUrl ? `\nMapa: ${meta.googleMapsUrl}` : '') +
                      `\n\nConfirma la entrega aquí (pide el código de 4 dígitos al cliente):\n${baseOrigin}${deliveryPath}`
                    : '';

            return {
                id: o.id,
                orderNumber: o.orderNumber,
                status: o.status,
                isPaid: o.isPaid,
                subTotal: Number(o.subTotal),
                taxAmount: Number(o.taxAmount),
                totalAmount: Number(o.totalAmount),
                createdAt: o.createdAt,
                completedAt: o.completedAt,
                clientId: o.clientId,
                trackingPath,
                deliveryPath,
                deliveryWhatsappUrl: deliveryMsg ? `https://wa.me/?text=${encodeURIComponent(deliveryMsg)}` : null,
                meta: meta
                    ? {
                          ...meta,
                          deliveryCode: undefined,
                      }
                    : null,
                items: o.items.map((it) => ({
                    id: it.id,
                    productId: it.productId,
                    name: it.product?.name || it.notes || `Producto #${it.productId}`,
                    sku: it.product?.sku || '',
                    imageUrl: it.product?.imageUrl || null,
                    quantity: Number(it.quantity),
                    salePrice: Number(it.salePrice),
                    subTotal: Number(it.subTotal),
                })),
                buyerWhatsappUrl: buildWhatsappUrl(buyerPhone, waMsg),
            };
        });

        return {
            status: 200,
            message: 'Pedidos online obtenidos',
            data: formatted,
            pagination: {
                total,
                page: safePage,
                limit,
                totalPages,
            },
        };
    }

    async getStoreReports(businessId: number, dateFrom?: string, dateTo?: string) {
        const where: any = {
            businessId,
            tableId: null,
            notes: { startsWith: ONLINE_ORDER_PREFIX },
        };
        if (dateFrom || dateTo) {
            where.createdAt = {};
            if (dateFrom) {
                const d = new Date(`${dateFrom}T00:00:00.000`);
                if (!isNaN(d.getTime())) where.createdAt.gte = d;
            }
            if (dateTo) {
                const d = new Date(`${dateTo}T23:59:59.999`);
                if (!isNaN(d.getTime())) where.createdAt.lte = d;
            }
            if (Object.keys(where.createdAt).length === 0) delete where.createdAt;
        }

        const orders = await prisma.order.findMany({
            where,
            include: {
                items: {
                    include: {
                        product: { select: { id: true, name: true, sku: true } },
                    },
                },
            },
            orderBy: { createdAt: 'asc' },
        });

        let invoicedCount = 0;
        let pendingCount = 0;
        let deliveredCount = 0;
        let cancelledCount = 0;
        let invoicedTotalUsd = 0;
        let invoicedTotalVes = 0;
        let pendingTotalUsd = 0;

        const pmMap = new Map<string, { name: string; count: number; totalUsd: number; totalVes: number }>();
        const deliveryMap = {
            DELIVERY: { count: 0, totalUsd: 0 },
            PICKUP: { count: 0, totalUsd: 0 },
        };
        const productMap = new Map<number, { productId: number; name: string; sku: string; quantity: number; totalUsd: number }>();
        const dailyMap = new Map<string, { date: string; orders: number; invoicedOrders: number; invoicedUsd: number }>();

        for (const o of orders) {
            const meta = parseOnlineOrderNotes(o.notes);
            const totalUsd = Number(o.totalAmount || 0);
            const totalVes = Number(meta?.totalVes || 0);
            const isInvoiced = Boolean(meta?.invoiced);
            const dayKey = new Date(o.createdAt).toISOString().slice(0, 10);

            const dayRow = dailyMap.get(dayKey) || { date: dayKey, orders: 0, invoicedOrders: 0, invoicedUsd: 0 };
            dayRow.orders += 1;

            if (o.status === OrderStatus.CANCELLED) {
                cancelledCount += 1;
            } else if (o.status === OrderStatus.DELIVERED) {
                deliveredCount += 1;
            }

            if (isInvoiced) {
                invoicedCount += 1;
                invoicedTotalUsd += totalUsd;
                invoicedTotalVes += totalVes;
                dayRow.invoicedOrders += 1;
                dayRow.invoicedUsd += totalUsd;

                const pmName = meta?.paymentMethodName || 'Otro';
                const pmRow = pmMap.get(pmName) || { name: pmName, count: 0, totalUsd: 0, totalVes: 0 };
                pmRow.count += 1;
                pmRow.totalUsd += totalUsd;
                pmRow.totalVes += totalVes;
                pmMap.set(pmName, pmRow);

                const dtype = meta?.deliveryType === 'DELIVERY' ? 'DELIVERY' : 'PICKUP';
                deliveryMap[dtype].count += 1;
                deliveryMap[dtype].totalUsd += totalUsd;

                for (const it of o.items) {
                    const prev = productMap.get(it.productId) || {
                        productId: it.productId,
                        name: it.product?.name || it.notes || `Producto #${it.productId}`,
                        sku: it.product?.sku || '',
                        quantity: 0,
                        totalUsd: 0,
                    };
                    prev.quantity += Number(it.quantity || 0);
                    prev.totalUsd += Number(it.subTotal || 0);
                    productMap.set(it.productId, prev);
                }
            } else if (o.status !== OrderStatus.CANCELLED) {
                pendingCount += 1;
                pendingTotalUsd += totalUsd;
            }

            dailyMap.set(dayKey, dayRow);
        }

        const totalOrders = orders.length;
        const avgTicketUsd = invoicedCount > 0 ? invoicedTotalUsd / invoicedCount : 0;
        const conversionRate = totalOrders > 0 ? (invoicedCount / totalOrders) * 100 : 0;

        return {
            status: 200,
            message: 'Reportes de tienda online generados',
            data: {
                kpis: {
                    totalOrders,
                    invoicedCount,
                    pendingCount,
                    deliveredCount,
                    cancelledCount,
                    invoicedTotalUsd: Number(invoicedTotalUsd.toFixed(2)),
                    invoicedTotalVes: Number(invoicedTotalVes.toFixed(2)),
                    pendingTotalUsd: Number(pendingTotalUsd.toFixed(2)),
                    avgTicketUsd: Number(avgTicketUsd.toFixed(2)),
                    conversionRate: Number(conversionRate.toFixed(1)),
                },
                byPaymentMethod: Array.from(pmMap.values())
                    .map((r) => ({ ...r, totalUsd: Number(r.totalUsd.toFixed(2)), totalVes: Number(r.totalVes.toFixed(2)) }))
                    .sort((a, b) => b.totalUsd - a.totalUsd),
                byDeliveryType: {
                    DELIVERY: {
                        count: deliveryMap.DELIVERY.count,
                        totalUsd: Number(deliveryMap.DELIVERY.totalUsd.toFixed(2)),
                    },
                    PICKUP: {
                        count: deliveryMap.PICKUP.count,
                        totalUsd: Number(deliveryMap.PICKUP.totalUsd.toFixed(2)),
                    },
                },
                topProducts: Array.from(productMap.values())
                    .map((r) => ({ ...r, totalUsd: Number(r.totalUsd.toFixed(2)) }))
                    .sort((a, b) => b.quantity - a.quantity || b.totalUsd - a.totalUsd)
                    .slice(0, 10),
                dailySeries: Array.from(dailyMap.values()).map((r) => ({
                    ...r,
                    invoicedUsd: Number(r.invoicedUsd.toFixed(2)),
                })),
            },
        };
    }

    async updateOrderStatus(businessId: number, orderId: number, status: OrderStatus, origin?: string | null) {
        const validStatuses: OrderStatus[] = [
            OrderStatus.PENDING,
            OrderStatus.PREPARING,
            OrderStatus.READY,
            OrderStatus.DELIVERED,
            OrderStatus.CANCELLED,
        ];
        if (!validStatuses.includes(status)) {
            return { status: 400, message: 'Estado inválido.', data: null };
        }

        const [business, order] = await Promise.all([
            prisma.business.findUnique({ where: { id: businessId } }),
            prisma.order.findFirst({ where: { id: orderId, businessId, tableId: null } }),
        ]);

        if (!business || !order) {
            return { status: 404, message: 'Pedido online no encontrado.', data: null };
        }

        const meta = parseOnlineOrderNotes(order.notes);
        if ((status === OrderStatus.READY || status === OrderStatus.DELIVERED) && !meta?.invoiced) {
            return {
                status: 400,
                message: 'Debes aprobar y facturar el pedido primero antes de despacharlo o marcarlo como entregado.',
                data: null,
            };
        }
        let nextNotes = order.notes;
        let trackingPath: string | null = null;
        let deliveryPath: string | null = null;
        if (meta) {
            let metaChanged = false;
            if (!meta.trackingToken) {
                meta.trackingToken = generateTrackingToken();
                metaChanged = true;
            }
            if (!meta.deliveryToken) {
                meta.deliveryToken = generateTrackingToken();
                metaChanged = true;
            }
            if (!meta.deliveryCode) {
                meta.deliveryCode = generateDeliveryCode();
                metaChanged = true;
            }
            if (status === OrderStatus.PREPARING && !meta.approvedAt) {
                meta.approvedAt = new Date().toISOString();
                metaChanged = true;
            }
            if (status === OrderStatus.READY && !meta.readyAt) {
                meta.readyAt = new Date().toISOString();
                metaChanged = true;
            }
            if (metaChanged) {
                nextNotes = `${ONLINE_ORDER_PREFIX}${JSON.stringify(meta)}`;
            }
            trackingPath = `/tienda/seguimiento/${meta.trackingToken}`;
            deliveryPath = `/tienda/delivery/${meta.deliveryToken}`;
        }

        const updated = await prisma.order.update({
            where: { id: order.id },
            data: {
                status,
                notes: nextNotes,
                isPaid: status === OrderStatus.PREPARING || status === OrderStatus.READY || status === OrderStatus.DELIVERED ? true : order.isPaid,
                completedAt: status === OrderStatus.DELIVERED ? new Date() : order.completedAt,
            },
        });

        const buyerPhone = meta?.customerPhone || '';
        const waLabel =
            status === OrderStatus.PREPARING
                ? 'ha sido APROBADO y ya está en preparación'
                : status === OrderStatus.READY
                ? meta?.deliveryType === 'DELIVERY'
                    ? 'ya está LISTO y salió en delivery hacia tu dirección'
                    : 'ya está LISTO para que pases a retirarlo en tienda'
                : status === OrderStatus.DELIVERED
                ? 'fue ENTREGADO. Gracias por tu compra'
                : status === OrderStatus.CANCELLED
                ? 'no pudo ser aprobado / fue cancelado. Contáctanos para más información'
                : 'está en revisión';

        const baseOrigin = resolveFrontendBase(origin);
        const trackingLine = trackingPath ? `\n\nSigue el estado de tu pedido en vivo:\n${baseOrigin}${trackingPath}` : '';

        const buyerMsg =
            `Hola ${meta?.customerName || 'cliente'}, te escribimos de ${business.name}.\n\n` +
            `Tu Pedido Online #${order.orderNumber} por $${Number(order.totalAmount).toFixed(2)}` +
            `${meta?.totalVes ? ` (${Number(meta.totalVes).toFixed(2)} Bs)` : ''} ${waLabel}.` +
            (meta?.deliveryType === 'DELIVERY' && meta?.address
                ? `\n\nEntrega: Delivery\nDirección: ${meta.address}\nReferencia: ${meta.referencePoint || '---'}`
                : '\n\nEntrega: Retiro en tienda') +
            trackingLine;

        return {
            status: 200,
            message: 'Estado del pedido actualizado.',
            data: {
                id: updated.id,
                orderNumber: updated.orderNumber,
                status: updated.status,
                isPaid: updated.isPaid,
                trackingPath,
                deliveryPath,
                buyerWhatsappUrl: buildWhatsappUrl(buyerPhone, buyerMsg),
            },
        };
    }
}
