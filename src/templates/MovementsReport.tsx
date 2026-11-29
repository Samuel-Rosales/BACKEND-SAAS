import React from 'react';
import { Document, Page, Text, View, StyleSheet, Image } from '@react-pdf/renderer';
import path from 'path';
import fs from 'fs';
import type { MovementReportItem, MovementsOverviewData } from '@/modules/report/movements/movements-report.service';

const resolveFallbackLogo = (): string | null => {
    const candidates = [
        path.resolve(__dirname, '../assets/logo.png'),
        path.resolve(process.cwd(), 'src/assets/logo.png'),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            const base64 = fs.readFileSync(candidate).toString('base64');
            return `data:image/png;base64,${base64}`;
        }
    }
    return null;
};

const fallbackLogoPath = resolveFallbackLogo();

export interface MovementsReportPDFProps {
    businessName: string;
    logoUrl?: string | null;
    fromDate: string;
    toDate: string;
    filters: {
        type: string | null;
        depotName: string | null;
        search: string | null;
    };
    overview: MovementsOverviewData;
    movements: MovementReportItem[];
    truncated?: boolean;
}

const styles = StyleSheet.create({
    page: {
        paddingTop: 22,
        paddingHorizontal: 22,
        paddingBottom: 34,
        fontSize: 7.5,
        fontFamily: 'Helvetica',
        color: '#111827',
        backgroundColor: '#ffffff'
    },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingBottom: 10,
        marginBottom: 10,
        borderBottomWidth: 2,
        borderBottomColor: '#4f46e5'
    },
    headerLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10
    },
    logo: {
        width: 44,
        height: 44,
        objectFit: 'contain'
    },
    titleWrap: {
        flexDirection: 'column'
    },
    title: {
        fontSize: 15,
        fontFamily: 'Helvetica-Bold',
        color: '#111827'
    },
    subtitle: {
        fontSize: 8.5,
        color: '#6b7280',
        marginTop: 1
    },
    business: {
        fontSize: 10.5,
        fontFamily: 'Helvetica-Bold',
        color: '#4f46e5',
        marginTop: 2
    },
    headerRight: {
        alignItems: 'flex-end',
        gap: 1.5
    },
    metaLabel: {
        fontSize: 7.5,
        color: '#6b7280'
    },
    metaValue: {
        fontSize: 8,
        fontFamily: 'Helvetica-Bold',
        color: '#111827'
    },
    filterBar: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 8,
        paddingHorizontal: 8,
        paddingVertical: 4,
        backgroundColor: '#f3f4f6',
        borderRadius: 4,
        borderWidth: 1,
        borderColor: '#e5e7eb'
    },
    filterChip: {
        fontSize: 7.5,
        color: '#374151'
    },
    kpiContainer: {
        flexDirection: 'row',
        gap: 8,
        marginBottom: 10
    },
    kpiCard: {
        flex: 1,
        backgroundColor: '#f9fafb',
        borderWidth: 1,
        borderColor: '#e5e7eb',
        borderRadius: 4,
        padding: 6
    },
    kpiTitle: {
        fontSize: 6.5,
        color: '#6b7280',
        fontFamily: 'Helvetica-Bold',
        textTransform: 'uppercase',
        marginBottom: 2
    },
    kpiValue: {
        fontSize: 10.5,
        fontFamily: 'Helvetica-Bold',
        color: '#111827'
    },
    kpiSub: {
        fontSize: 6.5,
        color: '#6b7280',
        marginTop: 1
    },
    tableTitle: {
        fontSize: 9.5,
        fontFamily: 'Helvetica-Bold',
        color: '#1f2937',
        marginBottom: 4,
        backgroundColor: '#f3f4f6',
        padding: 4,
        borderRadius: 2
    },
    table: {
        width: '100%',
        borderLeftWidth: 1,
        borderTopWidth: 1,
        borderColor: '#d1d5db'
    },
    row: {
        flexDirection: 'row'
    },
    cell: {
        borderRightWidth: 1,
        borderBottomWidth: 1,
        borderColor: '#d1d5db',
        paddingVertical: 3.5,
        paddingHorizontal: 3.5,
        fontSize: 7
    },
    headCell: {
        backgroundColor: '#f3f4f6',
        color: '#111827',
        fontFamily: 'Helvetica-Bold',
        fontSize: 7
    },
    colIndex: { width: '3.5%', textAlign: 'center' },
    colDate: { width: '11%' },
    colProduct: { width: '21%' },
    colDepot: { width: '12%' },
    colType: { width: '9%', textAlign: 'center' },
    colQty: { width: '9%', textAlign: 'right', fontFamily: 'Helvetica-Bold' },
    colUnitCost: { width: '8.5%', textAlign: 'right' },
    colTotalVal: { width: '9.5%', textAlign: 'right', fontFamily: 'Helvetica-Bold' },
    colContext: { width: '16.5%' },
    subText: {
        fontSize: 6,
        color: '#6b7280',
        marginTop: 1
    },
    totalBox: {
        marginTop: 8,
        backgroundColor: '#f3f4f6',
        borderWidth: 1,
        borderColor: '#d1d5db',
        borderRadius: 4,
        padding: 8,
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    totalGroup: {
        flexDirection: 'column',
        alignItems: 'center'
    },
    totalGroupLabel: {
        fontSize: 6.5,
        color: '#6b7280',
        fontFamily: 'Helvetica-Bold',
        textTransform: 'uppercase'
    },
    totalGroupValue: {
        fontSize: 9.5,
        fontFamily: 'Helvetica-Bold',
        color: '#111827',
        marginTop: 1
    },
    footer: {
        position: 'absolute',
        bottom: 12,
        left: 22,
        right: 22,
        flexDirection: 'row',
        justifyContent: 'space-between',
        borderTopWidth: 1,
        borderTopColor: '#e5e7eb',
        paddingTop: 5,
        fontSize: 7,
        color: '#9ca3af'
    }
});

const money = (val: number) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(val || 0);

const formatQty = (val: number) => {
    const absStr = Math.abs(val).toLocaleString('es-VE', { maximumFractionDigits: 2 });
    if (val > 0) return `+${absStr}`;
    if (val < 0) return `-${absStr}`;
    return '0';
};

const formatDate = (isoString: string) => {
    try {
        const d = new Date(isoString);
        return d.toLocaleDateString('es-VE', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch {
        return isoString;
    }
};

const getTypeMeta = (type: string) => {
    switch (type) {
        case 'IN': return { label: 'Entrada', color: '#059669' };
        case 'OUT': return { label: 'Salida', color: '#dc2626' };
        case 'TRANSFER': return { label: 'Traslado', color: '#2563eb' };
        case 'ADJUSTMENT': return { label: 'Ajuste', color: '#d97706' };
        case 'RETURN': return { label: 'Devolución', color: '#7c3aed' };
        case 'REVALUATION': return { label: 'Revaloriz.', color: '#0891b2' };
        default: return { label: type, color: '#374151' };
    }
};

const MovementsReportPDF: React.FC<MovementsReportPDFProps> = ({
    businessName,
    logoUrl,
    fromDate,
    toDate,
    filters,
    overview,
    movements,
    truncated
}) => {
    const hasFilters = Boolean(filters.type || filters.depotName || filters.search);
    const effectiveLogo = logoUrl || fallbackLogoPath;

    return (
        <Document>
            <Page size="A4" orientation="landscape" style={styles.page}>
                <View style={styles.header}>
                    <View style={styles.headerLeft}>
                        {effectiveLogo ? <Image style={styles.logo} src={effectiveLogo} /> : null}
                        <View style={styles.titleWrap}>
                            <Text style={styles.title}>Reporte de Movimientos de Inventario</Text>
                            <Text style={styles.subtitle}>Trazabilidad detallada de entradas, salidas, traslados y ajustes</Text>
                            <Text style={styles.business}>{businessName}</Text>
                        </View>
                    </View>
                    <View style={styles.headerRight}>
                        <Text style={styles.metaLabel}>Período Consultado:</Text>
                        <Text style={styles.metaValue}>{fromDate} al {toDate}</Text>
                        <Text style={styles.metaLabel}>Fecha de Emisión:</Text>
                        <Text style={styles.metaValue}>{new Date().toLocaleDateString('es-VE')} {new Date().toLocaleTimeString('es-VE')}</Text>
                        <Text style={styles.metaLabel}>Registros en reporte: {movements.length}{truncated ? ` de ${overview.totalMovements}` : ''}</Text>
                    </View>
                </View>

                {hasFilters && (
                    <View style={styles.filterBar}>
                        <Text style={[styles.filterChip, { fontFamily: 'Helvetica-Bold' }]}>Filtros activos:</Text>
                        {filters.type && (
                            <Text style={styles.filterChip}>Tipo: {getTypeMeta(filters.type).label}</Text>
                        )}
                        {filters.depotName && (
                            <Text style={styles.filterChip}>Depósito: {filters.depotName}</Text>
                        )}
                        {filters.search && (
                            <Text style={styles.filterChip}>Búsqueda: "{filters.search}"</Text>
                        )}
                    </View>
                )}

                <View style={styles.kpiContainer}>
                    <View style={styles.kpiCard}>
                        <Text style={styles.kpiTitle}>Total Movimientos</Text>
                        <Text style={styles.kpiValue}>{overview.totalMovements}</Text>
                        <Text style={styles.kpiSub}>Balance neto: {formatQty(overview.netUnits)} und</Text>
                    </View>
                    <View style={styles.kpiCard}>
                        <Text style={styles.kpiTitle}>Entradas (+)</Text>
                        <Text style={[styles.kpiValue, { color: '#059669' }]}>
                            +{overview.entriesUnits.toLocaleString('es-VE', { maximumFractionDigits: 2 })} und
                        </Text>
                        <Text style={styles.kpiSub}>{overview.entriesCount} mov. ({money(overview.entriesValue)})</Text>
                    </View>
                    <View style={styles.kpiCard}>
                        <Text style={styles.kpiTitle}>Salidas (-)</Text>
                        <Text style={[styles.kpiValue, { color: '#dc2626' }]}>
                            -{overview.exitsUnits.toLocaleString('es-VE', { maximumFractionDigits: 2 })} und
                        </Text>
                        <Text style={styles.kpiSub}>{overview.exitsCount} mov. ({money(overview.exitsValue)})</Text>
                    </View>
                    <View style={styles.kpiCard}>
                        <Text style={styles.kpiTitle}>Traslados / Ajustes</Text>
                        <Text style={[styles.kpiValue, { color: '#2563eb' }]}>
                            {overview.transfersCount} / {overview.adjustmentsCount}
                        </Text>
                        <Text style={styles.kpiSub}>Devoluciones: {overview.returnsCount}</Text>
                    </View>
                    <View style={styles.kpiCard}>
                        <Text style={styles.kpiTitle}>Valor Total Movido</Text>
                        <Text style={styles.kpiValue}>{money(overview.totalMovedValue)}</Text>
                        <Text style={styles.kpiSub}>Valorización acumulada</Text>
                    </View>
                </View>

                <Text style={styles.tableTitle}>
                    Detalle de Movimientos ({movements.length} registros incluidos{truncated ? ` — máximo ${movements.length} en PDF` : ''})
                </Text>

                <View style={styles.table}>
                    <View style={styles.row} fixed>
                        <Text style={[styles.cell, styles.headCell, styles.colIndex]}>#</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colDate]}>Fecha / Hora</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colProduct]}>Producto / SKU</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colDepot]}>Depósito</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colType]}>Tipo</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colQty]}>Cantidad</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colUnitCost]}>Costo Unit.</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colTotalVal]}>Valor Total</Text>
                        <Text style={[styles.cell, styles.headCell, styles.colContext]}>Responsable / Motivo</Text>
                    </View>

                    {movements.length === 0 ? (
                        <View style={styles.row}>
                            <Text style={[styles.cell, { width: '100%', textAlign: 'center', paddingVertical: 14, color: '#6b7280' }]}>
                                No se encontraron movimientos para el período y filtros seleccionados.
                            </Text>
                        </View>
                    ) : (
                        movements.map((m, idx) => {
                            const typeMeta = getTypeMeta(m.type);
                            const qtyColor = m.quantity > 0 ? '#059669' : m.quantity < 0 ? '#dc2626' : '#374151';

                            return (
                                <View
                                    style={[styles.row, { backgroundColor: idx % 2 === 1 ? '#f9fafb' : '#ffffff' }]}
                                    key={m.id || idx}
                                    wrap={false}
                                >
                                    <Text style={[styles.cell, styles.colIndex]}>{idx + 1}</Text>
                                    <Text style={[styles.cell, styles.colDate]}>{formatDate(m.date)}</Text>
                                    <View style={[styles.cell, styles.colProduct]}>
                                        <Text>{m.product.name}</Text>
                                        <Text style={styles.subText}>SKU: {m.product.sku}{m.stockLot ? ` • Lote #${m.stockLot.id}` : ''}</Text>
                                    </View>
                                    <Text style={[styles.cell, styles.colDepot]}>{m.depot.name}</Text>
                                    <Text style={[styles.cell, styles.colType, { color: typeMeta.color, fontFamily: 'Helvetica-Bold' }]}>
                                        {typeMeta.label}
                                    </Text>
                                    <Text style={[styles.cell, styles.colQty, { color: qtyColor }]}>
                                        {formatQty(m.quantity)} {m.product.unitSymbol}
                                    </Text>
                                    <Text style={[styles.cell, styles.colUnitCost]}>{money(m.unitCost)}</Text>
                                    <Text style={[styles.cell, styles.colTotalVal]}>{money(m.totalValue)}</Text>
                                    <View style={[styles.cell, styles.colContext]}>
                                        <Text>{m.member?.user?.name || 'Sistema'}</Text>
                                        {m.reason ? <Text style={styles.subText}>{m.reason}</Text> : null}
                                    </View>
                                </View>
                            );
                        })
                    )}
                </View>

                <View style={styles.totalBox} wrap={false}>
                    <View style={styles.totalGroup}>
                        <Text style={styles.totalGroupLabel}>Total Registros</Text>
                        <Text style={styles.totalGroupValue}>{overview.totalMovements}</Text>
                    </View>
                    <View style={styles.totalGroup}>
                        <Text style={styles.totalGroupLabel}>Unidades Entradas</Text>
                        <Text style={[styles.totalGroupValue, { color: '#059669' }]}>
                            +{overview.entriesUnits.toLocaleString('es-VE', { maximumFractionDigits: 2 })}
                        </Text>
                    </View>
                    <View style={styles.totalGroup}>
                        <Text style={styles.totalGroupLabel}>Unidades Salidas</Text>
                        <Text style={[styles.totalGroupValue, { color: '#dc2626' }]}>
                            -{overview.exitsUnits.toLocaleString('es-VE', { maximumFractionDigits: 2 })}
                        </Text>
                    </View>
                    <View style={styles.totalGroup}>
                        <Text style={styles.totalGroupLabel}>Balance Neto</Text>
                        <Text style={styles.totalGroupValue}>{formatQty(overview.netUnits)}</Text>
                    </View>
                    <View style={styles.totalGroup}>
                        <Text style={styles.totalGroupLabel}>Valorización Total</Text>
                        <Text style={styles.totalGroupValue}>{money(overview.totalMovedValue)}</Text>
                    </View>
                </View>

                <View style={styles.footer} fixed>
                    <Text>Guardián ERP — Reporte Oficial de Movimientos de Inventario</Text>
                    <Text render={({ pageNumber, totalPages }) => `Página ${pageNumber} de ${totalPages}`} />
                </View>
            </Page>
        </Document>
    );
};

export default MovementsReportPDF;
