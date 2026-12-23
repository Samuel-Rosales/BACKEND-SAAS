import { Currency, InstallmentStatus, PaymentStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';

export interface ConvertPaymentToUsdParams {
    amount: Decimal | number | string;
    currency: Currency | string;
    exchangeRate: Decimal | number | string;
    copExchangeRate?: Decimal | number | string | null;
    storedAmountUsd?: Decimal | number | string | null;
}

/**
 * Convierte un pago a USD usando `amountUsd` almacenado (si existe)
 * o la tasa histórica del pago para registros legacy.
 */
export function convertPaymentToUsd(params: ConvertPaymentToUsdParams): Decimal {
    if (params.storedAmountUsd !== null && params.storedAmountUsd !== undefined) {
        return new Decimal(params.storedAmountUsd).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }

    const amount = new Decimal(params.amount);
    const currency = String(params.currency || 'USD').toUpperCase();

    if (currency === 'USD') {
        return amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }

    if (currency === 'COP') {
        const copRate = params.copExchangeRate ? new Decimal(params.copExchangeRate) : new Decimal(4000);
        if (copRate.lte(0)) return new Decimal(0);
        return amount.div(copRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }

    // VES u otra moneda indexada a ExchangeRate
    const rate = new Decimal(params.exchangeRate);
    if (rate.lte(0)) return new Decimal(0);
    return amount.div(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * Calcula el nuevo saldo y estado de pago tras anular un abono.
 */
export function computeRevertedBalanceAndStatus(params: {
    totalDocumentAmount: Decimal;
    currentRemainingBalance: Decimal;
    voidedUsd: Decimal;
    activePaymentsCount: number;
    tolerance?: Decimal;
}): { newBalance: Decimal; newStatus: PaymentStatus } {
    const tolerance = params.tolerance ?? new Decimal(0.05);
    const total = params.totalDocumentAmount;

    if (params.activePaymentsCount === 0) {
        return {
            newBalance: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            newStatus: PaymentStatus.PENDING,
        };
    }

    let newBalance = params.currentRemainingBalance.add(params.voidedUsd).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (newBalance.gt(total)) newBalance = total;
    if (newBalance.lt(0)) newBalance = new Decimal(0);

    if (newBalance.lte(tolerance)) {
        return { newBalance: new Decimal(0), newStatus: PaymentStatus.PAID };
    }
    if (newBalance.gte(total.sub(tolerance))) {
        return { newBalance: total, newStatus: PaymentStatus.PENDING };
    }
    return { newBalance, newStatus: PaymentStatus.PARTIAL };
}

export interface InstallmentRebuildRow {
    id: number;
    amount: Decimal | number | string;
    dueDate: Date;
    number: number;
    paidAt: Date | null;
}

export interface InstallmentRebuildUpdate {
    id: number;
    amountPaid: Decimal;
    status: InstallmentStatus;
    paidAt: Date | null;
}

/**
 * Recalcula las cuotas (FIFO por vencimiento y número) usando la invariante exacta:
 *   totalPagadoHaciaCuotas = max(0, sum(inst.amount) - newRemainingBalance)
 *
 * Funciona correctamente con:
 * - Crédito compuesto con inicial fuera de cuotas
 * - Crédito compuesto con inicial incluida en cuotas
 * - Recargos por mora (que incrementan tanto inst.amount como total y remainingBalance)
 * - Múltiples abonos parciales o liquidación total
 */
export function computeInstallmentRebuildUpdates(
    installments: InstallmentRebuildRow[],
    newRemainingBalance: Decimal
): InstallmentRebuildUpdate[] {
    if (installments.length === 0) return [];

    const sorted = [...installments].sort((a, b) => {
        const diff = new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
        return diff !== 0 ? diff : a.number - b.number;
    });

    const totalInst = sorted.reduce((acc, inst) => acc.add(new Decimal(inst.amount)), new Decimal(0));
    let moneyDistributor = totalInst.sub(newRemainingBalance);
    if (moneyDistributor.lt(0)) moneyDistributor = new Decimal(0);

    const updates: InstallmentRebuildUpdate[] = [];
    for (const inst of sorted) {
        const instAmount = new Decimal(inst.amount);
        if (moneyDistributor.lte(new Decimal(0.005))) {
            updates.push({
                id: inst.id,
                amountPaid: new Decimal(0),
                status: InstallmentStatus.PENDING,
                paidAt: null,
            });
            continue;
        }

        const amountToPayNow = moneyDistributor.gte(instAmount) ? instAmount : moneyDistributor;
        const isFullyPaid = amountToPayNow.gte(instAmount.sub(new Decimal(0.002)));
        updates.push({
            id: inst.id,
            amountPaid: amountToPayNow.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            status: isFullyPaid ? InstallmentStatus.PAID : InstallmentStatus.PARTIAL,
            paidAt: isFullyPaid ? (inst.paidAt ?? new Date()) : null,
        });
        moneyDistributor = moneyDistributor.sub(amountToPayNow);
    }

    return updates;
}
