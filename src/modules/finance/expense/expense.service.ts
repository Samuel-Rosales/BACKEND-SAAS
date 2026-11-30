import { prisma } from '@/configs';
import { CreateExpenseInterface, UpdateExpenseInterface, QueryExpenseInterface } from './interfaces';
import { resolveBusinessExchangeRate } from '@/utils/resolve-exchange-rate';
import { Currency } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';

export class ExpenseService {
  private getVetDayKey(date: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }

  private parseExpenseDate(raw?: string | Date | null): Date {
    if (!raw) return new Date();
    if (raw instanceof Date) return raw;
    const trimmed = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return new Date(`${trimmed}T12:00:00-04:00`);
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  private parseVetDayBoundary(raw: string | Date, endOfDay: boolean): Date {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    const dayKey = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? trimmed
      : this.getVetDayKey(new Date(raw));
    const suffix = endOfDay ? 'T23:59:59.999-04:00' : 'T00:00:00.000-04:00';
    return new Date(`${dayKey}${suffix}`);
  }

  private getVetCurrentMonthBounds(now = new Date()): {
    vetTodayKey: string;
    startOfMonth: Date;
    endOfMonth: Date;
  } {
    const vetTodayKey = this.getVetDayKey(now);
    const [yearStr, monthStr] = vetTodayKey.split('-');
    const lastDay = new Date(Date.UTC(Number(yearStr), Number(monthStr), 0)).getUTCDate();
    const lastDayStr = String(lastDay).padStart(2, '0');
    return {
      vetTodayKey,
      startOfMonth: new Date(`${yearStr}-${monthStr}-01T00:00:00.000-04:00`),
      endOfMonth: new Date(`${yearStr}-${monthStr}-${lastDayStr}T23:59:59.999-04:00`),
    };
  }

  async create(businessId: number, memberId: number, data: CreateExpenseInterface) {
    try {
      const category = await prisma.expenseCategory.findFirst({
        where: { id: data.categoryId, businessId, isActive: true },
      });

      if (!category) {
        return {
          status: 404,
          message: 'Categoría de gasto no encontrada o inactiva',
          data: null,
        };
      }

      const expenseDate = this.parseExpenseDate(data.expenseDate);

      let activeExchangeRate = null;
      try {
        activeExchangeRate = await resolveBusinessExchangeRate(businessId, prisma, expenseDate);
      } catch (e: any) {
        console.warn(`[ExpenseService] Negocio ${businessId} sin tasa de cambio para fecha ${expenseDate.toISOString()}.`);
      }

      // Si no hay tasa histórica para la estrategia configurada, buscar la tasa registrada en o antes de expenseDate como respaldo
      if (!activeExchangeRate) {
        const endOfDay = this.parseVetDayBoundary(this.getVetDayKey(expenseDate), true);
        activeExchangeRate = await prisma.exchangeRate.findFirst({
          where: {
            OR: [
              { businessId },
              { businessId: null },
            ],
            createdAt: { lte: endOfDay },
          },
          orderBy: { createdAt: 'desc' },
        });

        if (!activeExchangeRate) {
          activeExchangeRate = await prisma.exchangeRate.findFirst({
            where: {
              OR: [
                { businessId },
                { businessId: null },
              ],
            },
            orderBy: { createdAt: 'desc' },
          });
        }
      }

      const currency: Currency = data.currency || Currency.USD;
      const amountDecimal = new Decimal(data.amount);

      let amountInUSD: Decimal;
      if (currency === Currency.VES) {
        if (!activeExchangeRate) {
          return {
            status: 400,
            message: 'Para registrar gastos en Bolívares (VES) se requiere una tasa de cambio configurada en el negocio.',
            data: null,
          };
        }
        const rateDecimal = new Decimal(activeExchangeRate.rate);
        amountInUSD = amountDecimal.div(rateDecimal);
      } else {
        amountInUSD = amountDecimal;
      }

      const expense = await prisma.expense.create({
        data: {
          businessId,
          categoryId: data.categoryId,
          memberId,
          exchangeRateId: activeExchangeRate ? activeExchangeRate.id : null,
          title: data.title.trim(),
          description: data.description?.trim() || null,
          amount: amountDecimal,
          currency,
          amountInUSD,
          expenseDate,
          beneficiary: data.beneficiary?.trim() || null,
          reference: data.reference?.trim() || null,
        },
        include: {
          category: { select: { id: true, name: true, color: true } },
          member: { select: { id: true, user: { select: { id: true, name: true } } } },
          exchangeRate: { select: { id: true, rate: true } },
        },
      });

      return {
        status: 201,
        message: 'Gasto registrado exitosamente',
        data: expense,
      };
    } catch (error) {
      console.error('Error in ExpenseService.create:', error);
      return {
        status: 500,
        message: 'Error interno al registrar el gasto',
        data: null,
      };
    }
  }

  async findAll(businessId: number, query: QueryExpenseInterface) {
    try {
      const page = Math.max(1, Number(query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
      const skip = (page - 1) * limit;

      const whereClause: any = {
        businessId,
        deletedAt: null,
      };

      if (query.categoryId) {
        whereClause.categoryId = Number(query.categoryId);
      }

      if (query.currency) {
        if (query.currency !== Currency.USD && query.currency !== Currency.VES) {
          return { status: 400, message: 'La moneda debe ser USD o VES', data: null };
        }
        whereClause.currency = query.currency;
      }

      if (query.fromDate || query.toDate) {
        whereClause.expenseDate = {};
        if (query.fromDate) {
          whereClause.expenseDate.gte = this.parseVetDayBoundary(query.fromDate, false);
        }
        if (query.toDate) {
          whereClause.expenseDate.lte = this.parseVetDayBoundary(query.toDate, true);
        }
      }

      if (query.search && query.search.trim()) {
        const searchTerm = query.search.trim();
        whereClause.OR = [
          { title: { contains: searchTerm, mode: 'insensitive' } },
          { description: { contains: searchTerm, mode: 'insensitive' } },
        ];
      }

      const [totalRecords, expenses] = await Promise.all([
        prisma.expense.count({ where: whereClause }),
        prisma.expense.findMany({
          where: whereClause,
          include: {
            category: { select: { id: true, name: true, color: true } },
            member: { select: { id: true, user: { select: { id: true, name: true } } } },
            exchangeRate: { select: { id: true, rate: true } },
          },
          orderBy: { expenseDate: 'desc' },
          skip,
          take: limit,
        }),
      ]);

      const totalPages = Math.ceil(totalRecords / limit);

      return {
        status: 200,
        message: 'Gastos obtenidos exitosamente',
        data: {
          expenses,
          pagination: {
            totalRecords,
            totalPages,
            currentPage: page,
            limit,
          },
        },
      };
    } catch (error) {
      console.error('Error in ExpenseService.findAll:', error);
      return {
        status: 500,
        message: 'Error interno al listar los gastos',
        data: null,
      };
    }
  }

  async findOne(businessId: number, id: number) {
    try {
      const expense = await prisma.expense.findFirst({
        where: { id, businessId, deletedAt: null },
        include: {
          category: { select: { id: true, name: true, color: true } },
          member: { select: { id: true, user: { select: { id: true, name: true } } } },
          exchangeRate: { select: { id: true, rate: true } },
        },
      });

      if (!expense) {
        return {
          status: 404,
          message: 'Gasto no encontrado',
          data: null,
        };
      }

      return {
        status: 200,
        message: 'Gasto obtenido',
        data: expense,
      };
    } catch (error) {
      console.error('Error in ExpenseService.findOne:', error);
      return {
        status: 500,
        message: 'Error interno al obtener el gasto',
        data: null,
      };
    }
  }

  async update(businessId: number, id: number, data: UpdateExpenseInterface) {
    try {
      const existing = await prisma.expense.findFirst({
        where: { id, businessId, deletedAt: null },
        include: { exchangeRate: true },
      });

      if (!existing) {
        return {
          status: 404,
          message: 'Gasto no encontrado',
          data: null,
        };
      }

      if (data.categoryId && data.categoryId !== existing.categoryId) {
        const cat = await prisma.expenseCategory.findFirst({
          where: { id: data.categoryId, businessId, isActive: true },
        });
        if (!cat) {
          return {
            status: 400,
            message: 'La categoría seleccionada no existe o está inactiva',
            data: null,
          };
        }
      }

      const newCurrency = data.currency || existing.currency;
      const newAmount = data.amount !== undefined ? new Decimal(data.amount) : existing.amount;
      const newExpenseDate = data.expenseDate ? this.parseExpenseDate(data.expenseDate) : existing.expenseDate;

      let newExchangeRateId = existing.exchangeRateId;
      let newAmountInUSD = existing.amountInUSD;

      const dateChanged = data.expenseDate !== undefined && newExpenseDate.getTime() !== existing.expenseDate.getTime();
      const amountChanged = data.amount !== undefined && !newAmount.equals(existing.amount);
      const currencyChanged = data.currency !== undefined && newCurrency !== existing.currency;

      if (dateChanged || amountChanged || currencyChanged) {
        let historicalRate = null;
        try {
          historicalRate = await resolveBusinessExchangeRate(businessId, prisma, newExpenseDate);
        } catch (e) {}

        if (!historicalRate) {
          const endOfDay = this.parseVetDayBoundary(this.getVetDayKey(newExpenseDate), true);
          historicalRate = await prisma.exchangeRate.findFirst({
            where: {
              OR: [{ businessId }, { businessId: null }],
              createdAt: { lte: endOfDay },
            },
            orderBy: { createdAt: 'desc' },
          });
          if (!historicalRate) {
            historicalRate = await prisma.exchangeRate.findFirst({
              where: { OR: [{ businessId }, { businessId: null }] },
              orderBy: { createdAt: 'desc' },
            });
          }
        }

        if (historicalRate) {
          newExchangeRateId = historicalRate.id;
        }

        if (newCurrency === Currency.VES) {
          const rateValue = historicalRate?.rate || existing.exchangeRate?.rate;
          if (!rateValue) {
            return {
              status: 400,
              message: 'No se encontró una tasa de cambio para convertir el gasto en VES',
              data: null,
            };
          }
          newAmountInUSD = newAmount.div(new Decimal(rateValue));
        } else {
          newAmountInUSD = newAmount;
        }
      }

      const updated = await prisma.expense.update({
        where: { id },
        data: {
          categoryId: data.categoryId !== undefined ? data.categoryId : undefined,
          title: data.title !== undefined ? data.title.trim() : undefined,
          description: data.description !== undefined ? data.description.trim() || null : undefined,
          amount: newAmount,
          currency: newCurrency,
          amountInUSD: newAmountInUSD,
          exchangeRateId: newExchangeRateId,
          expenseDate: data.expenseDate ? newExpenseDate : undefined,
          beneficiary: data.beneficiary !== undefined ? data.beneficiary.trim() || null : undefined,
          reference: data.reference !== undefined ? data.reference.trim() || null : undefined,
        },
        include: {
          category: { select: { id: true, name: true, color: true } },
          member: { select: { id: true, user: { select: { id: true, name: true } } } },
          exchangeRate: { select: { id: true, rate: true } },
        },
      });

      return {
        status: 200,
        message: 'Gasto actualizado exitosamente',
        data: updated,
      };
    } catch (error) {
      console.error('Error in ExpenseService.update:', error);
      return {
        status: 500,
        message: 'Error interno al actualizar el gasto',
        data: null,
      };
    }
  }

  async remove(businessId: number, id: number) {
    try {
      const existing = await prisma.expense.findFirst({
        where: { id, businessId, deletedAt: null },
      });

      if (!existing) {
        return {
          status: 404,
          message: 'Gasto no encontrado',
          data: null,
        };
      }

      await prisma.expense.update({
        where: { id },
        data: { deletedAt: new Date() },
      });

      return {
        status: 200,
        message: 'Gasto eliminado exitosamente',
        data: null,
      };
    } catch (error) {
      console.error('Error in ExpenseService.remove:', error);
      return {
        status: 500,
        message: 'Error interno al eliminar el gasto',
        data: null,
      };
    }
  }

  async getSummary(businessId: number, fromDate?: string, toDate?: string) {
    try {
      const { vetTodayKey, startOfMonth, endOfMonth } = this.getVetCurrentMonthBounds();

      const startOfToday = this.parseVetDayBoundary(vetTodayKey, false);
      const endOfToday = this.parseVetDayBoundary(vetTodayKey, true);

      const queryStart = fromDate ? this.parseVetDayBoundary(fromDate, false) : startOfMonth;
      const queryEnd = toDate ? this.parseVetDayBoundary(toDate, true) : endOfMonth;

      // Obtener todos los gastos no eliminados del rango
      const expenses = await prisma.expense.findMany({
        where: {
          businessId,
          deletedAt: null,
          expenseDate: { gte: queryStart, lte: queryEnd },
        },
        include: {
          category: { select: { id: true, name: true, color: true } },
          exchangeRate: { select: { rate: true } },
        },
      });

      // Gastos de hoy
      const todayExpenses = await prisma.expense.findMany({
        where: {
          businessId,
          deletedAt: null,
          expenseDate: { gte: startOfToday, lte: endOfToday },
        },
      });

      let totalUSD = 0;
      let totalVES = 0;
      let totalInUSD = 0;

      const categoryMap = new Map<number, { name: string; color: string; totalUSD: number; count: number }>();

      for (const exp of expenses) {
        const usdValue = Number(exp.amountInUSD);
        totalInUSD += usdValue;

        if (exp.currency === Currency.USD) {
          totalUSD += Number(exp.amount);
        } else if (exp.currency === Currency.VES) {
          totalVES += Number(exp.amount);
        }

        const catId = exp.categoryId;
        const currentCat = categoryMap.get(catId) || {
          name: exp.category.name,
          color: exp.category.color || '#6B7280',
          totalUSD: 0,
          count: 0,
        };
        currentCat.totalUSD += usdValue;
        currentCat.count += 1;
        categoryMap.set(catId, currentCat);
      }

      let todayTotalInUSD = 0;
      for (const t of todayExpenses) {
        todayTotalInUSD += Number(t.amountInUSD);
      }

      // Convertir categorías a array y ordenar de mayor a menor gasto
      const categoriesBreakdown = Array.from(categoryMap.values()).sort(
        (a, b) => b.totalUSD - a.totalUSD
      );

      const topCategory = categoriesBreakdown.length > 0 ? categoriesBreakdown[0] : null;

      return {
        status: 200,
        message: 'Resumen de gastos obtenido',
        data: {
          totalInUSD,
          totalUSD,
          totalVES,
          todayTotalInUSD,
          todayExpensesCount: todayExpenses.length,
          totalExpensesCount: expenses.length,
          topCategory,
          categoriesBreakdown,
        },
      };
    } catch (error) {
      console.error('Error in ExpenseService.getSummary:', error);
      return {
        status: 500,
        message: 'Error interno al obtener el resumen de gastos',
        data: null,
      };
    }
  }

  async getReport(
    businessId: number,
    query: { fromDate?: string; toDate?: string; categoryId?: number; currency?: Currency }
  ) {
    try {
      const { startOfMonth: defaultStart, endOfMonth: defaultEnd } = this.getVetCurrentMonthBounds();

      const queryStart = query.fromDate ? this.parseVetDayBoundary(query.fromDate, false) : defaultStart;
      const queryEnd = query.toDate ? this.parseVetDayBoundary(query.toDate, true) : defaultEnd;

      const whereClause: any = {
        businessId,
        deletedAt: null,
        expenseDate: { gte: queryStart, lte: queryEnd },
      };

      if (query.categoryId) {
        whereClause.categoryId = Number(query.categoryId);
      }

      if (query.currency) {
        whereClause.currency = query.currency;
      }

      const expenses = await prisma.expense.findMany({
        where: whereClause,
        include: {
          category: { select: { id: true, name: true, color: true } },
          member: { select: { id: true, user: { select: { id: true, name: true } } } },
          exchangeRate: { select: { id: true, rate: true } },
        },
        orderBy: { expenseDate: 'desc' },
      });

      let totalUSD = 0;
      let totalVES = 0;
      let totalInUSD = 0;

      const categoryMap = new Map<number, { id: number; name: string; color: string; totalInUSD: number; totalUSD: number; totalVES: number; count: number }>();
      const dailyMap = new Map<string, { date: string; totalInUSD: number; count: number }>();

      for (const exp of expenses) {
        const usdVal = Number(exp.amountInUSD);
        totalInUSD += usdVal;

        if (exp.currency === Currency.USD) {
          totalUSD += Number(exp.amount);
        } else if (exp.currency === Currency.VES) {
          totalVES += Number(exp.amount);
        }

        const catId = exp.categoryId;
        const currentCat = categoryMap.get(catId) || {
          id: catId,
          name: exp.category.name,
          color: exp.category.color || '#6B7280',
          totalInUSD: 0,
          totalUSD: 0,
          totalVES: 0,
          count: 0,
        };
        currentCat.totalInUSD += usdVal;
        if (exp.currency === Currency.USD) currentCat.totalUSD += Number(exp.amount);
        if (exp.currency === Currency.VES) currentCat.totalVES += Number(exp.amount);
        currentCat.count += 1;
        categoryMap.set(catId, currentCat);

        const dayKey = this.getVetDayKey(exp.expenseDate);
        const currentDay = dailyMap.get(dayKey) || { date: dayKey, totalInUSD: 0, count: 0 };
        currentDay.totalInUSD += usdVal;
        currentDay.count += 1;
        dailyMap.set(dayKey, currentDay);
      }

      const diffTime = Math.abs(queryEnd.getTime() - queryStart.getTime());
      const daysInPeriod = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
      const dailyAverage = totalInUSD / daysInPeriod;

      const categoriesBreakdown = Array.from(categoryMap.values())
        .map((cat) => ({
          ...cat,
          percentage: totalInUSD > 0 ? (cat.totalInUSD / totalInUSD) * 100 : 0,
        }))
        .sort((a, b) => b.totalInUSD - a.totalInUSD);

      const topCategory = categoriesBreakdown.length > 0 ? categoriesBreakdown[0] : null;

      const dailyTrend = Array.from(dailyMap.values()).sort(
        (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
      );

      return {
        status: 200,
        message: 'Reporte de gastos generado exitosamente',
        data: {
          period: {
            fromDate: this.getVetDayKey(queryStart),
            toDate: this.getVetDayKey(queryEnd),
            daysInPeriod,
          },
          periodTotals: {
            totalInUSD,
            totalUSD,
            totalVES,
            dailyAverage,
            totalCount: expenses.length,
          },
          topCategory,
          categoriesBreakdown,
          dailyTrend,
          expenses,
        },
      };
    } catch (error) {
      console.error('Error in ExpenseService.getReport:', error);
      return {
        status: 500,
        message: 'Error interno al generar el reporte de gastos',
        data: null,
      };
    }
  }
}
