import { prisma } from '@/configs';
import { CreateCashRegisterInterface, CloseCashRegisterInterface } from './interfaces';
import { CashStatus, CashCountType, PaymentStatus, Currency, SaleStatus } from '@prisma/client';
import { BusinessError } from '@/utils/catch-errors.util'; // Asumo que tienes esto
import { Decimal } from '@prisma/client/runtime/client';

export class CashRegisterService {

    /**
     * Calcula los totales reales de una caja registradora,
     * excluyendo ventas anuladas y deduciendo reembolsos de notas de crédito.
     */
    private async calculateRegisterTotals(registerId: number) {
        // Obtenemos los pagos de ventas NO anuladas
        const validPayments = await prisma.salePayment.findMany({
            where: {
                cashRegisterId: registerId,
                voidedAt: null,
                sale: { status: { not: SaleStatus.CANCELLED } }
            },
            select: { paymentMethodId: true, amount: true }
        });

        // Obtenemos reembolsos registrados contra esta caja
        const refunds = await prisma.creditNotePayment.findMany({
            where: { cashRegisterId: registerId },
            select: { paymentMethodId: true, amount: true }
        });

        const totalsByMethod = new Map<number, Decimal>();
        const countsByMethod = new Map<number, number>();

        for (const p of validPayments) {
            const current = totalsByMethod.get(p.paymentMethodId) || new Decimal(0);
            totalsByMethod.set(p.paymentMethodId, current.add(new Decimal(p.amount)));
            countsByMethod.set(p.paymentMethodId, (countsByMethod.get(p.paymentMethodId) || 0) + 1);
        }

        for (const r of refunds) {
            const current = totalsByMethod.get(r.paymentMethodId) || new Decimal(0);
            totalsByMethod.set(r.paymentMethodId, current.sub(new Decimal(r.amount)));
        }

        const methodIds = Array.from(totalsByMethod.keys());
        const methods = await prisma.paymentMethod.findMany({
            where: { id: { in: methodIds } }
        });

        const systemSummary = methodIds.map(mId => {
            const method = methods.find(m => m.id === mId);
            const netTotal = totalsByMethod.get(mId) || new Decimal(0);
            return {
                method: method?.name,
                type: method?.type,
                currency: method?.currency,
                total: netTotal.toNumber(),
                count: countsByMethod.get(mId) || 0
            };
        });

        const paymentsSum = validPayments.reduce((sum, p) => sum.add(new Decimal(p.amount)), new Decimal(0));
        const refundsSum = refunds.reduce((sum, r) => sum.add(new Decimal(r.amount)), new Decimal(0));
        const netCashAmount = paymentsSum.sub(refundsSum);

        return {
            validPaymentsCount: validPayments.length,
            systemSummary,
            netCashAmount
        };
    }

    // 1. ABRIR CAJA (Con Transacción)
    async open(businessId: number, memberShipId: number, data: CreateCashRegisterInterface) {

        // Verificar miembro y negocio (Validaciones básicas)
        const member = await prisma.businessMember.findFirst({
            where: { id: memberShipId, businessId, isActive: true }
        });

        if (!member) return { status: 404, message: 'Miembro no válido', data: null };

        // A. REGLA DE NEGOCIO: Un miembro no puede tener dos cajas abiertas
        const existingRegister = await prisma.cashRegister.findFirst({
            where: { memberId: memberShipId, status: CashStatus.OPEN }
        });

        if (existingRegister) {
            return { status: 409, message: 'Ya tienes una caja abierta. Debes cerrarla primero.', data: null };
        }

        // B. CREACIÓN ATÓMICA (Caja + Billetes Iniciales)
        try {
            const result = await prisma.$transaction(async (tx) => {
                const register = await tx.cashRegister.create({
                    data: {
                        businessId,
                        memberId: memberShipId,
                        status: CashStatus.OPEN,
                        initialAmount: data.initialAmount || 0,
                        openTime: new Date(),

                        // Si mandan detalle de billetes (Apertura detallada)
                        counts: data.denominations && data.denominations.length > 0 ? {
                            create: data.denominations.map(c => ({
                                denomination: c.denomination,
                                quantity: c.quantity,
                                currency: c.currency,
                                exchangeRateId: c.exchangeRateId,
                                type: CashCountType.INITIAL
                            }))
                        } : undefined
                    },
                    include: { member: { include: { user: { select: { name: true } } } } }
                });
                return register;
            });

            return { status: 201, message: 'Caja abierta exitosamente', data: result };

        } catch (error) {
            console.error('Error open register:', error);
            return { status: 500, message: 'Error interno al abrir caja', data: null };
        }
    }

    // 2. LISTAR CAJAS (Histórico)
    async findAll(businessId: number, filterDate?: string, filterStatus?: 'OPEN' | 'CLOSED' | 'ALL', memberId?: number) {
        try {
            // Build where clause based on filters
            const whereClause: any = { businessId };

            // Apply member filter if provided (for cashier mode or admin filtering)
            if (memberId) {
                whereClause.memberId = memberId;
            }

            // Apply status filter if provided and not 'ALL'
            if (filterStatus && filterStatus !== 'ALL') {
                whereClause.status = filterStatus;
            }

            // Apply date filter if provided
            let dateStart: Date | undefined;
            let dateEnd: Date | undefined;
            if (filterDate) {
                dateStart = new Date(filterDate);
                dateStart.setHours(0, 0, 0, 0);
                dateEnd = new Date(filterDate);
                dateEnd.setHours(23, 59, 59, 999);

                whereClause.openTime = {
                    gte: dateStart,
                    lte: dateEnd
                };
            }

            const registers = await prisma.cashRegister.findMany({
                where: whereClause,
                include: {
                    member: { include: { user: { select: { name: true } } } },
                    _count: { select: { payments: true } }, // Contamos cuántos pagos recibió
                },
                orderBy: { openTime: 'desc' },
                take: 50 // Paginación recomendada
            });

            // Para cada caja, calculamos el resumen del sistema (totales por método de pago sin ventas anuladas)
            const registersWithSummary = await Promise.all(
                registers.map(async (register) => {
                    const { validPaymentsCount, systemSummary } = await this.calculateRegisterTotals(register.id);

                    return {
                        ...register,
                        _count: { payments: validPaymentsCount },
                        systemSummary
                    };
                })
            );

            // === CALCULAR TOTALES DEL DÍA FILTRADO ===
            // Si hay filtro de fecha, usar ese día, sino usar hoy
            const targetDate = filterDate ? new Date(filterDate) : new Date();
            targetDate.setHours(0, 0, 0, 0);
            const nextDay = new Date(targetDate);
            nextDay.setDate(nextDay.getDate() + 1);

            // Filtrar cajas del día objetivo
            const dayRegisters = registersWithSummary.filter(register => {
                const openDate = new Date(register.openTime);
                return openDate >= targetDate && openDate < nextDay;
            });

            // Calcular totales por moneda
            let totalUSD = 0;
            let totalVES = 0;
            let totalCOP = 0;
            let totalPayments = 0;

            dayRegisters.forEach(register => {
                // Sumar conteo de pagos
                if (register._count?.payments) {
                    totalPayments += register._count.payments;
                }

                // Sumar por moneda
                register.systemSummary?.forEach(item => {
                    const c = (item.currency || '').toUpperCase();
                    if (c === 'USD') {
                        totalUSD += Number(item.total || 0);
                    } else if (c === 'VES') {
                        totalVES += Number(item.total || 0);
                    } else if (c === 'COP') {
                        totalCOP += Number(item.total || 0);
                    }
                });
            });

            return {
                status: 200,
                message: 'Histórico obtenido',
                data: {
                    registers: registersWithSummary,
                    dailyTotals: {
                        totalUSD,
                        totalVES,
                        totalCOP,
                        totalPayments,
                        registersCount: dayRegisters.length
                    }
                }
            };
        } catch (error) {
            console.error('Error in findAll:', error);
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    // 3. OBTENER MI CAJA ACTUAL (Dashboard del Cajero)
    async findMyOpenRegister(businessId: number, memberId: number) {
        try {
            const register = await prisma.cashRegister.findFirst({
                where: { businessId, memberId, status: CashStatus.OPEN },
                include: {
                    member: { include: { user: { select: { name: true } } } }
                }
            });

            if (!register) return { status: 404, message: 'No tienes caja abierta', data: null };

            // Calculamos cuánto dinero debería haber según los pagos de ventas NO anuladas
            const { systemSummary: systemTotals } = await this.calculateRegisterTotals(register.id);

            return {
                status: 200,
                message: 'Estado de caja obtenido',
                data: {
                    ...register,
                    systemSummary: systemTotals // El frontend usa esto para comparar contra lo físico
                }
            };

        } catch (error) {
            return { status: 500, message: 'Error interno', data: null };
        }
    }

    // 3.5. OBTENER CAJA POR ID (Detalle)
    async findOne(businessId: number, id: number) {
        try {
            const register = await prisma.cashRegister.findFirst({
                where: { id, businessId },
                include: {
                    member: { include: { user: { select: { name: true } } } },
                    counts: true // Incluimos los conteos de billetes
                }
            });

            if (!register) return { status: 404, message: 'Caja no encontrada', data: null };

            // === CALCULO DE TOTALES REGISTRADOS POR EL SISTEMA (VENTAS ACTIVAS) ===
            const { systemSummary: systemTotals } = await this.calculateRegisterTotals(register.id);

            // === OBTENER TODAS LAS TRANSACCIONES INDIVIDUALES (EXCLUYENDO VENTAS ANULADAS) ===
            const transactions = await prisma.salePayment.findMany({
                where: {
                    cashRegisterId: register.id,
                    voidedAt: null,
                    sale: { status: { not: SaleStatus.CANCELLED } }
                },
                include: {
                    paymentMethod: true,
                    sale: {
                        include: {
                            client: {
                                select: { name: true, ci: true }
                            }
                        }
                    },
                    exchangeRate: {
                        select: { rate: true }
                    }
                },
                orderBy: { date: 'desc' }
            });

            // === CALCULO DE CONCILIACIÓN DUAL (FISCAL SENIAT vs NOTA DE ENTREGA) ===
            let fiscalTotalUSD = 0;
            let fiscalTotalVES = 0;
            let fiscalTotalCOP = 0;
            let nonFiscalTotalUSD = 0;
            let nonFiscalTotalVES = 0;
            let nonFiscalTotalCOP = 0;

            transactions.forEach(t => {
                const isFiscal = (t.sale as any)?.fiscalStatus === 'PRINTED';
                const amt = Number(t.amount || 0);
                const curr = (t.paymentMethod?.currency || 'USD').toUpperCase();
                if (isFiscal) {
                    if (curr === 'USD') fiscalTotalUSD += amt;
                    else if (curr === 'COP') fiscalTotalCOP += amt;
                    else fiscalTotalVES += amt;
                } else {
                    if (curr === 'USD') nonFiscalTotalUSD += amt;
                    else if (curr === 'COP') nonFiscalTotalCOP += amt;
                    else nonFiscalTotalVES += amt;
                }
            });

            const dualReconciliation = {
                fiscal: {
                    totalUSD: fiscalTotalUSD,
                    totalVES: fiscalTotalVES,
                    totalCOP: fiscalTotalCOP,
                    count: transactions.filter(t => (t.sale as any)?.fiscalStatus === 'PRINTED').length,
                    description: 'Ventas con Factura Fiscal SENIAT (Devtech DTP-80i / Cuadra con Reporte Z)'
                },
                nonFiscal: {
                    totalUSD: nonFiscalTotalUSD,
                    totalVES: nonFiscalTotalVES,
                    totalCOP: nonFiscalTotalCOP,
                    count: transactions.filter(t => (t.sale as any)?.fiscalStatus !== 'PRINTED').length,
                    description: 'Ventas por Nota de Entrega (POS-80C / No entra en Reporte Z)'
                }
            };

            return {
                status: 200,
                message: 'Detalle de caja obtenido',
                data: {
                    ...register,
                    systemSummary: systemTotals,
                    dualReconciliation,
                    transactions
                }
            };

        } catch (error) {
            console.error('Error finding cash register:', error);
            return { status: 500, message: 'Error interno al buscar caja', data: null };
        }
    }

    // 4. CERRAR CAJA (El Arqueo Final)
    async close(businessId: number, id: number, data: CloseCashRegisterInterface) {
        try {
            const register = await prisma.cashRegister.findFirst({
                where: { id, businessId, status: CashStatus.OPEN }
            });

            if (!register) return { status: 404, message: 'Caja no encontrada o ya cerrada', data: null };

            // Calculate final amount from system transactions if not provided
            let finalAmount = data.finalAmount;

            if (!data.counts || data.counts.length === 0) {
                // Auto-calculate from valid payments (ventas no anuladas) menos reembolsos
                const { netCashAmount } = await this.calculateRegisterTotals(register.id);

                // Convert initial amount to Decimal for safe arithmetic
                const initialAmount = new Decimal(register.initialAmount);

                // Final amount = initial + net payments
                finalAmount = initialAmount.add(netCashAmount).toNumber();
            }

            const result = await prisma.$transaction(async (tx) => {

                // A. Guardar la evidencia física (Conteo de billetes) - OPCIONAL
                if (data.counts && data.counts.length > 0) {
                    await tx.cashCount.createMany({
                        data: data.counts.map(c => ({
                            cashRegisterId: register.id,
                            denomination: c.denomination,
                            quantity: c.quantity,
                            currency: c.currency,
                            exchangeRateId: c.exchangeRateId,
                            type: CashCountType.FINAL
                        }))
                    });
                }

                // B. Cerrar el ciclo
                const updated = await tx.cashRegister.update({
                    where: { id: register.id },
                    data: {
                        status: CashStatus.CLOSED,
                        finalAmount: finalAmount, // Calculated or provided
                        closeTime: data.closeTime || new Date()
                    }
                });

                return updated;
            });

            return { status: 200, message: 'Caja cerrada correctamente', data: result };

        } catch (error) {
            console.error('Error closing register:', error);
            return { status: 500, message: 'Error al cerrar caja', data: null };
        }
    }
}