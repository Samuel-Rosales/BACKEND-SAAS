import { SalesStatsService } from '../../report/sales/sales-stats.service';
import { CollectionsReportService } from '../../report/collections/collections-report.service';
import { CommissionReportService } from '../../report/commission/commission-report.service';
import { FinancialReportService } from '../../report/financial/financial-report.service';
import { DepositsReportService } from '../../report/deposits/deposits-report.service';
import { ExpenseService } from '../../finance/expense/expense.service';
import { prisma } from '@/configs';
import { ToolExecutionResult, AiChatAction, AiUserContext, ToolDomain } from '../ai.interface';
import { SaleService } from '../../sales/sale/sale.service';
import { canAccessBusinessPermission, resolveBusinessExchangeRate } from '@/utils';
import { BusinessPermissionCode } from '@/data/aim/role-permissions.data';
import { CashStatus, Currency, ProductType, MovementType, InstallmentStatus, Conditions, SaleType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';

const saleService = new SaleService();
const expenseService = new ExpenseService();

const salesStatsService = new SalesStatsService();
const collectionsReportService = new CollectionsReportService();
const commissionReportService = new CommissionReportService();
const financialReportService = new FinancialReportService();
const depositsReportService = new DepositsReportService();

export const stripAccents = (str: string): string => {
    return (str || '').normalize("NFD").replace(/[\u0300-\u036f]/g, "");
};

export const getSearchVariants = (term: string): string[] => {
    const raw = (term || '').trim();
    if (!raw) return [];
    const lower = raw.toLowerCase();
    const unaccented = stripAccents(lower);

    const set = new Set<string>();
    set.add(raw);
    set.add(lower);
    set.add(unaccented);

    for (const v of [lower, unaccented]) {
        if (v.endsWith('es') && v.length > 3) set.add(v.slice(0, -2));
        if (v.endsWith('s') && v.length > 2) set.add(v.slice(0, -1));

        const words = v.split(/\s+/).filter(w => w.length > 2);
        for (const w of words) {
            set.add(w);
            set.add(stripAccents(w));
            if (w.endsWith('es') && w.length > 3) set.add(w.slice(0, -2));
            if (w.endsWith('s') && w.length > 2) set.add(w.slice(0, -1));
        }
    }
    return Array.from(set).filter(Boolean);
};

export const getLocalDateStr = (tzOffset: number = 240, deltaDays: number = 0): string => {
    const local = new Date(Date.now() - (tzOffset * 60_000) + (deltaDays * 86_400_000));
    return local.toISOString().split('T')[0];
};

export const parseDateRange = (fromDate?: string, toDate?: string, tzOffset: number = 240) => {
    const todayStr = getLocalDateStr(tzOffset, 0);
    const from = fromDate || todayStr;
    const to = toDate || from;

    const [fYear, fMonth, fDay] = from.split('-').map(Number);
    const startUtcMs = Date.UTC(fYear, fMonth - 1, fDay, 0, 0, 0, 0) + (tzOffset * 60_000);

    const [tYear, tMonth, tDay] = to.split('-').map(Number);
    const endUtcMs = Date.UTC(tYear, tMonth - 1, tDay + 1, 0, 0, 0, 0) + (tzOffset * 60_000) - 1;

    return {
        fromStr: from,
        toStr: to,
        startDate: new Date(startUtcMs),
        endDate: new Date(endUtcMs)
    };
};

export const TOOL_PERMISSIONS: Record<string, BusinessPermissionCode | BusinessPermissionCode[]> = {
    consultar_resumen_ventas: ['REPORTS_SALES_VIEW', 'SALES_READ'],
    generar_pdf_ventas: ['REPORTS_SALES_VIEW', 'SALES_READ'],
    consultar_ventas_por_producto: ['REPORTS_SALES_VIEW', 'SALES_READ'],
    consultar_top_productos_mas_vendidos: ['REPORTS_SALES_VIEW', 'SALES_READ'],
    consultar_ultimas_ventas: ['REPORTS_SALES_VIEW', 'SALES_READ'],
    consultar_cotizaciones_presupuestos: ['REPORTS_SALES_VIEW', 'SALES_READ'],
    consultar_valorizacion_inventario: ['REPORTS_INVENTORY_VIEW', 'INVENTORY_READ'],
    consultar_reporte_almacenes_depositos: ['REPORTS_DEPOSITS_VIEW', 'REPORTS_INVENTORY_VIEW', 'DEPOSITS_READ'],
    consultar_informacion_producto: ['PRODUCTS_READ', 'INVENTORY_READ', 'SALES_WRITE'],
    consultar_productos_stock_bajo: ['PRODUCTS_READ', 'INVENTORY_READ', 'REPORTS_INVENTORY_VIEW'],
    generar_promociones_combos_estancados: ['PRODUCTS_READ', 'INVENTORY_READ', 'REPORTS_SALES_VIEW'],
    consultar_cuentas_por_cobrar_y_deudores: ['REPORTS_CREDITS_VIEW', 'CREDITS_SALES_COLLECT', 'CLIENTS_READ'],
    consultar_resumen_cobranza: ['REPORTS_COLLECTIONS_VIEW', 'CREDITS_SALES_COLLECT', 'FINANCE_READ'],
    generar_pdf_cobranza: ['REPORTS_COLLECTIONS_VIEW', 'CREDITS_SALES_COLLECT', 'FINANCE_READ'],
    generar_mensaje_cobranza_whatsapp: ['CREDITS_SALES_COLLECT', 'CLIENTS_READ', 'REPORTS_CREDITS_VIEW'],
    consultar_top_clientes: ['CLIENTS_READ', 'REPORTS_SALES_VIEW'],
    consultar_gastos_operativos: ['EXPENSES_READ', 'FINANCE_READ', 'REPORTS_FINANCIAL_VIEW'],
    consultar_ingresos_consolidados: ['FINANCE_READ', 'REPORTS_FINANCIAL_VIEW', 'REPORTS_COLLECTIONS_VIEW'],
    consultar_compras_proveedores: ['PROCUREMENT_READ', 'REPORTS_PURCHASES_VIEW'],
    sugerir_reposicion_compras_proveedores: ['PROCUREMENT_READ', 'REPORTS_PURCHASES_VIEW', 'INVENTORY_READ'],
    consultar_estado_cajas: ['CASH_REGISTER_READ', 'REPORTS_CASH_REGISTER_VIEW'],
    consultar_comisiones_vendedores: ['REPORTS_FINANCIAL_VIEW', 'FINANCE_READ', 'REPORTS_SALES_VIEW'],
    consultar_reporte_financiero: ['REPORTS_FINANCIAL_VIEW', 'FINANCE_READ'],
    auditar_fugas_y_dinero_dormido: ['REPORTS_FINANCIAL_VIEW', 'FINANCE_READ', 'REPORTS_INVENTORY_VIEW'],
    auditar_fraude_y_anulaciones_caja: ['REPORTS_FINANCIAL_VIEW', 'REPORTS_CASH_REGISTER_VIEW', 'FINANCE_READ'],
    consultar_resumen_apertura_matutino: ['REPORTS_SALES_VIEW', 'REPORTS_FINANCIAL_VIEW', 'SALES_READ'],
    ejecutar_crear_gasto: 'EXPENSES_WRITE',
    ejecutar_cambiar_precio_producto: 'PRODUCTS_WRITE',
    ejecutar_crear_producto: 'PRODUCTS_WRITE',
    ejecutar_abonar_a_cliente: 'CREDITS_SALES_COLLECT',
    ejecutar_crear_venta: 'SALES_WRITE',
    consultar_reporte_movimientos: ['REPORTS_INVENTORY_VIEW', 'STOCK_MOVEMENTS_READ'],
    generar_exportacion_movimientos: ['REPORTS_INVENTORY_VIEW', 'STOCK_MOVEMENTS_READ'],
    ejecutar_ajuste_movimiento_stock: 'STOCK_MOVEMENTS_WRITE',
    consultar_ordenes_compra: ['PROCUREMENT_READ', 'REPORTS_PURCHASES_VIEW'],
    comparar_periodos_negocio: ['REPORTS_FINANCIAL_VIEW', 'FINANCE_READ', 'REPORTS_SALES_VIEW'],
    consultar_estado_restaurante: ['TABLES_READ', 'ORDERS_READ'],
    analizar_punto_equilibrio_y_proyeccion: ['REPORTS_FINANCIAL_VIEW', 'FINANCE_READ'],
    consultar_cuentas_por_pagar_proveedores: ['PROCUREMENT_READ', 'REPORTS_PURCHASES_VIEW'],
    ejecutar_crear_cliente: ['CLIENTS_WRITE', 'SALES_WRITE']
};

export const resolveActiveMemberForUser = async (businessId: number, userId?: number) => {
    if (!userId) return null;
    return prisma.businessMember.findFirst({
        where: { businessId, userId, isActive: true },
        include: {
            user: { select: { id: true, name: true } },
            role: { select: { code: true, name: true } }
        }
    });
};

export const TOOL_DOMAINS: Record<string, ToolDomain> = {
    consultar_resumen_ventas: 'SALES',
    generar_pdf_ventas: 'SALES',
    consultar_ventas_por_producto: 'SALES',
    consultar_top_productos_mas_vendidos: 'SALES',
    consultar_ultimas_ventas: 'SALES',
    consultar_datos_empresa: 'SALES',
    consultar_top_clientes: 'SALES',
    consultar_cotizaciones_presupuestos: 'SALES',
    ejecutar_crear_venta: 'SALES',
    consultar_valorizacion_inventario: 'INVENTORY',
    consultar_informacion_producto: 'INVENTORY',
    consultar_productos_stock_bajo: 'INVENTORY',
    ejecutar_cambiar_precio_producto: 'INVENTORY',
    consultar_reporte_almacenes_depositos: 'INVENTORY',
    sugerir_reposicion_compras_proveedores: 'INVENTORY',
    ejecutar_crear_producto: 'INVENTORY',
    generar_promociones_combos_estancados: 'INVENTORY',
    consultar_reporte_movimientos: 'INVENTORY',
    generar_exportacion_movimientos: 'INVENTORY',
    ejecutar_ajuste_movimiento_stock: 'INVENTORY',
    consultar_ordenes_compra: 'INVENTORY',
    consultar_cuentas_por_cobrar_y_deudores: 'COLLECTIONS',
    consultar_resumen_cobranza: 'COLLECTIONS',
    generar_pdf_cobranza: 'COLLECTIONS',
    generar_mensaje_cobranza_whatsapp: 'COLLECTIONS',
    ejecutar_abonar_a_cliente: 'COLLECTIONS',
    consultar_gastos_operativos: 'FINANCE',
    consultar_ingresos_consolidados: 'FINANCE',
    consultar_compras_proveedores: 'FINANCE',
    consultar_estado_cajas: 'FINANCE',
    auditar_fugas_y_dinero_dormido: 'FINANCE',
    ejecutar_crear_gasto: 'FINANCE',
    consultar_comisiones_vendedores: 'FINANCE',
    consultar_reporte_financiero: 'FINANCE',
    consultar_resumen_apertura_matutino: 'FINANCE',
    auditar_fraude_y_anulaciones_caja: 'FINANCE',
    comparar_periodos_negocio: 'FINANCE',
    analizar_punto_equilibrio_y_proyeccion: 'FINANCE',
    consultar_cuentas_por_pagar_proveedores: 'FINANCE',
    ejecutar_crear_cliente: 'COLLECTIONS',
    consultar_estado_restaurante: 'RESTAURANT'
};

export interface AiToolExecutionContext {
    businessId: number;
    tzOffset: number;
    defaultDate: string;
    userId?: number;
    effectiveUserId?: number;
    resolvedContext?: AiUserContext;
}

export {
    salesStatsService,
    collectionsReportService,
    commissionReportService,
    financialReportService,
    depositsReportService,
    saleService,
    expenseService
};

export const checkToolPermission = async (
    toolName: string,
    userContext?: AiUserContext
): Promise<{ allowed: boolean; required?: BusinessPermissionCode | BusinessPermissionCode[] }> => {
    const required = TOOL_PERMISSIONS[toolName];
    if (!required) return { allowed: true };
    if (userContext?.isSuperAdmin) return { allowed: true, required };

    const roleCode = userContext?.roleCode || '';
    if (!roleCode) return { allowed: false, required };

    const allowed = await canAccessBusinessPermission(roleCode, required, false, {
        memberId: userContext?.membershipId
    });
    return { allowed, required };
};

export const findBusinessClientCandidates = async (
    businessId: number,
    clientSearch: string,
    preferWithDebt: boolean = false
) => {
    const rawSearch = (clientSearch || '').trim();
    if (!rawSearch) return { exactMatch: null as any, candidates: [] as any[] };

    const normSearch = stripAccents(rawSearch).toLowerCase().trim();
    const tokens = normSearch.split(/\s+/).filter(Boolean);

    const clients = await prisma.client.findMany({
        where: { businessId, isActive: true },
        include: {
            sales: {
                where: {
                    status: { not: 'CANCELLED' },
                    deletedAt: null,
                    remainingBalance: { gt: 0 }
                },
                select: { id: true, remainingBalance: true }
            }
        }
    });

    const matches = clients.filter(c => {
        const normName = stripAccents(c.name || '').toLowerCase();
        const normCi = stripAccents(c.ci || '').toLowerCase();
        const normPhone = stripAccents(c.phone || '').toLowerCase();
        const combined = `${normName} ${normCi} ${normPhone}`;

        if (normName.includes(normSearch) || normCi.includes(normSearch) || normPhone.includes(normSearch)) {
            return true;
        }
        return tokens.length > 0 && tokens.every(t => combined.includes(t));
    });

    if (matches.length === 0) return { exactMatch: null, candidates: [] };

    matches.sort((a, b) => {
        const aExact = (stripAccents(a.name || '').toLowerCase().trim() === normSearch || stripAccents(a.ci || '').toLowerCase().trim() === normSearch || stripAccents(a.phone || '').toLowerCase().trim() === normSearch) ? 1 : 0;
        const bExact = (stripAccents(b.name || '').toLowerCase().trim() === normSearch || stripAccents(b.ci || '').toLowerCase().trim() === normSearch || stripAccents(b.phone || '').toLowerCase().trim() === normSearch) ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;

        if (preferWithDebt) {
            const aPending = a.sales.reduce((acc, s) => acc + Number(s.remainingBalance), 0);
            const bPending = b.sales.reduce((acc, s) => acc + Number(s.remainingBalance), 0);
            const aHasDebt = aPending > 0.01 || Number(a.currentDebt || 0) > 0.01 ? 1 : 0;
            const bHasDebt = bPending > 0.01 || Number(b.currentDebt || 0) > 0.01 ? 1 : 0;
            if (aHasDebt !== bHasDebt) return bHasDebt - aHasDebt;
        }

        return Number(b.currentDebt || 0) - Number(a.currentDebt || 0);
    });

    const exactMatches = matches.filter(c =>
        stripAccents(c.name || '').toLowerCase().trim() === normSearch
        || stripAccents(c.ci || '').toLowerCase().trim() === normSearch
        || stripAccents(c.phone || '').toLowerCase().trim() === normSearch
    );

    const exactMatch = exactMatches.length === 1 ? exactMatches[0] : (matches.length === 1 ? matches[0] : null);
    return { exactMatch, candidates: matches };
};

export const resolveBusinessClient = async (
    businessId: number,
    clientSearch: string,
    preferWithDebt: boolean = false
) => {
    const { candidates } = await findBusinessClientCandidates(businessId, clientSearch, preferWithDebt);
    return candidates.length > 0 ? candidates[0] : null;
};

export const listActiveStorePaymentMethods = async (businessId: number) => {
    let methods = await prisma.paymentMethod.findMany({
        where: { businessId, isActive: true },
        orderBy: { id: 'asc' }
    });

    if (methods.length === 0) {
        methods = await prisma.paymentMethod.findMany({
            where: { businessId: null, isActive: true },
            orderBy: { id: 'asc' }
        });
    }
    return methods;
};

export const resolveStorePaymentMethod = async (
    businessId: number,
    requestedMethodName?: string,
    preferredCurrency: 'USD' | 'VES' | 'COP' = 'USD'
) => {
    let methods = await listActiveStorePaymentMethods(businessId);
    if (methods.length === 0) {
        methods = await prisma.paymentMethod.findMany({
            where: { isActive: true },
            orderBy: { id: 'asc' }
        });
    }
    if (methods.length === 0) return null;

    const normReq = stripAccents(requestedMethodName || '').toLowerCase().trim();

    // Coincidencia directa por nombre completo o muy cercano primero
    if (normReq) {
        const exactByName = methods.find(m => stripAccents(m.name).toLowerCase().trim() === normReq);
        if (exactByName) return exactByName;
    }

    // Determinar moneda objetivo según lo pedido explícitamente o preferredCurrency
    let targetCurrency: 'USD' | 'VES' | 'COP' = preferredCurrency;
    if (/(pago\s*movil|pagomovil|punto\s*de\s*venta|\bpunto\b|biopago|debito|bolivar|\bbs\b|\bves\b)/.test(normReq)) {
        targetCurrency = 'VES';
    } else if (/(dolar|\busd\b|divisa|zelle|paypal|cashea|\$)/.test(normReq)) {
        targetCurrency = 'USD';
    } else if (/(\bpeso\b|pesos|\bcop\b)/.test(normReq)) {
        targetCurrency = 'COP';
    }

    // 1. Buscar coincidencia por tipo específico + moneda
    if (/(pago\s*movil|pagomovil)/.test(normReq)) {
        const pm = methods.find(m => m.type === 'MOBILE_PAYMENT' || stripAccents(m.name).toLowerCase().includes('pago movil'));
        if (pm) return pm;
    }
    if (/(punto\s*de\s*venta|\bpunto\b|debito|biopago|tarjeta)/.test(normReq)) {
        const pos = methods.find(m => m.type === 'DEBIT_CARD' || m.type === 'CREDIT_CARD' || stripAccents(m.name).toLowerCase().includes('punto'));
        if (pos) return pos;
    }
    if (/zelle/.test(normReq)) {
        const zelle = methods.find(m => m.type === 'ZELLE' || stripAccents(m.name).toLowerCase().includes('zelle'));
        if (zelle) return zelle;
    }
    if (/cashea/.test(normReq)) {
        const cashea = methods.find(m => stripAccents(m.name).toLowerCase().includes('cashea'));
        if (cashea) return cashea;
    }
    if (/transferencia/.test(normReq)) {
        const tr = methods.find(m => m.type === 'TRANSFER' && m.currency === targetCurrency)
            || methods.find(m => m.type === 'TRANSFER');
        if (tr) return tr;
    }

    // 2. Coincidencia por nombre parcial antes de caer en efectivo genérico
    if (normReq) {
        const byNameAndCurr = methods.find(m => m.currency === targetCurrency && stripAccents(m.name).toLowerCase().includes(normReq));
        if (byNameAndCurr) return byNameAndCurr;
        const byNameOnly = methods.find(m => stripAccents(m.name).toLowerCase().includes(normReq));
        if (byNameOnly) return byNameOnly;
    }

    // 3. Si es efectivo o por defecto, buscar CASH en la moneda objetivo
    if (!normReq || /(efectivo|dolar|\busd\b|divisa|bolivar|\bbs\b|\bves\b|\bpeso\b|pesos|\bcop\b)/.test(normReq)) {
        const cashInTarget = methods.find(m => m.type === 'CASH' && m.currency === targetCurrency);
        if (cashInTarget) return cashInTarget;
    }

    // 4. Cualquier método activo en la moneda objetivo (priorizando CASH)
    const anyInTarget = methods.find(m => m.currency === targetCurrency && m.type === 'CASH')
        || methods.find(m => m.currency === targetCurrency);
    if (anyInTarget) return anyInTarget;

    return methods[0];
};

