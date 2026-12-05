import { prisma } from '@/configs';
import { CreateRoleDto, UpdateRoleDto } from './interfaces';
import { permissionService } from '@/modules/aim/permission/permission.service';
import { permissionCache } from '@/utils/permission-cache';

const slugifyRoleCode = (name: string): string => {
  const normalized = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || 'ROL_PERSONALIZADO';
};

const resolveUniqueRoleCode = async (
  baseNameOrCode: string,
  businessId: number | null,
  excludeRoleId?: number,
  client: any = prisma,
): Promise<string> => {
  const baseCode = slugifyRoleCode(baseNameOrCode);
  let candidate = baseCode;
  let suffix = 2;

  while (true) {
    const existing = await client.role.findFirst({
      where: {
        businessId,
        code: candidate,
        ...(excludeRoleId ? { NOT: { id: excludeRoleId } } : {}),
      },
      select: { id: true },
    });
    if (!existing) return candidate;
    candidate = `${baseCode}_${suffix}`;
    suffix += 1;
  }
};

export class RoleService {
  /**
   * Clona de forma perezosa (copy-on-write) los roles globales base para que una tienda
   * tenga sus propios roles y permisos 100% independientes sin afectar a otras tiendas.
   */
  async ensureBusinessRolesInitialized(businessId: number, client?: any): Promise<void> {
    if (!businessId) return;

    const runInit = async (tx: any) => {
      const existingStoreCount = await tx.role.count({
        where: { businessId, code: { not: 'OWNER' } },
      });
      if (existingStoreCount > 0) return;

      const globalTemplates = await tx.role.findMany({
        where: { businessId: null, code: { not: 'OWNER' } },
        include: {
          permissions: { select: { permissionId: true } },
        },
        orderBy: { id: 'asc' },
      });

      for (const tpl of globalTemplates) {
        const clonedRole = await tx.role.create({
          data: {
            businessId,
            name: tpl.name,
            code: tpl.code,
          },
        });

        if (tpl.permissions.length > 0) {
          await tx.rolePermission.createMany({
            data: tpl.permissions.map((p: { permissionId: number }) => ({
              roleId: clonedRole.id,
              permissionId: p.permissionId,
            })),
            skipDuplicates: true,
          });
        }

        // Migrar miembros actuales de esta tienda desde el rol global hacia su nuevo rol propio
        await tx.businessMember.updateMany({
          where: { businessId, roleId: tpl.id },
          data: { roleId: clonedRole.id },
        });
      }
    };

    if (client) {
      await runInit(client);
    } else {
      await prisma.$transaction(async (tx) => {
        await runInit(tx);
      });
    }
    permissionCache.invalidateByPrefix('member:');
    permissionCache.invalidateByPrefix(`biz:${businessId}:`);
  }

  /**
   * Resuelve el rol correspondiente dentro de la tienda si se envió un rol plantilla global.
   */
  async resolveStoreRoleId(businessId: number, requestedRoleId: number): Promise<number | null> {
    await this.ensureBusinessRolesInitialized(businessId);

    const role = await prisma.role.findUnique({
      where: { id: requestedRoleId },
      select: { id: true, code: true, businessId: true },
    });

    if (!role || role.code === 'OWNER') return null;
    if (role.businessId === businessId) return role.id;

    if (role.businessId === null) {
      const storeMatch = await prisma.role.findFirst({
        where: { businessId, code: role.code },
        select: { id: true },
      });
      return storeMatch?.id ?? null;
    }

    return null;
  }

  // 1. CREAR
  async create(data: CreateRoleDto, businessId: number | null = null) {
    try {
      if (businessId) {
        await this.ensureBusinessRolesInitialized(businessId);
      }

      const rawCode = data.code?.trim() ? data.code.trim().toUpperCase() : slugifyRoleCode(data.name);
      if (rawCode === 'OWNER') {
        return {
          message: 'No está permitido crear otro rol de Dueño.',
          status: 400,
          data: null,
        };
      }

      const code = data.code?.trim()
        ? rawCode
        : await resolveUniqueRoleCode(data.name, businessId);

      const role = await prisma.role.create({
        data: {
          name: data.name.trim(),
          code,
          businessId,
        },
      });

      if (Array.isArray(data.permissions) && data.permissions.length > 0) {
        await permissionService.syncRolePermissions(role.id, data.permissions);
      }

      const permissions = await permissionService.getPermissionsByRoleId(role.id);

      return {
        message: 'Rol creado exitosamente',
        status: 201,
        data: {
          ...role,
          permissions,
          memberCount: 0,
        },
      };
    } catch (error) {
      console.error('Error al crear el rol:', error);
      return {
        message: 'Error al crear el rol',
        status: 500,
        data: null,
      };
    }
  }

  // 2. LISTAR ROLES OPERATIVOS (SIN OWNER)
  async findAll(businessId: number | null = null) {
    try {
      if (businessId) {
        await this.ensureBusinessRolesInitialized(businessId);
      }

      const roles = await prisma.role.findMany({
        where: {
          businessId,
          code: { not: 'OWNER' },
        },
        include: {
          _count: {
            select: {
              members: businessId
                ? { where: { businessId, isActive: true } }
                : true,
            },
          },
        },
        orderBy: { id: 'asc' },
      });

      if (roles.length === 0) {
        return {
          message: 'No hay roles disponibles',
          status: 404,
          data: [],
        };
      }

      const rolesWithPermissions = await Promise.all(
        roles.map(async ({ _count, ...role }) => ({
          ...role,
          permissions: await permissionService.getPermissionsByRoleId(role.id),
          memberCount: _count.members,
        })),
      );

      return {
        message: 'Roles obtenidos exitosamente',
        status: 200,
        data: rolesWithPermissions,
      };
    } catch (error) {
      console.error('Error al obtener los roles:', error);
      return {
        message: 'Error al obtener los roles',
        status: 500,
        data: null,
      };
    }
  }

  // 2.1 LISTAR TODOS (INCLUYENDO OWNER PARA MATRIZ DE PERMISOS)
  async findAllWithOwner(businessId: number | null = null) {
    try {
      if (businessId) {
        await this.ensureBusinessRolesInitialized(businessId);

        const [ownerRole, storeRoles] = await Promise.all([
          prisma.role.findFirst({
            where: { businessId: null, code: 'OWNER' },
          }),
          prisma.role.findMany({
            where: { businessId, code: { not: 'OWNER' } },
            include: {
              _count: {
                select: {
                  members: { where: { businessId, isActive: true } },
                },
              },
            },
            orderBy: { id: 'asc' },
          }),
        ]);

        const combined = [
          ...(ownerRole ? [{ ...ownerRole, _count: { members: 1 }, isReadOnly: true }] : []),
          ...storeRoles.map((r) => ({ ...r, isReadOnly: false })),
        ];

        const rolesWithPermissions = await Promise.all(
          combined.map(async ({ _count, ...role }) => ({
            ...role,
            permissions: await permissionService.getPermissionsByRoleId(role.id),
            memberCount: _count.members,
          })),
        );

        return {
          message: 'Roles obtenidos exitosamente',
          status: 200,
          data: rolesWithPermissions,
        };
      }

      const roles = await prisma.role.findMany({
        where: { businessId: null },
        include: {
          _count: { select: { members: true } },
        },
        orderBy: { id: 'asc' },
      });

      if (roles.length === 0) {
        return {
          message: 'No hay roles disponibles',
          status: 404,
          data: [],
        };
      }

      const rolesWithPermissions = await Promise.all(
        roles.map(async ({ _count, ...role }) => ({
          ...role,
          permissions: await permissionService.getPermissionsByRoleId(role.id),
          memberCount: _count.members,
        })),
      );

      return {
        message: 'Roles obtenidos exitosamente',
        status: 200,
        data: rolesWithPermissions,
      };
    } catch (error) {
      console.error('Error al obtener los roles:', error);
      return {
        message: 'Error al obtener los roles',
        status: 500,
        data: null,
      };
    }
  }

  // 3. BUSCAR UNO
  async findOne(id: number, businessId: number | null = null) {
    try {
      const role = await prisma.role.findUnique({ where: { id } });

      if (!role || (businessId !== null && role.businessId !== businessId)) {
        return {
          message: 'Rol no encontrado',
          status: 404,
          data: null,
        };
      }

      const permissions = await permissionService.getPermissionsByRoleId(role.id);

      return {
        message: 'Rol obtenido exitosamente',
        status: 200,
        data: {
          ...role,
          permissions,
        },
      };
    } catch (error) {
      console.error('Error al obtener el rol:', error);
      return {
        message: 'Error al obtener el rol',
        status: 500,
        data: null,
      };
    }
  }

  // 4. ACTUALIZAR
  async update(id: number, data: UpdateRoleDto, businessId: number | null = null) {
    try {
      const previousRole = await prisma.role.findUnique({ where: { id } });

      if (!previousRole) {
        return {
          message: 'Rol no encontrado',
          status: 404,
          data: null,
        };
      }

      if (businessId !== null) {
        if (previousRole.code === 'OWNER' || previousRole.businessId !== businessId) {
          return {
            message: 'No tienes permiso para modificar este rol.',
            status: 403,
            data: null,
          };
        }
      } else if (previousRole.businessId !== null) {
        return {
          message: 'Este rol pertenece a una tienda específica y solo puede editarse desde esa tienda.',
          status: 403,
          data: null,
        };
      }

      const { permissions, ...rawRoleData } = data;
      const roleData: { name?: string; code?: string } = {};
      if (rawRoleData.name !== undefined) {
        roleData.name = rawRoleData.name.trim();
      }
      if (rawRoleData.code !== undefined && rawRoleData.code.trim()) {
        roleData.code = rawRoleData.code.trim().toUpperCase();
      }

      const updatedRole = Object.keys(roleData).length > 0
        ? await prisma.role.update({
            where: { id },
            data: roleData,
          })
        : previousRole;

      permissionCache.invalidate(`roleId:${id}`);
      permissionCache.invalidateByPrefix('member:');
      if (previousRole.code) {
        permissionCache.invalidate(
          previousRole.businessId
            ? `biz:${previousRole.businessId}:code:${previousRole.code}`
            : `global:code:${previousRole.code}`,
        );
      }

      if (permissions) {
        await permissionService.syncRolePermissions(id, permissions);
      }

      const latestPermissions = await permissionService.getPermissionsByRoleId(id);

      return {
        message: 'Rol actualizado exitosamente',
        status: 200,
        data: {
          ...updatedRole,
          permissions: latestPermissions,
        },
      };
    } catch (error) {
      console.error('Error al actualizar el rol:', error);
      return {
        message: 'Error al actualizar el rol',
        status: 500,
        data: null,
      };
    }
  }

  // 5. ELIMINAR (Con protección de integridad y scoping por tienda)
  async remove(id: number, businessId: number | null = null) {
    try {
      const role = await prisma.role.findUnique({ where: { id } });

      if (!role) {
        return {
          message: 'Rol no encontrado',
          status: 404,
          data: null,
        };
      }

      if (role.code === 'OWNER') {
        return {
          message: 'El rol de Dueño no puede eliminarse.',
          status: 403,
          data: null,
        };
      }

      if (businessId !== null && role.businessId !== businessId) {
        return {
          message: 'No tienes permiso para eliminar este rol.',
          status: 403,
          data: null,
        };
      }

      if (businessId === null && role.businessId !== null) {
        return {
          message: 'Este rol pertenece a una tienda específica.',
          status: 403,
          data: null,
        };
      }

      const assignedCount = await prisma.businessMember.count({
        where: { roleId: id },
      });

      if (assignedCount > 0) {
        return {
          message: `No se puede eliminar este rol porque tiene ${assignedCount} colaborador(es) asignado(s). Reasigna primero su rol.`,
          status: 400,
          data: null,
        };
      }

      await prisma.role.delete({ where: { id } });

      permissionCache.invalidate(`roleId:${id}`);
      permissionCache.invalidateByPrefix('member:');

      return {
        message: 'Rol eliminado exitosamente',
        status: 200,
        data: null,
      };
    } catch (error) {
      console.error('Error al eliminar el rol:', error);
      return {
        message: 'Error al eliminar el rol',
        status: 500,
        data: null,
      };
    }
  }
}

export const roleService = new RoleService();
