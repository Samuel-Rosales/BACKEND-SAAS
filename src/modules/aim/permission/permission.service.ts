import { prisma } from '@/configs';
import { permissionCache } from '@/utils/permission-cache';
import type { BusinessPermissionCode } from '@/data/aim/role-permissions.data';
import type { PermissionModule } from '@prisma/client';

export interface AccessCheckOptions {
  roleId?: number;
  businessId?: number;
  memberId?: number;
}

export class PermissionService {
  async getPermissionsByRoleId(roleId: number): Promise<BusinessPermissionCode[]> {
    if (!roleId) return [];

    const cacheKey = `roleId:${roleId}`;
    const cached = permissionCache.get(cacheKey);
    if (cached) return cached as BusinessPermissionCode[];

    const role = await prisma.role.findUnique({
      where: { id: roleId },
      select: {
        permissions: {
          select: {
            permission: {
              select: { code: true },
            },
          },
        },
      },
    });

    const permissions = role?.permissions.map((item) => item.permission.code) ?? [];
    permissionCache.set(cacheKey, permissions);
    return permissions as BusinessPermissionCode[];
  }

  async getRolePermissions(roleCode: string, businessId?: number): Promise<BusinessPermissionCode[]> {
    const normalizedRoleCode = roleCode.trim().toUpperCase();
    if (!normalizedRoleCode) return [];

    const cacheKey = businessId ? `biz:${businessId}:code:${normalizedRoleCode}` : `global:code:${normalizedRoleCode}`;
    const cached = permissionCache.get(cacheKey);
    if (cached) return cached as BusinessPermissionCode[];

    let role = businessId
      ? await prisma.role.findFirst({
          where: { businessId, code: normalizedRoleCode },
          select: { id: true },
        })
      : null;

    if (!role) {
      role = await prisma.role.findFirst({
        where: { businessId: null, code: normalizedRoleCode },
        select: { id: true },
      });
    }

    if (!role) return [];

    const permissions = await this.getPermissionsByRoleId(role.id);
    permissionCache.set(cacheKey, permissions);
    return permissions;
  }

  async getEffectivePermissionsForMember(memberId: number): Promise<BusinessPermissionCode[]> {
    if (!memberId) return [];

    const cacheKey = `member:${memberId}`;
    const cached = permissionCache.get(cacheKey);
    if (cached) return cached as BusinessPermissionCode[];

    const member = await prisma.businessMember.findUnique({
      where: { id: memberId },
      select: {
        id: true,
        isActive: true,
        roleId: true,
        role: { select: { code: true } },
        memberPermissions: {
          select: {
            granted: true,
            permission: { select: { code: true } },
          },
        },
      },
    });

    if (!member || !member.isActive) return [];

    const basePermissions = await this.getPermissionsByRoleId(member.roleId);
    if (member.role.code === 'OWNER') {
      permissionCache.set(cacheKey, basePermissions);
      return basePermissions;
    }

    const effectiveSet = new Set<string>(basePermissions);
    for (const override of member.memberPermissions) {
      if (override.granted) {
        effectiveSet.add(override.permission.code);
      } else {
        effectiveSet.delete(override.permission.code);
      }
    }

    const effective = Array.from(effectiveSet) as BusinessPermissionCode[];
    permissionCache.set(cacheKey, effective);
    return effective;
  }

  async canAccess(
    roleCode: string,
    permission: BusinessPermissionCode | BusinessPermissionCode[],
    isSuperAdmin = false,
    options?: AccessCheckOptions,
  ): Promise<boolean> {
    if (isSuperAdmin) return true;

    let permissions: BusinessPermissionCode[];
    if (options?.memberId) {
      permissions = await this.getEffectivePermissionsForMember(options.memberId);
    } else if (options?.roleId) {
      permissions = await this.getPermissionsByRoleId(options.roleId);
    } else {
      permissions = await this.getRolePermissions(roleCode, options?.businessId);
    }

    if (Array.isArray(permission)) {
      return permission.some((p) => permissions.includes(p));
    }
    return permissions.includes(permission);
  }

  async syncRolePermissions(roleId: number, permissionCodes: string[]): Promise<void> {
    const role = await prisma.role.findUnique({
      where: { id: roleId },
      select: { code: true, businessId: true },
    });

    const permissions = await prisma.permission.findMany({
      where: { code: { in: permissionCodes } },
      select: { id: true },
    });

    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { roleId } }),
      prisma.rolePermission.createMany({
        data: permissions.map((perm) => ({
          roleId,
          permissionId: perm.id,
        })),
        skipDuplicates: true,
      }),
    ]);

    permissionCache.invalidate(`roleId:${roleId}`);
    permissionCache.invalidateByPrefix('member:');
    if (role?.code) {
      permissionCache.invalidate(
        role.businessId ? `biz:${role.businessId}:code:${role.code}` : `global:code:${role.code}`
      );
      if (!role.businessId) {
        permissionCache.invalidateByPrefix('biz:');
      }
    }
  }

  async getMemberPermissionDetails(businessId: number, memberId: number) {
    try {
      const member = await prisma.businessMember.findFirst({
        where: { id: memberId, businessId },
        include: {
          user: { select: { id: true, name: true, ci: true } },
          role: { select: { id: true, name: true, code: true } },
          memberPermissions: {
            select: {
              granted: true,
              permission: { select: { code: true } },
            },
          },
        },
      });

      if (!member) {
        return { message: 'Empleado no encontrado.', status: 404, data: null };
      }

      const basePermissions = await this.getPermissionsByRoleId(member.roleId);
      const grantedOverrides = member.memberPermissions
        .filter((mp) => mp.granted)
        .map((mp) => mp.permission.code);
      const revokedOverrides = member.memberPermissions
        .filter((mp) => !mp.granted)
        .map((mp) => mp.permission.code);
      const effectivePermissions = await this.getEffectivePermissionsForMember(member.id);

      return {
        message: 'Permisos del usuario obtenidos exitosamente',
        status: 200,
        data: {
          memberId: member.id,
          user: member.user,
          role: member.role,
          basePermissions,
          effectivePermissions,
          grantedOverrides,
          revokedOverrides,
          hasCustomPermissions: member.memberPermissions.length > 0,
        },
      };
    } catch (error) {
      console.error('Error al obtener permisos del usuario:', error);
      return { message: 'Error al obtener permisos del usuario', status: 500, data: null };
    }
  }

  async updateMemberPermissions(
    businessId: number,
    memberId: number,
    payload: { permissionCodes?: string[]; resetToRole?: boolean },
  ) {
    try {
      const member = await prisma.businessMember.findFirst({
        where: { id: memberId, businessId },
        include: {
          role: { select: { id: true, code: true, name: true } },
        },
      });

      if (!member) {
        return { message: 'Empleado no encontrado en este negocio.', status: 404, data: null };
      }

      if (member.role.code === 'OWNER') {
        return {
          message: 'Los permisos del dueño del negocio están protegidos y tienen acceso total.',
          status: 403,
          data: null,
        };
      }

      if (payload.resetToRole) {
        await prisma.businessMemberPermission.deleteMany({ where: { memberId } });
        permissionCache.invalidate(`member:${memberId}`);
        return this.getMemberPermissionDetails(businessId, memberId);
      }

      const desiredCodes = new Set((payload.permissionCodes || []).map((c) => String(c).trim()));
      const basePermissions = await this.getPermissionsByRoleId(member.roleId);
      const baseSet = new Set<string>(basePermissions);

      const allPerms = await prisma.permission.findMany({
        select: { id: true, code: true },
      });
      const codeToId = new Map<string, number>(allPerms.map((p) => [p.code, p.id]));

      const overrides: Array<{ memberId: number; permissionId: number; granted: boolean }> = [];
      for (const perm of allPerms) {
        const inDesired = desiredCodes.has(perm.code);
        const inBase = baseSet.has(perm.code);
        if (inDesired && !inBase) {
          overrides.push({ memberId, permissionId: perm.id, granted: true });
        } else if (!inDesired && inBase) {
          overrides.push({ memberId, permissionId: perm.id, granted: false });
        }
      }

      // Verify only valid codes requested if any invalid exist, ignoring unknown silently is safe because we iterate DB allPerms
      void codeToId;

      await prisma.$transaction([
        prisma.businessMemberPermission.deleteMany({ where: { memberId } }),
        ...(overrides.length > 0
          ? [
              prisma.businessMemberPermission.createMany({
                data: overrides,
                skipDuplicates: true,
              }),
            ]
          : []),
      ]);

      permissionCache.invalidate(`member:${memberId}`);
      return this.getMemberPermissionDetails(businessId, memberId);
    } catch (error) {
      console.error('Error al actualizar permisos del usuario:', error);
      return { message: 'Error al actualizar permisos del usuario', status: 500, data: null };
    }
  }

  async findAll() {
    try {
      const permissions = await prisma.permission.findMany({
        orderBy: [{ module: 'asc' }, { code: 'asc' }],
      });

      const groupedByModule = permissions.reduce((acc, permission) => {
        const module = permission.module as PermissionModule;
        if (!acc[module]) {
          acc[module] = [];
        }
        acc[module].push({
          id: permission.id,
          code: permission.code,
          name: permission.name,
          description: permission.description,
        });
        return acc;
      }, {} as Record<PermissionModule, Array<{ id: number; code: string; name: string; description: string | null }>>);

      return {
        message: 'Permisos obtenidos exitosamente',
        status: 200,
        data: groupedByModule,
      };
    } catch (error) {
      console.error('Error al obtener los permisos:', error);
      return {
        message: 'Error al obtener los permisos',
        status: 500,
        data: null,
      };
    }
  }
}

export const permissionService = new PermissionService();
