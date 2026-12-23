import { prisma } from '@/configs';

export interface AccountingConfig {
  enableAccountingSuite: boolean;
  enableFullStatements: boolean;
  enableTaxModule: boolean;
  enablePayrollModule: boolean;
  enableRiskAndProjections: boolean;
  initialCapital: number;
  isSpecialTaxpayer: boolean;
  enableIgtf: boolean;
  municipalTaxRate: number;
  islrEstimatedRate: number;
  ivssEmployerRate: number;
  cestaticketUsd: number;
  employeeSalaries: Record<string, number>;
}

export const DEFAULT_ACCOUNTING_CONFIG: AccountingConfig = {
  enableAccountingSuite: false,
  enableFullStatements: true,
  enableTaxModule: true,
  enablePayrollModule: false,
  enableRiskAndProjections: true,
  initialCapital: 0,
  isSpecialTaxpayer: false,
  enableIgtf: true,
  municipalTaxRate: 1.5,
  islrEstimatedRate: 15,
  ivssEmployerRate: 9,
  cestaticketUsd: 40,
  employeeSalaries: {},
};

const round2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

export function normalizeAccountingConfig(raw: any): AccountingConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ACCOUNTING_CONFIG };
  return {
    enableAccountingSuite: Boolean(raw.enableAccountingSuite),
    enableFullStatements: raw.enableFullStatements !== undefined ? Boolean(raw.enableFullStatements) : true,
    enableTaxModule: raw.enableTaxModule !== undefined ? Boolean(raw.enableTaxModule) : true,
    enablePayrollModule: Boolean(raw.enablePayrollModule),
    enableRiskAndProjections: raw.enableRiskAndProjections !== undefined ? Boolean(raw.enableRiskAndProjections) : true,
    initialCapital: Math.max(0, Number(raw.initialCapital) || 0),
    isSpecialTaxpayer: Boolean(raw.isSpecialTaxpayer),
    enableIgtf: raw.enableIgtf !== undefined ? Boolean(raw.enableIgtf) : true,
    municipalTaxRate: Math.max(0, Math.min(25, Number(raw.municipalTaxRate) || 1.5)),
    islrEstimatedRate: Math.max(0, Math.min(50, Number(raw.islrEstimatedRate) || 15)),
    ivssEmployerRate: Math.max(0, Math.min(20, Number(raw.ivssEmployerRate) || 9)),
    cestaticketUsd: Math.max(0, Number(raw.cestaticketUsd) || 40),
    employeeSalaries: raw.employeeSalaries && typeof raw.employeeSalaries === 'object' ? raw.employeeSalaries : {},
  };
}

export class AdvancedFinancialService {
  async getAdvancedReport(businessId: number, range: { start: Date; end: Date }) {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        name: true,
        document: true,
        currentExchangeRate: true,
        accountingConfig: true,
        enableManagerCommission: true,
        managerCommissionPercentage: true,
        managerMemberId: true,
      },
    });

    if (!business) {
      return { status: 404, message: 'Negocio no encontrado', data: null };
    }

    const config = normalizeAccountingConfig(business.accountingConfig);
    if (!config.enableAccountingSuite) {
      return {
        status: 200,
        message: 'Suite contable desactivada para esta empresa',
        data: { enabled: false, config },
      };
    }

    const { start, end } = range;
    const now = new Date();
    const daysInRange = Math.max(1, Math.ceil((end.getTime() - start.getTime() + 1) / 86_400_000));

    const [
      salesInPeriod,
      creditNotesInPeriod,
      purchasesInPeriod,
      expensesInPeriod,
      salePaymentsInPeriod,
      purchasePaymentsInPeriod,
      allCreditSales,
      allPurchasesUnpaid,
      stockLots,
      allExpensesTotal,
      allSalePaymentsTotal,
      allPurchasePaymentsTotal,
    ] = await Promise.all([
      prisma.sale.findMany({
        where: { businessId, status: 'COMPLETED', deletedAt: null, createdAt: { gte: start, lte: end } },
        select: {
          id: true,
          receiptNumber: true,
          createdAt: true,
          subTotal: true,
          taxAmount: true,
          totalAmount: true,
          conditions: true,
          memberId: true,
          client: { select: { name: true, ci: true } },
          items: {
            select: {
              quantity: true,
              product: { select: { costPrice: true } },
              productPresentation: { select: { factor: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.creditNote.findMany({
        where: { businessId, createdAt: { gte: start, lte: end }, sale: { status: { not: 'CANCELLED' } } },
        select: {
          id: true,
          totalAmount: true,
          createdAt: true,
          sale: { select: { taxAmount: true, totalAmount: true } },
        },
      }),
      prisma.purchase.findMany({
        where: { businessId, status: { not: 'CANCELLED' }, createdAt: { gte: start, lte: end } },
        select: {
          id: true,
          reference: true,
          createdAt: true,
          subTotal: true,
          taxAmount: true,
          totalCost: true,
          supplier: { select: { nameCompany: true, contactName: true, phone: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.expense.findMany({
        where: { businessId, deletedAt: null, expenseDate: { gte: start, lte: end } },
        select: {
          id: true,
          amountInUSD: true,
          expenseDate: true,
          category: { select: { id: true, name: true } },
        },
      }),
      prisma.salePayment.findMany({
        where: { voidedAt: null, sale: { businessId, status: 'COMPLETED', deletedAt: null }, date: { gte: start, lte: end } },
        select: {
          amount: true,
          date: true,
          paymentMethod: { select: { name: true } },
        },
      }),
      prisma.purchasePayment.findMany({
        where: { voidedAt: null, purchase: { businessId, status: { not: 'CANCELLED' } }, paymentDate: { gte: start, lte: end } },
        select: { amount: true },
      }),
      prisma.sale.findMany({
        where: { businessId, status: 'COMPLETED', deletedAt: null, conditions: 'CREDIT', paymentStatus: { not: 'PAID' } },
        select: {
          id: true,
          totalAmount: true,
          createdAt: true,
          payments: { where: { voidedAt: null }, select: { amount: true } },
        },
      }),
      prisma.purchase.findMany({
        where: { businessId, status: { not: 'CANCELLED' }, paymentStatus: { not: 'PAID' } },
        select: {
          id: true,
          totalCost: true,
          payments: { where: { voidedAt: null }, select: { amount: true } },
        },
      }),
      prisma.stockLot.findMany({
        where: { depot: { businessId }, quantity: { gt: 0 } },
        select: { productId: true, quantity: true, lotCost: true },
      }),
      prisma.expense.aggregate({
        where: { businessId, deletedAt: null },
        _sum: { amountInUSD: true },
      }),
      prisma.salePayment.aggregate({
        where: { voidedAt: null, sale: { businessId, status: 'COMPLETED', deletedAt: null } },
        _sum: { amount: true },
      }),
      prisma.purchasePayment.aggregate({
        where: { voidedAt: null, purchase: { businessId, status: { not: 'CANCELLED' } } },
        _sum: { amount: true },
      }),
    ]);

    const grossSales = salesInPeriod.reduce((s, x) => s + Number(x.totalAmount), 0);
    const netSalesExTax = salesInPeriod.reduce((s, x) => s + Number(x.subTotal), 0);
    const salesTax = salesInPeriod.reduce((s, x) => s + Number(x.taxAmount), 0);

    let cnTotal = 0;
    let cnTax = 0;
    for (const cn of creditNotesInPeriod) {
      const amt = Number(cn.totalAmount);
      cnTotal += amt;
      const saleTot = Number(cn.sale?.totalAmount || 0);
      const saleTax = Number(cn.sale?.taxAmount || 0);
      if (saleTot > 0 && saleTax > 0) {
        cnTax += amt * (saleTax / saleTot);
      }
    }
    const cnSub = Math.max(0, cnTotal - cnTax);

    const netRevenue = Math.max(0, netSalesExTax - cnSub);
    const cogs = salesInPeriod.reduce(
      (s, sale) =>
        s +
        sale.items.reduce((is, it) => {
          const qty = Number(it.quantity);
          const factor = Number(it.productPresentation?.factor || 1);
          const cost = Number(it.product?.costPrice || 0);
          return is + qty * factor * cost;
        }, 0),
      0
    );
    const grossProfit = netRevenue - cogs;
    const grossMarginPct = netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0;
    const totalExpenses = expensesInPeriod.reduce((s, e) => s + Number(e.amountInUSD), 0);

    const ivaDebit = Math.max(0, salesTax - cnTax);
    const ivaCredit = purchasesInPeriod.reduce((s, p) => s + Number(p.taxAmount), 0);
    const ivaNetPayable = round2(ivaDebit - ivaCredit);

    const igtfBaseUsd = salePaymentsInPeriod
      .filter((p) => {
        const nm = (p.paymentMethod?.name || '').toLowerCase();
        return nm.includes('dolar') || nm.includes('dólar') || nm.includes('usd') || nm.includes('zelle') || nm.includes('efectivo $');
      })
      .reduce((s, p) => s + Number(p.amount), 0);
    const igtfTax3Pct = config.enableTaxModule && config.enableIgtf ? round2(igtfBaseUsd * 0.03) : 0;
    const municipalTax = config.enableTaxModule ? round2(netRevenue * (config.municipalTaxRate / 100)) : 0;

    let payroll: any = null;
    let totalLaborExpense = 0;
    if (config.enablePayrollModule) {
      const members = await prisma.businessMember.findMany({
        where: { businessId, isActive: true },
        select: {
          id: true,
          commissionPercentage: true,
          user: { select: { name: true, ci: true } },
          role: { select: { name: true } },
        },
      });
      const periodRatio = Math.min(1, daysInRange / 30);
      const rows = members.map((m) => {
        const baseMonthly = Number(config.employeeSalaries[String(m.id)] || 0);
        const baseSalary = round2(baseMonthly * periodRatio);
        const cestaticket = round2(config.cestaticketUsd * periodRatio);
        const memberSales = salesInPeriod
          .filter((s) => s.memberId === m.id)
          .reduce((acc, s) => acc + Number(s.subTotal), 0);
        let commissions = round2(memberSales * (Number(m.commissionPercentage) / 100));
        if (business.enableManagerCommission && business.managerMemberId === m.id) {
          commissions = round2(netRevenue * (Number(business.managerCommissionPercentage) / 100));
        }
        const taxableBase = baseSalary + commissions;
        const ivssEmployee = round2(taxableBase * 0.04);
        const rpeEmployee = round2(taxableBase * 0.005);
        const faovEmployee = round2(taxableBase * 0.01);
        const netPay = round2(baseSalary + commissions + cestaticket - ivssEmployee - rpeEmployee - faovEmployee);

        const ivssEmployer = round2(taxableBase * (config.ivssEmployerRate / 100));
        const rpeEmployer = round2(taxableBase * 0.02);
        const faovEmployer = round2(taxableBase * 0.02);
        const incesEmployer = round2(taxableBase * 0.02);
        const employerContributions = round2(ivssEmployer + rpeEmployer + faovEmployer + incesEmployer);
        const laborProvision = round2((baseSalary + commissions) * 0.25);
        const totalCost = round2(baseSalary + commissions + cestaticket + employerContributions + laborProvision);
        totalLaborExpense += totalCost;

        return {
          memberId: m.id,
          name: m.user.name,
          ci: m.user.ci,
          role: m.role.name,
          baseSalary,
          commissions,
          cestaticket,
          ivssEmployee,
          rpeEmployee,
          faovEmployee,
          netPay,
          employerContributions,
          laborProvision,
          totalCost,
        };
      });

      payroll = {
        employees: rows,
        totals: {
          baseSalaries: round2(rows.reduce((s, r) => s + r.baseSalary, 0)),
          commissions: round2(rows.reduce((s, r) => s + r.commissions, 0)),
          cestaticket: round2(rows.reduce((s, r) => s + r.cestaticket, 0)),
          employeeDeductions: round2(rows.reduce((s, r) => s + r.ivssEmployee + r.rpeEmployee + r.faovEmployee, 0)),
          netPay: round2(rows.reduce((s, r) => s + r.netPay, 0)),
          employerContributions: round2(rows.reduce((s, r) => s + r.employerContributions, 0)),
          laborProvision: round2(rows.reduce((s, r) => s + r.laborProvision, 0)),
          totalRealLaborCost: round2(totalLaborExpense),
        },
      };
    }

    const preTaxProfit = grossProfit - totalExpenses - totalLaborExpense - municipalTax;
    const islrEstimated =
      config.enableTaxModule && preTaxProfit > 0 ? round2(preTaxProfit * (config.islrEstimatedRate / 100)) : 0;
    const netProfitAfterTax = round2(preTaxProfit - islrEstimated);

    const accountsReceivable = round2(
      allCreditSales.reduce((s, c) => {
        const paid = c.payments.reduce((pAcc, p) => pAcc + Number(p.amount), 0);
        return s + Math.max(0, Number(c.totalAmount) - paid);
      }, 0)
    );
    const accountsPayable = round2(
      allPurchasesUnpaid.reduce((s, p) => {
        const paid = p.payments.reduce((pAcc, pay) => pAcc + Number(pay.amount), 0);
        return s + Math.max(0, Number(p.totalCost) - paid);
      }, 0)
    );
    const inventoryAtCost = round2(
      stockLots.reduce((s, l) => s + Number(l.quantity) * Number(l.lotCost), 0)
    );
    const cashOnHandEstimate = round2(
      Math.max(
        0,
        config.initialCapital +
          Number(allSalePaymentsTotal._sum.amount || 0) -
          Number(allPurchasePaymentsTotal._sum.amount || 0) -
          Number(allExpensesTotal._sum.amountInUSD || 0)
      )
    );

    let statements: any = null;
    if (config.enableFullStatements) {
      const cashInflowsPeriod = salePaymentsInPeriod.reduce((s, p) => s + Number(p.amount), 0);
      const purchaseOutflowsPeriod = purchasePaymentsInPeriod.reduce((s, p) => s + Number(p.amount), 0);
      const cashOutflowsPeriod = purchaseOutflowsPeriod + totalExpenses;
      const netCashFlow = round2(cashInflowsPeriod - cashOutflowsPeriod);

      const taxesPayable = round2(Math.max(0, ivaNetPayable) + igtfTax3Pct + municipalTax + islrEstimated);
      const laborLiability = payroll ? payroll.totals.laborProvision : 0;
      const totalAssets = round2(cashOnHandEstimate + accountsReceivable + inventoryAtCost);
      const totalLiabilities = round2(accountsPayable + taxesPayable + laborLiability);
      const totalEquity = round2(totalAssets - totalLiabilities);

      const catMap = new Map<string, number>();
      for (const exp of expensesInPeriod) {
        const cname = exp.category?.name || 'Sin categoría';
        catMap.set(cname, (catMap.get(cname) || 0) + Number(exp.amountInUSD));
      }
      const expensesByCategory = Array.from(catMap.entries())
        .map(([category, amount]) => ({
          category,
          amount: round2(amount),
          pctOfSales: netRevenue > 0 ? round2((amount / netRevenue) * 100) : 0,
        }))
        .sort((a, b) => b.amount - a.amount);

      const fixedMonthlyCosts = round2(totalExpenses + totalLaborExpense + municipalTax);
      const marginRatio = grossMarginPct > 5 ? grossMarginPct / 100 : 0.25;
      const periodBreakEven = round2(fixedMonthlyCosts / marginRatio);
      const dailyBreakEven = round2(periodBreakEven / daysInRange);

      const todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      const todaySales = round2(
        salesInPeriod.filter((s) => s.createdAt >= todayStart).reduce((acc, s) => acc + Number(s.subTotal), 0)
      );

      statements = {
        incomeStatement: {
          grossSales: round2(grossSales),
          creditNotes: round2(cnTotal),
          netRevenue: round2(netRevenue),
          cogs: round2(cogs),
          grossProfit: round2(grossProfit),
          grossMarginPct: round2(grossMarginPct),
          operatingExpenses: round2(totalExpenses),
          laborCost: round2(totalLaborExpense),
          municipalTax,
          preTaxProfit: round2(preTaxProfit),
          islrEstimated,
          netProfitAfterTax,
        },
        balanceSheet: {
          assets: {
            cashAndBanks: cashOnHandEstimate,
            accountsReceivable,
            inventoryAtCost,
            totalAssets,
          },
          liabilities: {
            accountsPayable,
            taxesPayable,
            laborLiability,
            totalLiabilities,
          },
          equity: {
            initialCapital: round2(config.initialCapital),
            retainedAndPeriodEarnings: round2(totalEquity - config.initialCapital),
            totalEquity,
          },
        },
        cashFlow: {
          inflows: round2(cashInflowsPeriod),
          purchaseOutflows: round2(purchaseOutflowsPeriod),
          expenseOutflows: round2(totalExpenses),
          totalOutflows: round2(cashOutflowsPeriod),
          netCashFlow,
        },
        breakEven: {
          fixedCostsPeriod: fixedMonthlyCosts,
          grossMarginPctUsed: round2(marginRatio * 100),
          periodBreakEven,
          dailyBreakEven,
          todaySales,
          todayProgressPct: dailyBreakEven > 0 ? round2(Math.min(100, (todaySales / dailyBreakEven) * 100)) : 100,
          expensesByCategory,
        },
      };
    }

    let taxModule: any = null;
    if (config.enableTaxModule) {
      taxModule = {
        isSpecialTaxpayer: config.isSpecialTaxpayer,
        iva: {
          debitFiscal: round2(ivaDebit),
          creditFiscal: round2(ivaCredit),
          netPayable: ivaNetPayable,
          status: ivaNetPayable > 0 ? 'A_PAGAR' : 'EXCEDENTE_CREDITO',
        },
        igtf: {
          enabled: config.enableIgtf,
          ratePct: 3,
          baseUsd: round2(igtfBaseUsd),
          taxDueUsd: igtfTax3Pct,
        },
        municipal: {
          ratePct: config.municipalTaxRate,
          grossIncomeBase: round2(netRevenue),
          taxDueUsd: municipalTax,
        },
        islr: {
          estimatedRatePct: config.islrEstimatedRate,
          taxableBase: round2(Math.max(0, preTaxProfit)),
          estimatedDueUsd: islrEstimated,
        },
        salesBook: salesInPeriod.slice(0, 100).map((s) => ({
          date: s.createdAt.toISOString().slice(0, 10),
          receiptNumber: s.receiptNumber,
          clientName: s.client?.name || 'Contado',
          document: s.client?.ci || 'N/A',
          subTotal: round2(Number(s.subTotal)),
          taxAmount: round2(Number(s.taxAmount)),
          total: round2(Number(s.totalAmount)),
        })),
        purchasesBook: purchasesInPeriod.slice(0, 100).map((p) => ({
          date: p.createdAt.toISOString().slice(0, 10),
          reference: p.reference || `COMP-${p.id}`,
          supplierName: p.supplier?.nameCompany || 'Proveedor',
          rif: p.supplier?.phone || 'N/A',
          subTotal: round2(Number(p.subTotal)),
          taxAmount: round2(Number(p.taxAmount)),
          total: round2(Number(p.totalCost)),
        })),
      };
    }

    let riskAndProjections: any = null;
    if (config.enableRiskAndProjections) {
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);
      const sixtyDaysAgo = new Date(now.getTime() - 60 * 86_400_000);
      const [last30Sales, last60SoldProductIds] = await Promise.all([
        prisma.sale.findMany({
          where: { businessId, status: 'COMPLETED', deletedAt: null, createdAt: { gte: thirtyDaysAgo } },
          select: {
            subTotal: true,
            items: {
              select: {
                quantity: true,
                product: { select: { costPrice: true } },
                productPresentation: { select: { factor: true } },
              },
            },
          },
        }),
        prisma.saleItem.findMany({
          where: { sale: { businessId, status: 'COMPLETED', deletedAt: null, createdAt: { gte: sixtyDaysAgo } } },
          select: { productId: true },
          distinct: ['productId'],
        }),
      ]);

      const sales30 = last30Sales.reduce((s, x) => s + Number(x.subTotal), 0);
      const cogs30 = last30Sales.reduce(
        (s, x) =>
          s +
          x.items.reduce(
            (acc, it) => acc + Number(it.quantity) * Number(it.productPresentation?.factor || 1) * Number(it.product?.costPrice || 0),
            0
          ),
        0
      );
      const avgDailySales = sales30 / 30;
      const avgDailyProfit = (sales30 - cogs30) / 30;

      const overdueCxC = allCreditSales
        .filter((c) => now.getTime() - c.createdAt.getTime() > 15 * 86_400_000)
        .reduce((s, c) => {
          const paid = c.payments.reduce((pAcc, p) => pAcc + Number(p.amount), 0);
          return s + Math.max(0, Number(c.totalAmount) - paid);
        }, 0);
      const delinquencyPct = accountsReceivable > 0 ? (overdueCxC / accountsReceivable) * 100 : 0;

      const activeProductSet = new Set(last60SoldProductIds.map((x) => x.productId));
      const deadInvCost = stockLots
        .filter((l) => !activeProductSet.has(l.productId))
        .reduce((s, l) => s + Number(l.quantity) * Number(l.lotCost), 0);
      const deadInvPct = inventoryAtCost > 0 ? (deadInvCost / inventoryAtCost) * 100 : 0;

      const totalPayInPeriod = salePaymentsInPeriod.reduce((s, p) => s + Number(p.amount), 0);
      const bsPayments = salePaymentsInPeriod
        .filter((p) => {
          const nm = (p.paymentMethod?.name || '').toLowerCase();
          return nm.includes('bs') || nm.includes('bol') || nm.includes('pago móvil') || nm.includes('pago movil') || nm.includes('punto');
        })
        .reduce((s, p) => s + Number(p.amount), 0);
      const bsExposurePct = totalPayInPeriod > 0 ? (bsPayments / totalPayInPeriod) * 100 : 0;

      const liquidityRatio = accountsPayable > 0 ? cashOnHandEstimate / accountsPayable : 2;
      const liquidityScore = liquidityRatio >= 1.5 ? 15 : liquidityRatio >= 0.8 ? 50 : 85;
      const delinquencyScore = delinquencyPct <= 15 ? 20 : delinquencyPct <= 35 ? 55 : 85;
      const deadInvScore = deadInvPct <= 20 ? 20 : deadInvPct <= 45 ? 55 : 85;
      const currencyScore = bsExposurePct <= 40 ? 25 : bsExposurePct <= 70 ? 55 : 80;
      const level = (sc: number) => (sc >= 70 ? 'HIGH' : sc >= 40 ? 'MEDIUM' : 'LOW');

      riskAndProjections = {
        overallRiskScore: Math.round((liquidityScore + delinquencyScore + deadInvScore + currencyScore) / 4),
        indicators: [
          {
            key: 'liquidity',
            title: 'Riesgo de Liquidez',
            score: liquidityScore,
            level: level(liquidityScore),
            metricLabel: `Cobertura: ${round2(liquidityRatio)}x vs CxP`,
            recommendation:
              liquidityScore >= 70
                ? 'Tu efectivo disponible es menor a tus cuentas por pagar; prioriza cobranzas antes de comprar mercancía.'
                : 'Liquidez saludable para cubrir compromisos inmediatos.',
          },
          {
            key: 'delinquency',
            title: 'Morosidad en Cartera (CxC)',
            score: delinquencyScore,
            level: level(delinquencyScore),
            metricLabel: `${round2(delinquencyPct)}% vencido (>15 días)`,
            recommendation:
              delinquencyScore >= 40
                ? 'Envía recordatorios por WhatsApp a clientes con facturas >15 días y frena nuevos créditos a morosos.'
                : 'Cartera de créditos bajo control.',
          },
          {
            key: 'dead_stock',
            title: 'Inventario Sin Rotación (>60 días)',
            score: deadInvScore,
            level: level(deadInvScore),
            metricLabel: `${round2(deadInvPct)}% del capital ($${round2(deadInvCost)})`,
            recommendation:
              deadInvScore >= 40
                ? 'Crea promociones o combos de liquidación para liberar capital atrapado en mercancía lenta.'
                : 'Rotación de inventario eficiente.',
          },
          {
            key: 'currency',
            title: 'Exposición Cambiaria (Bolívares)',
            score: currencyScore,
            level: level(currencyScore),
            metricLabel: `${round2(bsExposurePct)}% cobrado en Bs.`,
            recommendation:
              currencyScore >= 40
                ? 'Convierte excedentes en Bs. a inventario o divisas el mismo día para proteger el margen.'
                : 'Exposición cambiaria equilibrada.',
          },
        ],
        projections: [30, 60, 90].map((days) => {
          const projSales = round2(avgDailySales * days);
          const projGrossProfit = round2(avgDailyProfit * days);
          const projReplenishment = round2(Math.max(0, projSales - projGrossProfit));
          const projTaxReserve = round2(projSales * ((config.municipalTaxRate + 2) / 100));
          return {
            horizonDays: days,
            projectedSales: projSales,
            projectedGrossProfit: projGrossProfit,
            recommendedInventoryReplenishment: projReplenishment,
            recommendedTaxReserve: projTaxReserve,
          };
        }),
      };
    }

    return {
      status: 200,
      message: 'Reporte financiero avanzado calculado',
      data: {
        enabled: true,
        config,
        statements,
        taxModule,
        payroll,
        riskAndProjections,
      },
    };
  }
}
