import { prisma } from '@/configs';
import { Prisma } from '@prisma/client';

type DateRangeQuery = {
    fromDate?: string;
    toDate?: string;
    tzOffset?: number | string;
};

const parseDateOnlyStart = (value: string, tzOffsetMinutes: number) => {
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return new Date(value);
    const utcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000);
    return new Date(utcMs);
};

const parseDateOnlyEnd = (value: string, tzOffsetMinutes: number) => {
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return new Date(value);
    const utcMs = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000) - 1;
    return new Date(utcMs);
};

const getLocalMonthRangeUtc = (baseDateUtc: Date, tzOffsetMinutes: number, monthDelta = 0) => {
    const local = new Date(baseDateUtc.getTime() - (tzOffsetMinutes * 60_000));
    const year = local.getUTCFullYear();
    const monthIndex = local.getUTCMonth() + monthDelta;
    const startUtcMs = Date.UTC(year, monthIndex, 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000);
    const endUtcMs = Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000) - 1;
    return { start: new Date(startUtcMs), end: new Date(endUtcMs) };
};

export const resolveDateRange = (range?: DateRangeQuery) => {
    const now = new Date();
    const tzOffsetMinutes = (() => {
        if (!range || range.tzOffset === null || range.tzOffset === undefined) {
            return new Date().getTimezoneOffset();
        }
        const parsed = Number(range.tzOffset);
        return Number.isFinite(parsed) ? parsed : new Date().getTimezoneOffset();
    })();

    const defaultRange = getLocalMonthRangeUtc(now, tzOffsetMinutes, 0);
    let start = defaultRange.start;
    let end = defaultRange.end;

    if (range?.fromDate && range?.toDate) {
        start = parseDateOnlyStart(range.fromDate, tzOffsetMinutes);
        end = parseDateOnlyEnd(range.toDate, tzOffsetMinutes);
    } else if (range?.fromDate && !range?.toDate) {
        start = parseDateOnlyStart(range.fromDate, tzOffsetMinutes);
        end = now;
    } else if (!range?.fromDate && range?.toDate) {
        const base = parseDateOnlyStart(range.toDate, tzOffsetMinutes);
        const monthRange = getLocalMonthRangeUtc(base, tzOffsetMinutes, 0);
        start = monthRange.start;
        end = parseDateOnlyEnd(range.toDate, tzOffsetMinutes);
    }

    return { start, end };
};

const calcPctChange = (current: number, previous: number) => {
    if (previous === 0) {
        return current > 0 ? 100 : current < 0 ? -100 : 0;
    }
    return ((current - previous) / previous) * 100;
};

export class FinancialReportService {

    private getPagination(page?: number | string, limit?: number | string) {
        const pageNum = Math.max(1, Number(page) || 1);
        const limitNum = Math.min(100, Math.max(1, Number(limit) || 20));
        const skip = (pageNum - 1) * limitNum;
        return { page: pageNum, limit: limitNum, skip };
    }

    async getFinancialOverview(businessId: number, range?: DateRangeQuery) {
        try {
            const { start, end } = resolveDateRange(range);

            const durationMs = end.getTime() - start.getTime() + 1;
            const prevStart = new Date(start.getTime() - durationMs);
            const prevEnd = new Date(end.getTime() - durationMs);

            // Fetch Current Period Data in parallel
            const [
                salesCurrent,
                creditNotesCurrent,
                expensesCurrent,
                purchasesCurrent,
                cogsCurrentResult,
                taxBreakdownResult,
                receivablesCurrent,
                paymentsByMethodRaw,
                commissionsCurrentResult,
                // Previous Period Data for comparison
                salesPrev,
                creditNotesPrev,
                expensesPrev,
                purchasesPrev,
                cogsPrevResult,
                commissionsPrevResult
            ] = await Promise.all([
                // Sales
                prisma.sale.aggregate({
                    where: {
                        businessId,
                        status: 'COMPLETED',
                        createdAt: { gte: start, lte: end },
                        deletedAt: null
                    },
                    _sum: { totalAmount: true, subTotal: true, taxAmount: true, discount: true, commissionAmount: true },
                    _count: { id: true }
                }),
                // Credit Notes (returns)
                prisma.creditNote.aggregate({
                    where: {
                        businessId,
                        createdAt: { gte: start, lte: end },
                        sale: { status: { not: 'CANCELLED' } }
                    },
                    _sum: { totalAmount: true }
                }),
                // Operating Expenses (Current)
                prisma.expense.aggregate({
                    where: {
                        businessId,
                        deletedAt: null,
                        expenseDate: { gte: start, lte: end }
                    },
                    _sum: { amountInUSD: true },
                    _count: { _all: true }
                }),
                // Purchases (Inventory)
                prisma.purchase.aggregate({
                    where: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        createdAt: { gte: start, lte: end }
                    },
                    _sum: { totalCost: true, subTotal: true, taxAmount: true },
                    _count: { id: true }
                }),
                // Cost of Goods Sold (Current, ponderado por factor de presentación/bulto)
                prisma.$queryRaw<[{ totalCost: number }]>`
                    SELECT COALESCE(SUM(si.quantity * COALESCE(pp.factor, 1) * p."costPrice"), 0)::numeric as "totalCost"
                    FROM "SaleItem" si
                    INNER JOIN "Sale" s ON si."saleId" = s.id
                    INNER JOIN "Product" p ON si."productId" = p.id
                    LEFT JOIN "ProductPresentation" pp ON si."productPresentationId" = pp.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${start}
                      AND s."createdAt" <= ${end}
                `,
                // Segregación Ventas Gravadas vs Exentas
                prisma.$queryRaw<[{ taxableRevenue: number; exemptRevenue: number }]>`
                    SELECT
                        COALESCE(SUM(CASE WHEN t.rate > 0 THEN si."subTotal" ELSE 0 END), 0)::numeric as "taxableRevenue",
                        COALESCE(SUM(CASE WHEN t.rate = 0 OR t.rate IS NULL THEN si."subTotal" ELSE 0 END), 0)::numeric as "exemptRevenue"
                    FROM "SaleItem" si
                    INNER JOIN "Sale" s ON si."saleId" = s.id
                    INNER JOIN "Product" p ON si."productId" = p.id
                    LEFT JOIN "Tax" t ON p."taxId" = t.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${start}
                      AND s."createdAt" <= ${end}
                `,
                // Cuentas por Cobrar Originadas en el Período
                prisma.sale.aggregate({
                    where: {
                        businessId,
                        status: 'COMPLETED',
                        deletedAt: null,
                        createdAt: { gte: start, lte: end },
                        remainingBalance: { gt: 0 }
                    },
                    _sum: { remainingBalance: true },
                    _count: { id: true }
                }),
                // Pagos Cobrados Efectivamente por Método en el Período
                prisma.$queryRaw<Array<{ methodName: string; paymentType: string; totalAmount: number; count: number }>>`
                    SELECT 
                        pm.name as "methodName",
                        pm.type::text as "paymentType",
                        COALESCE(SUM(sp.amount), 0)::numeric as "totalAmount",
                        COUNT(sp.id)::int as "count"
                    FROM "SalePayment" sp
                    INNER JOIN "Sale" s ON sp."saleId" = s.id
                    INNER JOIN "PaymentMethod" pm ON sp."paymentMethodId" = pm.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND sp."voidedAt" IS NULL
                      AND sp.date >= ${start}
                      AND sp.date <= ${end}
                    GROUP BY pm.name, pm.type
                    ORDER BY "totalAmount" DESC
                `,
                // Comisiones por Venta del Período (Directas + Gerenciales)
                prisma.$queryRaw<[{ totalCommissions: number; commissionedSalesCount: number }]>`
                    SELECT 
                        COALESCE(SUM(
                            CASE 
                                WHEN s."commissionAmount" IS NOT NULL THEN s."commissionAmount"
                                WHEN s."commissionPercentage" IS NOT NULL AND s."commissionPercentage" > 0 THEN ((s."subTotal" - s."discount") * s."commissionPercentage" / 100)
                                ELSE 0 
                            END
                            +
                            COALESCE(s."managerCommissionAmount", 0)
                        ), 0)::numeric as "totalCommissions",
                        COUNT(CASE WHEN (s."commissionAmount" > 0 OR s."commissionPercentage" > 0 OR s."managerCommissionAmount" > 0) THEN 1 END)::int as "commissionedSalesCount"
                    FROM "Sale" s
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${start}
                      AND s."createdAt" <= ${end}
                `,
                // Previous Sales
                prisma.sale.aggregate({
                    where: {
                        businessId,
                        status: 'COMPLETED',
                        createdAt: { gte: prevStart, lte: prevEnd },
                        deletedAt: null
                    },
                    _sum: { totalAmount: true, subTotal: true, taxAmount: true, discount: true, commissionAmount: true }
                }),
                // Previous Credit Notes
                prisma.creditNote.aggregate({
                    where: {
                        businessId,
                        createdAt: { gte: prevStart, lte: prevEnd },
                        sale: { status: { not: 'CANCELLED' } }
                    },
                    _sum: { totalAmount: true }
                }),
                // Previous Operating Expenses
                prisma.expense.aggregate({
                    where: {
                        businessId,
                        deletedAt: null,
                        expenseDate: { gte: prevStart, lte: prevEnd }
                    },
                    _sum: { amountInUSD: true },
                    _count: { _all: true }
                }),
                // Previous Purchases
                prisma.purchase.aggregate({
                    where: {
                        businessId,
                        status: { not: 'CANCELLED' },
                        createdAt: { gte: prevStart, lte: prevEnd }
                    },
                    _sum: { totalCost: true, subTotal: true, taxAmount: true },
                    _count: { id: true }
                }),
                // Previous Cost of Goods Sold (ponderado por factor de presentación/bulto)
                prisma.$queryRaw<[{ totalCost: number }]>`
                    SELECT COALESCE(SUM(si.quantity * COALESCE(pp.factor, 1) * p."costPrice"), 0)::numeric as "totalCost"
                    FROM "SaleItem" si
                    INNER JOIN "Sale" s ON si."saleId" = s.id
                    INNER JOIN "Product" p ON si."productId" = p.id
                    LEFT JOIN "ProductPresentation" pp ON si."productPresentationId" = pp.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${prevStart}
                      AND s."createdAt" <= ${prevEnd}
                `,
                // Previous Sales Commissions (Directas + Gerenciales)
                prisma.$queryRaw<[{ totalCommissions: number }]>`
                    SELECT 
                        COALESCE(SUM(
                            CASE 
                                WHEN s."commissionAmount" IS NOT NULL THEN s."commissionAmount"
                                WHEN s."commissionPercentage" IS NOT NULL AND s."commissionPercentage" > 0 THEN ((s."subTotal" - s."discount") * s."commissionPercentage" / 100)
                                ELSE 0 
                            END
                            +
                            COALESCE(s."managerCommissionAmount", 0)
                        ), 0)::numeric as "totalCommissions"
                    FROM "Sale" s
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${prevStart}
                      AND s."createdAt" <= ${prevEnd}
                `
            ]);

            // Math for Current Period
            const billedRevenue = Number(salesCurrent._sum.totalAmount || 0); // Facturado total con IVA
            const taxAmount = Number(salesCurrent._sum.taxAmount || 0); // IVA recaudado (Débito fiscal)
            const subTotalRevenue = Number(salesCurrent._sum.subTotal || 0); // Base imponible de ventas
            const salesCount = Number(salesCurrent._count.id || 0);
            const returns = Number(creditNotesCurrent._sum.totalAmount || 0);

            // Ingresos Netos reales = Base imponible menos devoluciones (excluye el IVA para cálculo financiero fiel)
            const netRevenue = Math.max(0, subTotalRevenue - returns);
            
            const costOfGoodsSold = Number(cogsCurrentResult[0]?.totalCost || 0);
            const grossProfit = netRevenue - costOfGoodsSold;
            const grossMarginPct = netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0;

            // Gastos Operativos y Comisiones de Venta
            const directExpenses = Number(expensesCurrent._sum?.amountInUSD || 0);
            const salesCommissions = Number(commissionsCurrentResult[0]?.totalCommissions || 0);
            const commissionedSalesCount = Number(commissionsCurrentResult[0]?.commissionedSalesCount || 0);
            const totalExpenses = directExpenses + salesCommissions; // Egresos operativos consolidados
            const expensesCount = Number(expensesCurrent._count?._all || 0);

            const inventoryPurchases = Number(purchasesCurrent._sum?.totalCost || 0);
            const purchasesCount = Number(purchasesCurrent._count?.id || 0);

            // Utilidad Neta Real = Utilidad Bruta - Gastos Operativos - Comisiones
            const netProfit = grossProfit - totalExpenses;
            const netMarginPct = netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0;

            const avgTicket = salesCount > 0 ? netRevenue / salesCount : 0;

            // Math for Previous Period
            const billedRevenuePrev = Number(salesPrev._sum.totalAmount || 0);
            const subTotalRevenuePrev = Number(salesPrev._sum.subTotal || 0);
            const taxAmountPrev = Number(salesPrev._sum.taxAmount || 0);
            const returnsPrev = Number(creditNotesPrev._sum.totalAmount || 0);
            const netRevenuePrev = Math.max(0, subTotalRevenuePrev - returnsPrev);
            const costOfGoodsSoldPrev = Number(cogsPrevResult[0]?.totalCost || 0);
            const grossProfitPrev = netRevenuePrev - costOfGoodsSoldPrev;
            const directExpensesPrev = Number(expensesPrev._sum?.amountInUSD || 0);
            const salesCommissionsPrev = Number(commissionsPrevResult[0]?.totalCommissions || 0);
            const totalExpensesPrev = directExpensesPrev + salesCommissionsPrev;
            const netProfitPrev = grossProfitPrev - totalExpensesPrev;

            // Variations
            const revenueVariation = calcPctChange(netRevenue, netRevenuePrev);
            const expensesVariation = calcPctChange(totalExpenses, totalExpensesPrev);
            const directExpensesVariation = calcPctChange(directExpenses, directExpensesPrev);
            const commissionsVariation = calcPctChange(salesCommissions, salesCommissionsPrev);
            const profitVariation = calcPctChange(netProfit, netProfitPrev);
            const taxVariation = calcPctChange(taxAmount, taxAmountPrev);

            // 1. Balance Fiscal SENIAT (Débito Fiscal vs Crédito Fiscal)
            const taxDebit = taxAmount;
            const taxCredit = Number(purchasesCurrent._sum.taxAmount || 0);
            const taxCreditPrev = Number(purchasesPrev._sum.taxAmount || 0);
            const taxBalance = taxDebit - taxCredit;
            const taxCreditVariation = calcPctChange(taxCredit, taxCreditPrev);

            // 2. Segregación Ventas Gravadas vs Exentas
            const rawTaxable = Number(taxBreakdownResult[0]?.taxableRevenue || 0);
            const rawExempt = Number(taxBreakdownResult[0]?.exemptRevenue || 0);
            const totalBaseTax = rawTaxable + rawExempt;
            const taxableRevenue = rawTaxable;
            const exemptRevenue = rawExempt;
            const taxablePct = totalBaseTax > 0 ? (rawTaxable / totalBaseTax) * 100 : 0;
            const exemptPct = totalBaseTax > 0 ? (rawExempt / totalBaseTax) * 100 : 0;

            // 3. Conciliación de Cobranza (Efectivo vs Por Cobrar / Cashea)
            const collectedRevenue = paymentsByMethodRaw.reduce((acc, p) => acc + Number(p.totalAmount || 0), 0);
            const receivableBalance = Number(receivablesCurrent._sum.remainingBalance || 0);
            const receivableSalesCount = Number(receivablesCurrent._count.id || 0);
            const totalCashFlowBase = collectedRevenue + receivableBalance;
            const collectionRatePct = totalCashFlowBase > 0 ? (collectedRevenue / totalCashFlowBase) * 100 : 100;
            const paymentsByMethod = paymentsByMethodRaw.map((p) => ({
                methodName: p.methodName,
                paymentType: p.paymentType,
                totalAmount: Number(p.totalAmount || 0),
                count: Number(p.count || 0)
            }));

            // 4. Punto de Equilibrio Operativo (Break-Even Point)
            // Considera TODOS los costos de operación: Gastos directos registrados + Comisiones por venta
            const grossMarginRatio = netRevenue > 0 ? (grossProfit / netRevenue) : 0;
            const breakEvenRevenue = (grossMarginRatio > 0 && totalExpenses > 0) ? (totalExpenses / grossMarginRatio) : 0;
            const breakEvenProgressPct = breakEvenRevenue > 0 ? (netRevenue / breakEvenRevenue) * 100 : (netRevenue > 0 ? 100 : 0);
            const safetyMarginRevenue = netRevenue - breakEvenRevenue;
            const safetyMarginPct = netRevenue > 0 ? (safetyMarginRevenue / netRevenue) * 100 : 0;

            return {
                status: 200,
                message: 'Overview financiero general calculado exitosamente',
                data: {
                    billedRevenue,
                    taxAmount,
                    taxVariation,
                    grossRevenue: billedRevenue,
                    subTotalRevenue,
                    returns,
                    netRevenue,
                    costOfGoodsSold,
                    grossProfit,
                    grossMarginPct,
                    totalExpenses, // Total de egresos operativos (Gastos + Comisiones)
                    directExpenses, // Gastos operativos directos registrados
                    directExpensesVariation,
                    salesCommissions, // Comisiones de venta devengadas en el período
                    commissionedSalesCount, // Cantidad de ventas que generaron comisión
                    commissionsVariation,
                    expensesCount,
                    inventoryPurchases,
                    purchasesCount,
                    netProfit,
                    netMarginPct,
                    salesCount,
                    avgTicket,
                    prevNetRevenue: netRevenuePrev,
                    prevTotalExpenses: totalExpensesPrev,
                    prevNetProfit: netProfitPrev,
                    revenueVariation,
                    expensesVariation,
                    profitVariation,

                    // Módulos ERP adicionales:
                    fiscal: {
                        taxDebit,
                        taxCredit,
                        taxBalance,
                        taxCreditVariation,
                        purchasesTaxSubtotal: Number(purchasesCurrent._sum.subTotal || 0)
                    },
                    taxBreakdown: {
                        taxableRevenue,
                        exemptRevenue,
                        taxablePct,
                        exemptPct
                    },
                    cashFlow: {
                        collectedRevenue,
                        receivableBalance,
                        receivableSalesCount,
                        collectionRatePct,
                        paymentsByMethod
                    },
                    breakEven: {
                        breakEvenRevenue,
                        breakEvenProgressPct,
                        safetyMarginRevenue,
                        safetyMarginPct,
                        isProfitable: safetyMarginRevenue >= 0
                    }
                }
            };

        } catch (error) {
            console.error('Error en FinancialReportService.getFinancialOverview:', error);
            return {
                status: 500,
                message: 'Error interno al calcular overview financiero',
                data: null
            };
        }
    }

    async getProductMarginReport(
        businessId: number,
        range?: DateRangeQuery,
        pagination?: { page?: number | string; limit?: number | string }
    ) {
        try {
            const { start, end } = resolveDateRange(range);
            const { page, limit, skip } = this.getPagination(pagination?.page, pagination?.limit);

            // Query items sold in period grouped by product (con conversión exacta de presentaciones/bultos a unidades base)
            const [productsRaw, totalCountResult, summaryResult] = await Promise.all([
                prisma.$queryRaw<any[]>`
                    SELECT
                        p.id as "productId",
                        p.name as "productName",
                        c.name as "categoryName",
                        SUM(si.quantity * COALESCE(pp.factor, 1))::numeric as "unitsSold",
                        SUM(si."subTotal")::numeric as "totalRevenue",
                        SUM(si.quantity * COALESCE(pp.factor, 1) * p."costPrice")::numeric as "totalCost",
                        p."profitMargin"::numeric as "configuredMargin",
                        COALESCE(
                            JSON_AGG(
                                DISTINCT JSONB_BUILD_OBJECT(
                                    'saleId', s.id,
                                    'receiptNumber', s."receiptNumber",
                                    'fiscalInvoiceNumber', s."fiscalInvoiceNumber"
                                )
                            ),
                            '[]'::json
                        ) as "invoices"
                    FROM "SaleItem" si
                    INNER JOIN "Sale" s ON si."saleId" = s.id
                    INNER JOIN "Product" p ON si."productId" = p.id
                    INNER JOIN "Category" c ON p."categoryId" = c.id
                    LEFT JOIN "ProductPresentation" pp ON si."productPresentationId" = pp.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${start}
                      AND s."createdAt" <= ${end}
                    GROUP BY p.id, c.name
                    ORDER BY "unitsSold" DESC
                    LIMIT ${limit} OFFSET ${skip}
                `,
                prisma.$queryRaw<[{ count: number }]>`
                    SELECT COUNT(DISTINCT p.id)::int as count
                    FROM "SaleItem" si
                    INNER JOIN "Sale" s ON si."saleId" = s.id
                    INNER JOIN "Product" p ON si."productId" = p.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${start}
                      AND s."createdAt" <= ${end}
                `,
                prisma.$queryRaw<[{ totalRevenue: number; totalCost: number; weightedConfiguredMargin: number }]>`
                    SELECT
                        COALESCE(SUM(si."subTotal"), 0)::numeric as "totalRevenue",
                        COALESCE(SUM(si.quantity * COALESCE(pp.factor, 1) * p."costPrice"), 0)::numeric as "totalCost",
                        COALESCE(SUM(si."subTotal" * p."profitMargin"), 0)::numeric as "weightedConfiguredMargin"
                    FROM "SaleItem" si
                    INNER JOIN "Sale" s ON si."saleId" = s.id
                    INNER JOIN "Product" p ON si."productId" = p.id
                    LEFT JOIN "ProductPresentation" pp ON si."productPresentationId" = pp.id
                    WHERE s."businessId" = ${businessId}
                      AND s.status = 'COMPLETED'
                      AND s."deletedAt" IS NULL
                      AND s."createdAt" >= ${start}
                      AND s."createdAt" <= ${end}
                `
            ]);

            const products = productsRaw.map((p) => {
                const totalRevenue = Number(p.totalRevenue || 0);
                const totalCost = Number(p.totalCost || 0);
                const realProfit = totalRevenue - totalCost;

                const configuredMargin = Number(p.configuredMargin || 0) * 100; // stored as e.g. 0.3000
                const realMargin = totalRevenue > 0 ? (realProfit / totalRevenue) * 100 : 0;

                const rawInvoices = Array.isArray(p.invoices) ? p.invoices : [];
                const invoices = rawInvoices
                    .map((inv: any) => ({
                        saleId: Number(inv.saleId),
                        receiptNumber: Number(inv.receiptNumber),
                        fiscalInvoiceNumber: inv.fiscalInvoiceNumber ? String(inv.fiscalInvoiceNumber) : null,
                    }))
                    .filter((inv: any) => Number.isFinite(inv.saleId) && Number.isFinite(inv.receiptNumber))
                    .sort((a: any, b: any) => a.receiptNumber - b.receiptNumber);

                return {
                    productId: Number(p.productId),
                    productName: p.productName,
                    categoryName: p.categoryName,
                    unitsSold: Number(p.unitsSold || 0),
                    totalRevenue,
                    totalCost,
                    realProfit,
                    configuredMargin: Math.round(configuredMargin * 100) / 100,
                    realMargin: Math.round(realMargin * 100) / 100,
                    invoices,
                };
            });

            const summaryStats = summaryResult[0];
            const summaryTotalRevenue = Number(summaryStats?.totalRevenue || 0);
            const summaryTotalCost = Number(summaryStats?.totalCost || 0);
            const summaryTotalProfit = summaryTotalRevenue - summaryTotalCost;
            
            const avgRealMargin = summaryTotalRevenue > 0 ? (summaryTotalProfit / summaryTotalRevenue) * 100 : 0;
            // Weighted configured margin percentage
            const avgConfiguredMargin = summaryTotalRevenue > 0 ? (Number(summaryStats?.weightedConfiguredMargin || 0) / summaryTotalRevenue) * 100 : 0;

            return {
                status: 200,
                message: 'Reporte de margen por producto calculado exitosamente',
                data: {
                    products,
                    pagination: {
                        page,
                        limit,
                        total: Number(totalCountResult[0]?.count || 0),
                        totalPages: Math.ceil(Number(totalCountResult[0]?.count || 0) / limit),
                        summary: {
                            totalRevenue: summaryTotalRevenue,
                            totalCost: summaryTotalCost,
                            totalProfit: summaryTotalProfit,
                            avgRealMargin: Math.round(avgRealMargin * 100) / 100,
                            avgConfiguredMargin: Math.round(avgConfiguredMargin * 100) / 100
                        }
                    }
                }
            };

        } catch (error) {
            console.error('Error en FinancialReportService.getProductMarginReport:', error);
            return {
                status: 500,
                message: 'Error interno al calcular reporte de márgenes por producto',
                data: {
                    products: [],
                    pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
                    summary: { totalRevenue: 0, totalCost: 0, totalProfit: 0, avgRealMargin: 0, avgConfiguredMargin: 0 }
                }
            };
        }
    }

    async generateFinancialPDF(businessId: number, range?: DateRangeQuery) {
        try {
            // Business info
            const business = await prisma.business.findUnique({
                where: { id: businessId },
                select: { name: true, logoUrl: true }
            });

            if (!business) {
                return { status: 404, message: 'Negocio no encontrado', data: null };
            }

            // Reuse existing service methods in parallel
            const [overviewResult, marginsResult] = await Promise.all([
                this.getFinancialOverview(businessId, range),
                this.getProductMarginReport(businessId, range, { page: 1, limit: 50 }),
            ]);

            if (overviewResult.status !== 200 || !overviewResult.data) {
                return { status: overviewResult.status, message: overviewResult.message, data: null };
            }
            if (marginsResult.status !== 200 || !marginsResult.data) {
                return { status: marginsResult.status, message: marginsResult.message, data: null };
            }

            // Date range labels
            const { start, end } = resolveDateRange(range);
            const fromLabel = range?.fromDate || start.toISOString().split('T')[0];
            const toLabel = range?.toDate || end.toISOString().split('T')[0];

            return {
                status: 200,
                message: 'Datos del PDF financiero generados exitosamente',
                data: {
                    businessName: business.name,
                    logoUrl: business.logoUrl ?? null,
                    dateRange: { from: fromLabel, to: toLabel },
                    overview: overviewResult.data,
                    products: marginsResult.data.products,
                }
            };

        } catch (error) {
            console.error('Error generando datos para PDF financiero:', error);
            return { status: 500, message: 'Error interno al generar PDF financiero', data: null };
        }
    }
}

