import type { BusinessPermissionCode } from "@/data/aim/role-permissions.data";
import { permissionService, type AccessCheckOptions } from "@/modules/aim/permission/permission.service";

export const getRolePermissions = async (
  roleCode: string,
  businessId?: number,
): Promise<BusinessPermissionCode[]> => {
  return permissionService.getRolePermissions(roleCode, businessId);
};

export const canAccessBusinessPermission = async (
  roleCode: string,
  permission: BusinessPermissionCode | BusinessPermissionCode[],
  isSuperAdmin = false,
  options?: AccessCheckOptions,
): Promise<boolean> => {
  return permissionService.canAccess(roleCode, permission, isSuperAdmin, options);
};
