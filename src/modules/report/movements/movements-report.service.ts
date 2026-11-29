import { prisma } from '@/configs';
import { MovementType, Prisma } from '@prisma/client';

export interface MovementsReportQuery {
    fromDate?: string;
    toDate?: string;
    tzOffset?: number | string;
    search?: string;
    type?: string;
    depotId?: number | string;
    productId?: number | string;
    page?: number | string;
    limit?: number | string;
}

export interface MovementReportItem {
    id: number;
    type: MovementType;
    quantity: number;
    unitCost: number;
    totalValue: number;
    historicalCost: number;
    reason: string | null;
    date: string;
    product: {
        id: number;
        name: string;
        sku: string;
        unitSymbol: string;
        costPrice: number;
        salePrice: number;
    };
    depot: {
        id: number;
        name: string;
        location: string;
    };
    stockLot: {
        id: number;
        expirationDate: string | null;
        lotCost: number;
    } | null;
    member: {
        id: number;
        user: {
            name: string;
        };
    };
}

export interface MovementsOverviewData {
    totalMovements: number;
    entriesCount: number;
    entriesUnits: number;
    entriesValue: number;
    exitsCount: number;
    exitsUnits: number;
    exitsValue: number;
    transfersCount: number;
    transfersUnits: number;
    adjustmentsCount: number;
    returnsCount: number;
    revaluationsCount: number;
    netUnits: number;
    totalMovedValue: number;
}

const VALID_MOVEMENT_TYPES = new Set<string>(Object.values(MovementType));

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

const getLocalMonthRangeUtc = (baseDateUtc: Date, tzOffsetMinutes: number) => {
    const local = new Date(baseDateUtc.getTime() - (tzOffsetMinutes * 60_000));
    const year = local.getUTCFullYear();
    const monthIndex = local.getUTCMonth();

    const startUtcMs = Date.UTC(year, monthIndex, 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000);
    const endUtcMs = Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0) + (tzOffsetMinutes * 60_000) - 1;

    return {
        start: new Date(startUtcMs),
        end: new Date(endUtcMs)
    };
};

export class MovementsReportService {

    private resolveTimezoneOffset(tzOffset?: number | string): number {
        if (tzOffset === null || tzOffset === undefined || tzOffset === '') {
            return new Date().getTimezoneOffset();
        }
        const parsed = Number(tzOffset);
        return Number.isFinite(parsed) ? parsed : new Date().getTimezoneOffset();
    }

    private resolveDateRange(params: MovementsReportQuery) {
        const now = new Date();
        const tzOffsetMinutes = this.resolveTimezoneOffset(params.tzOffset);
        const defaultMonthRange = getLocalMonthRangeUtc(now, tzOffsetMinutes);

        const formatYmd = (d: Date) => {
            const local = new Date(d.getTime() - (tzOffsetMinutes * 60_000));
            return local.toISOString().split('T')[0];
        };

        let start = defaultMonthRange.start;
        let end = defaultMonthRange.end;
        let fromStr = formatYmd(start);
        let toStr = formatYmd(end);

        if (params.fromDate && params.toDate) {
            start = parseDateOnlyStart(params.fromDate, tzOffsetMinutes);
            end = parseDateOnlyEnd(params.toDate, tzOffsetMinutes);
            fromStr = params.fromDate;
            toStr = params.toDate;
        } else if (params.fromDate && !params.toDate) {
            start = parseDateOnlyStart(params.fromDate, tzOffsetMinutes);
            end = now;
            fromStr = params.fromDate;
            toStr = formatYmd(now);
        } else if (!params.fromDate && params.toDate) {
            const base = parseDateOnlyStart(params.toDate, tzOffsetMinutes);
            const monthRange = getLocalMonthRangeUtc(base, tzOffsetMinutes);
            start = monthRange.start;
            end = parseDateOnlyEnd(params.toDate, tzOffsetMinutes);
            fromStr = formatYmd(monthRange.start);
            toStr = params.toDate;
        }

        return { start, end, fromStr, toStr, tzOffsetMinutes };
    }

    private normalizeFilters(businessId: number, params: MovementsReportQuery) {
        const { start, end, fromStr, toStr } = this.resolveDateRange(params);
        const rawType = params.type ? String(params.type).trim().toUpperCase() : '';
        const type = VALID_MOVEMENT_TYPES.has(rawType) ? (rawType as MovementType) : undefined;
        const parsedDepotId = params.depotId !== undefined && params.depotId !== '' ? Number(params.depotId) : undefined;
        const depotId = parsedDepotId && Number.isInteger(parsedDepotId) && parsedDepotId > 0 ? parsedDepotId : undefined;
        const parsedProductId = params.productId !== undefined && params.productId !== '' ? Number(params.productId) : undefined;
        const productId = parsedProductId && Number.isInteger(parsedProductId) && parsedProductId > 0 ? parsedProductId : undefined;
        const search = params.search ? String(params.search).trim() : '';

        return { businessId, start, end, fromStr, toStr, type, depotId, productId, search };
    }

    private buildSqlConditions(filters: ReturnType<MovementsReportService['normalizeFilters']>) {
        const parts: Prisma.Sql[] = [
            Prisma.sql`sm."businessId" = ${filters.businessId}`,
            Prisma.sql`sm."date" >= ${filters.start}`,
            Prisma.sql`sm."date" <= ${filters.end}`
        ];

        if (filters.type) {
            parts.push(Prisma.sql`sm."type"::text = ${filters.type}`);
        }
        if (filters.depotId) {
            parts.push(Prisma.sql`sm."depotId" = ${filters.depotId}`);
        }
        if (filters.productId) {
            parts.push(Prisma.sql`sm."productId" = ${filters.productId}`);
        }
        if (filters.search) {
            const like = `%${filters.search}%`;
            const numericId = Number(filters.search);
            if (!Number.isNaN(numericId) && Number.isInteger(numericId) && numericId > 0) {
                parts.push(Prisma.sql`(
                    p.name ILIKE ${like}
                    OR COALESCE(p.sku, '') ILIKE ${like}
                    OR COALESCE(sm.reason, '') ILIKE ${like}
                    OR d.name ILIKE ${like}
                    OR u.name ILIKE ${like}
                    OR sm."stockLotId" = ${numericId}
                )`);
            } else {
                parts.push(Prisma.sql`(
                    p.name ILIKE ${like}
                    OR COALESCE(p.sku, '') ILIKE ${like}
                    OR COALESCE(sm.reason, '') ILIKE ${like}
                    OR d.name ILIKE ${like}
                    OR u.name ILIKE ${like}
                )`);
            }
        }

        return Prisma.join(parts, ' AND ');
    }

    private buildPrismaWhere(filters: ReturnType<MovementsReportService['normalizeFilters']>): Prisma.StockMovementWhereInput {
        const numericSearch = filters.search ? Number(filters.search) : NaN;
        const hasNumericSearch = Boolean(filters.search) && !Number.isNaN(numericSearch) && Number.isInteger(numericSearch) && numericSearch > 0;

        return {
            businessId: filters.businessId,
            date: { gte: filters.start, lte: filters.end },
            ...(filters.type && { type: filters.type }),
            ...(filters.depotId && { depotId: filters.depotId }),
            ...(filters.productId && { productId: filters.productId }),
            ...(filters.search && {
                OR: [
                    { product: { name: { contains: filters.search, mode: 'insensitive' } } },
                    { product: { sku: { contains: filters.search, mode: 'insensitive' } } },
                    { reason: { contains: filters.search, mode: 'insensitive' } },
                    { depot: { name: { contains: filters.search, mode: 'insensitive' } } },
                    { member: { user: { name: { contains: filters.search, mode: 'insensitive' } } } },
                    ...(hasNumericSearch ? [{ stockLotId: numericSearch }] : [])
                ]
            })
        };
    }

    private mapMovementRow(m: any): MovementReportItem {
        const qty = Number(m.quantity || 0);
        const historicalCost = Number(m.historicalCost || 0);
        const lotCost = Number(m.stockLot?.lotCost || 0);
        const productCost = Number(m.product?.costPrice || 0);
        const unitCost = historicalCost > 0 ? historicalCost : (lotCost > 0 ? lotCost : productCost);

        return {
            id: m.id,
            type: m.type,
            quantity: qty,
            unitCost,
            totalValue: Math.abs(qty) * unitCost,
            historicalCost,
            reason: m.reason || null,
            date: m.date instanceof Date ? m.date.toISOString() : String(m.date),
            product: {
                id: m.product.id,
                name: m.product.name,
                sku: m.product.sku || 'S/N',
                unitSymbol: m.product.unit?.symbol || 'und',
                costPrice: productCost,
                salePrice: Number(m.product.salePrice || 0)
            },
            depot: {
                id: m.depot.id,
                name: m.depot.name,
                location: m.depot.location || ''
            },
            stockLot: m.stockLot ? {
                id: m.stockLot.id,
                expirationDate: m.stockLot.expirationDate ? m.stockLot.expirationDate.toISOString() : null,
                lotCost
            } : null,
            member: {
                id: m.member.id,
                user: {
                    name: m.member.user?.name || 'Sistema'
                }
            }
        };
    }

    private async queryOverviewByFilters(filters: ReturnType<MovementsReportService['normalizeFilters']>): Promise<MovementsOverviewData> {
        const whereSql = this.buildSqlConditions(filters);

        const rows = await prisma.$queryRaw<any[]>`
            SELECT
                COUNT(*)::int AS total_movements,
                COUNT(*) FILTER (WHERE sm.quantity > 0)::int AS entries_count,
                COALESCE(SUM(CASE WHEN sm.quantity > 0 THEN sm.quantity ELSE 0 END), 0)::numeric AS entries_units,
                COALESCE(SUM(CASE WHEN sm.quantity > 0 THEN ABS(sm.quantity) * COALESCE(NULLIF(sm."historicalCost", 0), NULLIF(sl."lotCost", 0), p."costPrice", 0) ELSE 0 END), 0)::numeric AS entries_value,
                COUNT(*) FILTER (WHERE sm.quantity < 0)::int AS exits_count,
                COALESCE(SUM(CASE WHEN sm.quantity < 0 THEN ABS(sm.quantity) ELSE 0 END), 0)::numeric AS exits_units,
                COALESCE(SUM(CASE WHEN sm.quantity < 0 THEN ABS(sm.quantity) * COALESCE(NULLIF(sm."historicalCost", 0), NULLIF(sl."lotCost", 0), p."costPrice", 0) ELSE 0 END), 0)::numeric AS exits_value,
                COUNT(*) FILTER (WHERE sm.type::text = 'TRANSFER')::int AS transfers_count,
                COALESCE(SUM(CASE WHEN sm.type::text = 'TRANSFER' THEN ABS(sm.quantity) ELSE 0 END), 0)::numeric AS transfers_units,
                COUNT(*) FILTER (WHERE sm.type::text = 'ADJUSTMENT')::int AS adjustments_count,
                COUNT(*) FILTER (WHERE sm.type::text = 'RETURN')::int AS returns_count,
                COUNT(*) FILTER (WHERE sm.type::text = 'REVALUATION')::int AS revaluations_count,
                COALESCE(SUM(sm.quantity), 0)::numeric AS net_units,
                COALESCE(SUM(ABS(sm.quantity) * COALESCE(NULLIF(sm."historicalCost", 0), NULLIF(sl."lotCost", 0), p."costPrice", 0)), 0)::numeric AS total_moved_value
            FROM "StockMovement" sm
            INNER JOIN "Product" p ON sm."productId" = p.id
            INNER JOIN "Depot" d ON sm."depotId" = d.id
            INNER JOIN "BusinessMember" bm ON sm."memberId" = bm.id
            INNER JOIN "User" u ON bm."userId" = u.id
            LEFT JOIN "StockLot" sl ON sm."stockLotId" = sl.id
            WHERE ${whereSql}
        `;

        const row = rows[0] || {};
        return {
            totalMovements: Number(row.total_movements || 0),
            entriesCount: Number(row.entries_count || 0),
            entriesUnits: Number(row.entries_units || 0),
            entriesValue: Number(row.entries_value || 0),
            exitsCount: Number(row.exits_count || 0),
            exitsUnits: Number(row.exits_units || 0),
            exitsValue: Number(row.exits_value || 0),
            transfersCount: Number(row.transfers_count || 0),
            transfersUnits: Number(row.transfers_units || 0),
            adjustmentsCount: Number(row.adjustments_count || 0),
            returnsCount: Number(row.returns_count || 0),
            revaluationsCount: Number(row.revaluations_count || 0),
            netUnits: Number(row.net_units || 0),
            totalMovedValue: Number(row.total_moved_value || 0)
        };
    }

    async getOverview(businessId: number, params: MovementsReportQuery = {}) {
        try {
            const filters = this.normalizeFilters(businessId, params);
            const data = await this.queryOverviewByFilters(filters);

            return {
                status: 200,
                message: 'Overview de movimientos calculado exitosamente',
                data
            };
        } catch (error) {
            console.error('Error en MovementsReportService.getOverview:', error);
            return {
                status: 500,
                message: 'Error interno al calcular overview de movimientos',
                data: {
                    totalMovements: 0,
                    entriesCount: 0,
                    entriesUnits: 0,
                    entriesValue: 0,
                    exitsCount: 0,
                    exitsUnits: 0,
                    exitsValue: 0,
                    transfersCount: 0,
                    transfersUnits: 0,
                    adjustmentsCount: 0,
                    returnsCount: 0,
                    revaluationsCount: 0,
                    netUnits: 0,
                    totalMovedValue: 0
                }
            };
        }
    }

    async getMovements(businessId: number, params: MovementsReportQuery = {}) {
        try {
            const filters = this.normalizeFilters(businessId, params);
            const whereClause = this.buildPrismaWhere(filters);
            const page = Math.max(1, Number(params.page) || 1);
            const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
            const skip = (page - 1) * limit;

            const [movements, total] = await Promise.all([
                prisma.stockMovement.findMany({
                    where: whereClause,
                    skip,
                    take: limit,
                    orderBy: [{ date: 'desc' }, { id: 'desc' }],
                    include: {
                        product: {
                            select: {
                                id: true,
                                name: true,
                                sku: true,
                                costPrice: true,
                                salePrice: true,
                                unit: { select: { symbol: true } }
                            }
                        },
                        depot: {
                            select: { id: true, name: true, location: true }
                        },
                        member: {
                            select: {
                                id: true,
                                user: { select: { name: true } }
                            }
                        },
                        stockLot: {
                            select: { id: true, expirationDate: true, lotCost: true }
                        }
                    }
                }),
                prisma.stockMovement.count({ where: whereClause })
            ]);

            return {
                status: 200,
                message: 'Movimientos del reporte obtenidos correctamente',
                data: movements.map((m) => this.mapMovementRow(m)),
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit)
                }
            };
        } catch (error) {
            console.error('Error en MovementsReportService.getMovements:', error);
            return {
                status: 500,
                message: 'Error interno al obtener reporte de movimientos',
                data: [],
                pagination: { page: 1, limit: 20, total: 0, totalPages: 0 }
            };
        }
    }

    async getExportData(businessId: number, params: MovementsReportQuery = {}, maxRows = 10000) {
        try {
            const filters = this.normalizeFilters(businessId, params);
            const whereClause = this.buildPrismaWhere(filters);

            const [business, depot, overview, movements] = await Promise.all([
                prisma.business.findUnique({
                    where: { id: businessId },
                    select: { name: true, logoUrl: true }
                }),
                filters.depotId
                    ? prisma.depot.findFirst({
                        where: { id: filters.depotId, businessId },
                        select: { id: true, name: true }
                    })
                    : Promise.resolve(null),
                this.queryOverviewByFilters(filters),
                prisma.stockMovement.findMany({
                    where: whereClause,
                    take: maxRows,
                    orderBy: [{ date: 'desc' }, { id: 'desc' }],
                    include: {
                        product: {
                            select: {
                                id: true,
                                name: true,
                                sku: true,
                                costPrice: true,
                                salePrice: true,
                                unit: { select: { symbol: true } }
                            }
                        },
                        depot: {
                            select: { id: true, name: true, location: true }
                        },
                        member: {
                            select: {
                                id: true,
                                user: { select: { name: true } }
                            }
                        },
                        stockLot: {
                            select: { id: true, expirationDate: true, lotCost: true }
                        }
                    }
                })
            ]);

            return {
                status: 200,
                message: 'Datos para exportación de movimientos obtenidos exitosamente',
                data: {
                    businessName: business?.name || 'Mi Negocio',
                    logoUrl: business?.logoUrl || null,
                    fromDate: filters.fromStr,
                    toDate: filters.toStr,
                    filters: {
                        type: filters.type || null,
                        depotName: depot?.name || null,
                        search: filters.search || null
                    },
                    overview,
                    movements: movements.map((m) => this.mapMovementRow(m)),
                    truncated: overview.totalMovements > maxRows
                }
            };
        } catch (error) {
            console.error('Error en MovementsReportService.getExportData:', error);
            return {
                status: 500,
                message: 'Error interno obteniendo datos de exportación de movimientos',
                data: null
            };
        }
    }
}
