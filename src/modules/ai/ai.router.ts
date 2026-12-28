import { ChatHistoryMessage, ToolDomain } from './ai.interface';
import { stripAccents } from './tools/shared';

export interface AiRouteDecision {
    domains: ToolDomain[];
    includeManual: boolean;
    routeContextHint: string;
}

const ROUTE_HINTS: Array<{ match: RegExp; hint: string; defaultDomain?: ToolDomain }> = [
    { match: /\/reports\/movements/i, hint: 'El usuario está viendo la pantalla de Reporte de Movimientos de Inventario (Excel/PDF).', defaultDomain: 'INVENTORY' },
    { match: /\/movements/i, hint: 'El usuario está en el Directorio de Movimientos / Kardex.', defaultDomain: 'INVENTORY' },
    { match: /\/reports\/sales/i, hint: 'El usuario está en el Reporte de Ventas.', defaultDomain: 'SALES' },
    { match: /\/reports\/inventory/i, hint: 'El usuario está en el Reporte de Inventario.', defaultDomain: 'INVENTORY' },
    { match: /\/reports\/financial/i, hint: 'El usuario está en el Reporte Financiero.', defaultDomain: 'FINANCE' },
    { match: /\/reports\/collections/i, hint: 'El usuario está en el Reporte de Cobranzas.', defaultDomain: 'COLLECTIONS' },
    { match: /\/reports\/cash-register/i, hint: 'El usuario está en el Reporte de Cajas.', defaultDomain: 'FINANCE' },
    { match: /\/reports\/deposits/i, hint: 'El usuario está en el Reporte de Depósitos.', defaultDomain: 'INVENTORY' },
    { match: /\/credits/i, hint: 'El usuario está en el módulo de Créditos y Cobranzas.', defaultDomain: 'COLLECTIONS' },
    { match: /\/sales/i, hint: 'El usuario está en el módulo de Ventas / Punto de Venta (POS).', defaultDomain: 'SALES' },
    { match: /\/inventory/i, hint: 'El usuario está en el Catálogo de Inventario.', defaultDomain: 'INVENTORY' },
    { match: /\/purchase-orders/i, hint: 'El usuario está en Órdenes de Compra.', defaultDomain: 'INVENTORY' },
    { match: /\/purchases/i, hint: 'El usuario está en Compras a Proveedores.', defaultDomain: 'FINANCE' },
    { match: /\/expenses/i, hint: 'El usuario está en Gastos Operativos.', defaultDomain: 'FINANCE' },
    { match: /\/cash-register/i, hint: 'El usuario está en Cajas Registradoras.', defaultDomain: 'FINANCE' },
    { match: /\/restaurant/i, hint: 'El usuario está en el módulo de Restaurante.', defaultDomain: 'RESTAURANT' },
    { match: /\/online-orders/i, hint: 'El usuario está en el módulo de Tienda Online y Pedidos (Plan Premium).', defaultDomain: 'SALES' },
];

export function routeAiIntent(params: {
    message: string;
    history?: ChatHistoryMessage[];
    currentRoute?: string;
    hasImageAttachment?: boolean;
    hasAudioAttachment?: boolean;
}): AiRouteDecision {
    const raw = stripAccents(params.message || '').toLowerCase();
    const lastHistoryText = stripAccents(
        (params.history || []).slice(-2).map(h => h.text).join(' ')
    ).toLowerCase();
    const combined = `${raw} ${lastHistoryText}`;

    let routeContextHint = '';
    let routeDefaultDomain: ToolDomain | undefined;
    if (params.currentRoute) {
        for (const r of ROUTE_HINTS) {
            if (r.match.test(params.currentRoute)) {
                routeContextHint = r.hint;
                routeDefaultDomain = r.defaultDomain;
                break;
            }
        }
    }

    const includeManual = /\b(como\s+(hago|hacer|se|registro|registrar|anulo|anular|pauso|pausar|creo|crear|ajusto|ajustar|cierro|cerrar|vendo|vender|aplico|aplicar|activo|activar|funciona|uso|usar|facturo|facturar|envio|enviar|busco|buscar|agrego|agregar)|donde\s+esta|paso\s+a\s+paso|tutorial|explicame|manual|ayuda|tienda\s+online|como\s+funciona\s+(el\s+)?delivery|link\s+de\s+seguimiento|plan\s+premium|plan\s+comercial|planes\s+de\s+(guardian|suscripcion)|modo\s+offline|sin\s+internet|foto\s+de\s+internet|sacar\s+foto|ver\s+historial\s+(de\s+cliente|completo))\b/i.test(raw);

    // Si hay imagen adjunta (comprobante de pago o factura), habilitar los dominios transaccionales relevantes
    if (params.hasImageAttachment) {
        return {
            domains: ['COLLECTIONS', 'FINANCE', 'INVENTORY', 'SALES'],
            includeManual: false,
            routeContextHint
        };
    }

    const domains = new Set<ToolDomain>();

    if (/\b(venta|ventas|vender|vende|vendeme|factura|facturar|recibo|ticket|pos|cotizacion|presupuesto|cliente|clientes|consumidor|producto\s+mas\s+vendido|top\s+productos)\b/i.test(combined)) {
        domains.add('SALES');
    }
    if (/\b(inventario|stock|producto|productos|precio|almacen|almacenes|deposito|depositos|kardex|movimiento|movimientos|traslado|ajuste|merma|orden\s+de\s+compra|ordenes\s+de\s+compra|reposicion|combo|estancado|sku)\b/i.test(combined)) {
        domains.add('INVENTORY');
    }
    if (/\b(credito|creditos|cobranza|cobranzas|cobrar|deuda|deudas|deudor|deudores|moroso|morosos|abono|abonar|abonale|cuota|cuotas|whatsapp|pago\s+movil|zelle)\b/i.test(combined)) {
        domains.add('COLLECTIONS');
    }
    if (/\b(gasto|gastos|egreso|caja|cajas|cierre|arqueo|descuadre|fraude|anulacion|anulaciones|fuga|dinero\s+dormido|financiero|utilidad|ganancia|margen|comision|comisiones|compra|compras|proveedor|proveedores|apertura|matutino|briefing|comparar|compara|comparativa|vs|semana\s+pasada|mes\s+pasado)\b/i.test(combined)) {
        domains.add('FINANCE');
    }
    if (/\b(mesa|mesas|pedido|pedidos|restaurante|cocina|comanda)\b/i.test(combined)) {
        domains.add('RESTAURANT');
    }

    // Confirmaciones cortas ("sí", "confirmo", "dale") heredan el dominio del turno previo o ruta
    if (domains.size === 0 && routeDefaultDomain) {
        domains.add(routeDefaultDomain);
    }

    // Si sigue vacío o viene un audio ambiguo, usar el set completo para no limitar al asistente
    if (domains.size === 0 || params.hasAudioAttachment) {
        return {
            domains: ['SALES', 'INVENTORY', 'COLLECTIONS', 'FINANCE', 'RESTAURANT'],
            includeManual,
            routeContextHint
        };
    }

    return {
        domains: Array.from(domains),
        includeManual,
        routeContextHint
    };
}
