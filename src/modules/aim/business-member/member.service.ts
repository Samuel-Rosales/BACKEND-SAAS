import { prisma } from '@/configs';
import { AddMemberInterface, UpdateMemberInterface } from './interfaces/index';
import bcrypt from 'bcryptjs';
import { roleService } from '@/modules/aim/role/role.service';
import { permissionCache } from '@/utils/permission-cache';

export class MemberService {

    async addMember(businessId: number, data: AddMemberInterface) {
        return await prisma.$transaction(async (tx) => {
            try {
                const business = await tx.business.findUnique({ where: { id: businessId } });

                if (!business) {
                    return { message: 'Negocio no encontrado', status: 404, data: null };
                }

                let user = await tx.user.findUnique({ where: { ci: data.ci } });
                const rawPassword = typeof data.password === 'string' && data.password.trim().length > 0
                    ? data.password.trim()
                    : '';

                if (!user) {
                    const salt = await bcrypt.genSalt(10);
                    const hashedPassword = await bcrypt.hash(rawPassword || data.ci, salt);

                    user = await tx.user.create({
                        data: {
                            ci: data.ci,
                            name: data.name,
                            password: hashedPassword
                        }
                    });
                } else if (rawPassword) {
                    // Solo actualizamos clave si el usuario no tiene membresías activas en otros negocios
                    const activeMembershipsCount = await tx.businessMember.count({
                        where: { userId: user.id, isActive: true }
                    });
                    if (activeMembershipsCount === 0) {
                        const salt = await bcrypt.genSalt(10);
                        const hashedPassword = await bcrypt.hash(rawPassword, salt);
                        await tx.user.update({
                            where: { id: user.id },
                            data: { password: hashedPassword }
                        });
                    }
                }

                if (!user) {
                    return { message: 'Error al crear el usuario', status: 400, data: null };
                }

                const existingMember = await tx.businessMember.findFirst({
                    where: { businessId, userId: user.id }
                });

                if (existingMember) {
                    return {
                        message: `El usuario ${user.name} ya es parte de tu equipo.`,
                        status: 400,
                        data: null
                    };
                }

                // Validación de Plan PREMIUM para comisiones
                let commissionValue = 0;
                if (data.commissionPercentage && Number(data.commissionPercentage) > 0) {
                    const subscription = await tx.subscription.findUnique({
                        where: { businessId },
                        include: { plan: true }
                    });
                    const isPremiumOrEnterprise = subscription && (
                        subscription.planType === 'PREMIUM' ||
                        subscription.planType === 'ENTERPRISE' ||
                        subscription.plan?.name?.toUpperCase().includes('PREMIUM') ||
                        subscription.plan?.name?.toUpperCase().includes('ENTERPRISE')
                    );
                    if (!isPremiumOrEnterprise) {
                        return {
                            status: 403,
                            message: 'La asignación de comisiones de venta es una función exclusiva del Plan PREMIUM.',
                            data: null
                        };
                    }
                    commissionValue = Number(data.commissionPercentage);
                }

                const resolvedRoleId = await roleService.resolveStoreRoleId(businessId, data.roleId);
                if (!resolvedRoleId) {
                    return {
                        message: 'El rol seleccionado no es válido para esta empresa.',
                        status: 400,
                        data: null
                    };
                }

                const newMember = await tx.businessMember.create({
                    data: {
                        businessId,
                        userId: user.id,
                        roleId: resolvedRoleId,
                        isActive: true,
                        commissionPercentage: commissionValue
                    },
                    include: {
                        user: { select: { id: true, name: true, ci: true } },
                        role: true
                    }
                });

                return {
                    data: newMember,
                    message: 'Miembro creado exitosamente',
                    status: 201,
                };
            } catch (error) {
                console.error('Error al crear el miembro:', error);
                return { message: 'Por favor contacte al administrador', status: 500, data: null };
            }
        });
    }

    async findAll(businessId: number, query?: { page?: number, limit?: number }) {
        try {
            await roleService.ensureBusinessRolesInitialized(businessId);

            const page = Number(query?.page) || 1;
            const limit = Number(query?.limit) || 20;
            const skip = (page - 1) * limit;

            const members = await prisma.businessMember.findMany({
                where: { businessId },
                include: {
                    user: { select: { id: true, name: true, ci: true } },
                    role: { select: { id: true, code: true, name: true } },
                    _count: { select: { memberPermissions: true } }
                },
                orderBy: { joinedAt: 'desc' }
            });

            const onlyEmployees = members
                .filter(member => member.role.code !== 'OWNER')
                .map(({ _count, ...member }) => ({
                    ...member,
                    hasCustomPermissions: _count.memberPermissions > 0
                }));
            const paginatedEmployees = onlyEmployees.slice(skip, skip + limit);

            if (onlyEmployees.length === 0) {
                return {
                    message: 'No hay empleados registrados',
                    status: 200,
                    data: [],
                    pagination: { page, limit, total: 0, totalPages: 0 }
                };
            }

            return {
                message: 'Miembros obtenidos exitosamente',
                status: 200,
                data: paginatedEmployees,
                pagination: {
                    page,
                    limit,
                    total: onlyEmployees.length,
                    totalPages: Math.ceil(onlyEmployees.length / limit)
                }
            };
        } catch (error) {
            console.error('Error al obtener los miembros:', error);
            return { message: 'Por favor contacte al administrador', status: 500, data: null };
        }
    }

    async findOne(businessId: number, memberId: number) {
        try {
            const member = await prisma.businessMember.findFirst({
                where: { id: memberId, businessId },
                include: {
                    user: { select: { id: true, name: true, ci: true } },
                    role: { select: { code: true, name: true } }
                }
            });

            if (!member) {
                return { message: 'Empleado no encontrado.', status: 404, data: null };
            }

            return { message: 'Empleado obtenido exitosamente', status: 200, data: member };
        } catch (error) {
            console.error('Error al obtener el empleado:', error);
            return { message: 'Error al obtener el empleado', status: 500, data: null };
        }
    }

    async update(businessId: number, memberId: number, data: UpdateMemberInterface) {
        try {
            const existingMember = await prisma.businessMember.findFirst({
                where: { id: memberId, businessId },
                include: {
                    role: { select: { id: true, code: true, name: true } },
                    user: { select: { id: true, name: true, ci: true, isSuperAdmin: true } },
                },
            });

            if (!existingMember) {
                return { message: 'Empleado no encontrado.', status: 404, data: null };
            }

            if (data.commissionPercentage !== undefined && Number(data.commissionPercentage) > 0) {
                const subscription = await prisma.subscription.findUnique({
                    where: { businessId },
                    include: { plan: true }
                });
                const isPremiumOrEnterprise = subscription && (
                    subscription.planType === 'PREMIUM' ||
                    subscription.planType === 'ENTERPRISE' ||
                    subscription.plan?.name?.toUpperCase().includes('PREMIUM') ||
                    subscription.plan?.name?.toUpperCase().includes('ENTERPRISE')
                );
                if (!isPremiumOrEnterprise) {
                    return {
                        status: 403,
                        message: 'La asignación de comisiones de venta es una función exclusiva del Plan PREMIUM.',
                        data: null
                    };
                }
            }

            const trimmedName = typeof data.name === 'string' ? data.name.trim() : undefined;
            if (trimmedName !== undefined && (existingMember.role?.code === 'OWNER' || existingMember.user?.isSuperAdmin)) {
                return {
                    status: 403,
                    message: 'No puedes modificar el nombre de un Dueño o Super Administrador desde empleados.',
                    data: null
                };
            }

            const memberUpdatePayload: {
                roleId?: number;
                isActive?: boolean;
                commissionPercentage?: number;
            } = {};
            if (data.isActive !== undefined) memberUpdatePayload.isActive = data.isActive;
            if (data.commissionPercentage !== undefined) memberUpdatePayload.commissionPercentage = data.commissionPercentage;

            if (data.roleId !== undefined) {
                const resolvedRoleId = await roleService.resolveStoreRoleId(businessId, data.roleId);
                if (!resolvedRoleId) {
                    return {
                        message: 'El rol seleccionado no es válido para esta empresa.',
                        status: 400,
                        data: null
                    };
                }
                memberUpdatePayload.roleId = resolvedRoleId;
            }

            const member = await prisma.$transaction(async (tx) => {
                if (trimmedName && trimmedName !== existingMember.user.name) {
                    await tx.user.update({
                        where: { id: existingMember.userId },
                        data: { name: trimmedName },
                    });
                }

                await tx.businessMember.update({
                    where: { id: memberId },
                    data: memberUpdatePayload,
                });

                return tx.businessMember.findUnique({
                    where: { id: memberId },
                    include: {
                        role: true,
                        user: { select: { id: true, name: true, ci: true } },
                    },
                });
            });

            permissionCache.invalidate(`member:${memberId}`);

            return {
                message: 'Miembro actualizado exitosamente',
                status: 200,
                data: member
            };
        } catch (error) {
            console.error('Error al actualizar el miembro:', error);
            return { message: 'Error al actualizar el miembro', status: 500, data: null };
        }
    }

    async remove(businessId: number, memberId: number) {
        const { data, message, status } = await this.findOne(businessId, memberId);

        if (!data) {
            return { message, status, data: null };
        }

        try {
            // Soft-delete: desactivar en lugar de eliminar físicamente
            // así se mantiene el historial de transacciones en CashRegister
            const deactivatedMember = await prisma.businessMember.update({
                where: { id: memberId },
                data: { isActive: false }
            });
            permissionCache.invalidate(`member:${memberId}`);
            return { message: 'Miembro eliminado exitosamente', status: 200, data: deactivatedMember };
        } catch (error) {
            console.error('Error al eliminar el miembro:', error);
            return { message: 'Error al eliminar el miembro', status: 500, data: null };
        }
    }
}
