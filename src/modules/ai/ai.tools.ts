import { canAccessBusinessPermission } from '@/utils';
import { AiUserContext, ToolDomain, ToolExecutionResult } from './ai.interface';
import {
    TOOL_DOMAINS,
    TOOL_PERMISSIONS,
    checkToolPermission,
    getLocalDateStr,
    resolveActiveMemberForUser,
    AiToolExecutionContext
} from './tools/shared';
import { SALES_TOOL_DECLARATIONS, executeSalesTool } from './tools/sales.tools';
import { INVENTORY_TOOL_DECLARATIONS, executeInventoryTool } from './tools/inventory.tools';
import { COLLECTIONS_TOOL_DECLARATIONS, executeCollectionsTool } from './tools/collections.tools';
import { FINANCE_TOOL_DECLARATIONS, executeFinanceTool } from './tools/finance.tools';
import { RESTAURANT_TOOL_DECLARATIONS, executeRestaurantTool } from './tools/restaurant.tools';
import {
    AI_TUTORIALS_CATALOG,
    buildTutorialNavigateAction,
    getTutorialById,
    matchTutorialVideos,
} from './ai.tutorials';

export {
    stripAccents,
    getSearchVariants,
    getLocalDateStr,
    TOOL_PERMISSIONS,
    TOOL_DOMAINS,
    resolveActiveMemberForUser,
    checkToolPermission,
    findBusinessClientCandidates,
    resolveBusinessClient,
    listActiveStorePaymentMethods,
    resolveStorePaymentMethod
} from './tools/shared';

const TUTORIAL_TOOL_DECLARATIONS = [
    {
        name: 'recomendar_video_tutorial',
        description:
            'Busca y adjunta botones directos hacia los videos tutoriales oficiales de la Academia de Tutoriales de Guardián (Videos #1 al #36). Invócala SIEMPRE que el usuario pregunte cómo hacer algo en Guardián, dónde está una función, o pida ayuda/tutorial.',
        parameters: {
            type: 'OBJECT',
            properties: {
                tema: {
                    type: 'STRING',
                    description: 'Tema o pregunta operativa del usuario (ej: "venta a credito", "cierre de caja", "bulto y detal").',
                },
                videoId: {
                    type: 'NUMBER',
                    description: 'Número exacto del video tutorial del 1 al 36 si ya lo conoces.',
                },
            },
            required: ['tema'],
        },
    },
    {
        name: 'navegar_modulo',
        description:
            'Genera un botón de navegación directa hacia cualquier pantalla o módulo de Guardián cuando el usuario pida ir, abrir o ver una sección del sistema.',
        parameters: {
            type: 'OBJECT',
            properties: {
                modulo: {
                    type: 'STRING',
                    description: 'Nombre del módulo o pantalla (ej: "ventas", "inventario", "movimientos", "cajas", "cuentas por cobrar", "cuentas por pagar", "compras", "gastos", "clientes", "proveedores", "empleados", "reporte financiero", "reporte ventas", "comisiones", "configuracion", "tutoriales").',
                },
            },
            required: ['modulo'],
        },
    },
];

export const AI_TOOL_DECLARATIONS = [
    ...SALES_TOOL_DECLARATIONS,
    ...INVENTORY_TOOL_DECLARATIONS,
    ...COLLECTIONS_TOOL_DECLARATIONS,
    ...FINANCE_TOOL_DECLARATIONS,
    ...RESTAURANT_TOOL_DECLARATIONS,
    ...TUTORIAL_TOOL_DECLARATIONS
];

export const getAllowedToolDeclarations = async (
    roleCode?: string,
    isSuperAdmin: boolean = false,
    domains?: ToolDomain[],
    memberId?: number
) => {
    const baseDecls = domains && domains.length > 0
        ? AI_TOOL_DECLARATIONS.filter((decl) => {
            const d = TOOL_DOMAINS[decl.name];
            return d ? domains.includes(d) : true;
        })
        : AI_TOOL_DECLARATIONS;

    if (isSuperAdmin) return baseDecls;
    if (!roleCode) {
        return baseDecls.filter((t) => !TOOL_PERMISSIONS[t.name]);
    }

    const checks = await Promise.all(
        baseDecls.map(async (decl) => {
            const required = TOOL_PERMISSIONS[decl.name];
            if (!required) return true;
            return canAccessBusinessPermission(roleCode, required, false, { memberId });
        })
    );

    return baseDecls.filter((_, idx) => checks[idx]);
};

export async function executeAiTool(
    toolName: string,
    args: any,
    businessId: number,
    tzOffset: number = 240,
    userId?: number,
    userContext?: AiUserContext
): Promise<ToolExecutionResult> {
    const defaultDate = getLocalDateStr(tzOffset, 0);

    const effectiveUserId = userId ?? userContext?.userId;
    let resolvedContext = userContext;
    if (!resolvedContext && effectiveUserId) {
        const member = await resolveActiveMemberForUser(businessId, effectiveUserId);
        if (member) {
            resolvedContext = {
                userId: effectiveUserId,
                membershipId: member.id,
                roleCode: member.role?.code,
                isSuperAdmin: false
            };
        }
    }

    if (resolvedContext) {
        const permCheck = await checkToolPermission(toolName, resolvedContext);
        if (!permCheck.allowed) {
            return {
                data: {
                    status: 'FORBIDDEN',
                    mensaje: `No tienes permisos suficientes para ejecutar esta operación o consultar esta información con tu rol actual (${resolvedContext.roleCode || 'Sin rol'}). Solicita acceso a un administrador.`
                }
            };
        }
    }

    const ctx: AiToolExecutionContext = {
        businessId,
        tzOffset,
        defaultDate,
        userId,
        effectiveUserId,
        resolvedContext
    };

    if (toolName === 'recomendar_video_tutorial') {
        const requestedId = Number(args?.videoId);
        const tema = String(args?.tema || '').trim();
        const exact = Number.isFinite(requestedId) && requestedId >= 1 && requestedId <= 36 ? getTutorialById(requestedId) : undefined;
        const matched = exact ? [exact] : matchTutorialVideos(tema, 2);
        const finalVideos = matched.length > 0 ? matched : AI_TUTORIALS_CATALOG.slice(0, 2);
        return {
            data: {
                status: 'OK',
                videosRecomendados: finalVideos.map((v) => ({
                    id: v.id,
                    titulo: v.title,
                    categoria: v.category,
                    descripcion: v.description,
                    ruta: `/tutorials?video=${v.id}`,
                })),
            },
            actions: [
                ...finalVideos.map(buildTutorialNavigateAction),
                { type: 'NAVIGATE', label: '🎓 Abrir Academia de Tutoriales (36 Videos)', url: '/tutorials' },
            ],
        };
    }

    if (toolName === 'navegar_modulo') {
        const rawMod = String(args?.modulo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const routes: Array<{ keys: string[]; url: string; label: string }> = [
            { keys: ['panel', 'inicio', 'overview', 'dashboard'], url: '/overview', label: '🏠 Ir al Panel Principal' },
            { keys: ['pos', 'caja venta', 'vender', 'facturar', 'ventas'], url: '/sales', label: '🛒 Ir a Ventas / POS' },
            { keys: ['inventario', 'productos', 'catalogo', 'stock'], url: '/inventory', label: '📦 Ir a Inventario' },
            { keys: ['movimiento', 'kardex', 'traslado', 'ajuste'], url: '/movements', label: '🔄 Ir a Movimientos (Kardex)' },
            { keys: ['caja', 'cierre', 'arqueo'], url: '/cash-register', label: '🔒 Ir a Cajas Registradoras' },
            { keys: ['cobrar', 'cxc', 'credito venta', 'deudores'], url: '/credits/sales', label: '💳 Ir a Cuentas por Cobrar' },
            { keys: ['pagar', 'cxp', 'credito compra'], url: '/credits/purchases', label: '🧾 Ir a Cuentas por Pagar' },
            { keys: ['orden', 'pedido compra'], url: '/purchase-orders', label: '📋 Ir a Órdenes de Compra' },
            { keys: ['compra'], url: '/purchases', label: '🚚 Ir a Compras' },
            { keys: ['gasto', 'egreso'], url: '/expenses', label: '💸 Ir a Gastos' },
            { keys: ['cliente'], url: '/clients', label: '👥 Ir a Clientes' },
            { keys: ['proveedor'], url: '/suppliers', label: '🏭 Ir a Proveedores' },
            { keys: ['empleado', 'personal', 'usuario'], url: '/employees', label: '🧑‍💼 Ir a Empleados' },
            { keys: ['cotizacion', 'presupuesto'], url: '/quotations', label: '📝 Ir a Presupuestos' },
            { keys: ['financiero', 'rentabilidad', 'utilidad'], url: '/reports/financial', label: '📈 Ir a Reporte Financiero' },
            { keys: ['comision'], url: '/reports/commissions', label: '💼 Ir a Reporte de Comisiones' },
            { keys: ['reporte venta'], url: '/reports/sales', label: '📊 Ir a Reporte de Ventas' },
            { keys: ['reporte inventario'], url: '/reports/inventory', label: '📦 Ir a Reporte de Inventario' },
            { keys: ['reporte compra'], url: '/reports/purchases', label: '🚚 Ir a Reporte de Compras' },
            { keys: ['configuracion', 'tasa', 'impresora', 'ticket', 'politica'], url: '/settings', label: '⚙️ Ir a Configuración' },
            { keys: ['tutorial', 'video', 'academia'], url: '/tutorials', label: '🎓 Abrir Academia de Tutoriales' },
        ];
        const found = routes.find((r) => r.keys.some((k) => rawMod.includes(k))) || routes[0];
        return {
            data: { status: 'OK', destino: found.url, modulo: found.label },
            actions: [{ type: 'NAVIGATE', label: found.label, url: found.url }],
        };
    }

    const executors = [
        executeSalesTool,
        executeInventoryTool,
        executeCollectionsTool,
        executeFinanceTool,
        executeRestaurantTool
    ];

    for (const run of executors) {
        const result = await run(toolName, args, ctx);
        if (result !== null) {
            return result;
        }
    }

    return {
        data: { error: `Herramienta desconocida: ${toolName}` }
    };
}
