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

export const AI_TOOL_DECLARATIONS = [
    ...SALES_TOOL_DECLARATIONS,
    ...INVENTORY_TOOL_DECLARATIONS,
    ...COLLECTIONS_TOOL_DECLARATIONS,
    ...FINANCE_TOOL_DECLARATIONS,
    ...RESTAURANT_TOOL_DECLARATIONS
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
