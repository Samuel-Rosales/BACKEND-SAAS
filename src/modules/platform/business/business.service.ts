import { findConflictingBusinessBySlug } from '@/modules/store/store.service';
import { prisma } from '@/configs';
import { CreateBusinessInterface, UpdateBusinessInterface, UpdateExchangeConfigInterface } from './interfaces';
import { PlanType, SubStatus, ExchangeRateStrategy } from '@prisma/client'; // Importamos Enums de Prisma
import { BusinessError, resolveBusinessExchangeRate, canAccessBusinessPermission, getRolePermissions } from '@/utils';
import { BusinessPermissionCode } from '@/data/aim/role-permissions.data';
import { permissionService } from '@/modules/aim/permission/permission.service';
import { roleService } from '@/modules/aim/role/role.service';
import { HashId } from '@/utils/hash-id';
import { v2 as cloudinary } from 'cloudinary';

export class BusinessService {

  private async isSuperAdminUser(userId: number): Promise<boolean> {
    if (!userId) return false;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { isSuperAdmin: true }
    });
    return Boolean(user?.isSuperAdmin);
  }

  private async ensurePlanByCode(tx: any, code: string) {
    const existing = await tx.subscriptionPlan.findUnique({ where: { code } });
    if (existing) return existing;

    const created = await tx.subscriptionPlan.create({
      data: {
        code,
        name: code,
        priceMonthly: 0 as any,
        isActive: true,
      },
    });

    const monthsOptions = [1, 3, 6, 12];
    await tx.subscriptionPlanPrice.createMany({
      data: monthsOptions.map((months: number) => ({
        planId: created.id,
        months,
        price: (Number(created.priceMonthly) * months) as any,
        isActive: true,
      })),
      skipDuplicates: true,
    });

    return created;
  }

  // 1. CREAR NEGOCIO + SUSCRIPCIÓN + MIEMBRO ADMIN
  async create(userId: number, data: CreateBusinessInterface) {

    return await prisma.$transaction(async (tx) => {
      try {
        // A. Buscar el rol OWNER para asignarlo
        // (Si no tienes seeds, esto fallará. Asegúrate de tener roles en DB)
        const adminRole = await tx.role.findFirst({
          where: { businessId: null, code: 'OWNER' }
        });

        if (!adminRole) {
          return {
            message: 'Error interno: El rol OWNER no está configurado en el sistema.',
            status: 500,
            data: null
          };
        }

        // B. Validar nombre / enlace único de tienda (ninguna tienda puede repetirse)
        const nameConflict = await findConflictingBusinessBySlug(data.name, undefined, tx);
        if (nameConflict) {
          return {
            message: 'Ya existe una tienda registrada con ese nombre o enlace. Por favor elige un nombre distinto.',
            status: 409,
            data: null
          };
        }

        // C. Crear el Negocio
        const trialPlan = await this.ensurePlanByCode(tx, PlanType.TRIAL);
        const newBusiness = await tx.business.create({
          data: {
            name: data.name,
            address: data.address,
            logoUrl: data.logoUrl,
            businessCategoryId: data.businessCategoryId,
            rateStrategy: ExchangeRateStrategy.API_BCV,
            // C. Crear la relación BusinessMember automáticamente
            members: {
              create: {
                userId: userId,
                roleId: adminRole.id,
                isActive: true
              }
            },
            // E. Crear un Depósito por defecto
            depots: {
              create: {
                name: 'Almacén Principal',
                location: '',
                isActive: true
              }
            },
            // D. Crear la Suscripción Trial automáticamente
            subscription: {
              create: {
                planType: PlanType.TRIAL,
                planId: trialPlan.id,
                status: SubStatus.ACTIVE,
                startDate: new Date(),
                endDate: new Date(new Date().setDate(new Date().getDate() + 7)), // 7 días de prueba
                lastPaymentRef: 'TRIAL_START'
              }
            }
          },
          include: {
            subscription: true,
            businessCategory: { select: { id: true, name: true } },
            members: {
              where: { userId },
              select: {
                role: { select: { id: true, name: true, code: true } }
              }
            }
          }
        });

        // F. Clonar roles base independientes para esta nueva tienda
        await roleService.ensureBusinessRolesInitialized(newBusiness.id, tx);

        const formattedBusiness = {
          ...newBusiness,
          memberRole: newBusiness.members[0]?.role?.name || 'Miembro'
        };

        // Codificar ID interno a hashId para uso externo
        const hashId = new HashId();
        (formattedBusiness as any).id = hashId.encode(newBusiness.id);

        return {
          message: 'Negocio creado exitosamente',
          status: 201,
          data: formattedBusiness
        };
      } catch (error) {
        console.error('Error al crear el negocio:', error);
        return {
          message: 'Por favor contacte al administrador',
          status: 500,
          data: null
        };
      }
    });
  }

  // 2. LISTAR NEGOCIOS DEL USUARIO (Mis Empresas)
  async findAllByUser(userId: number) {

    try {
      const isSuperAdmin = await this.isSuperAdminUser(userId);

      const businesses = await prisma.business.findMany({
        where: isSuperAdmin
          ? undefined
          : {
              members: {
                some: { userId: userId, isActive: true } // Solo donde soy miembro activo
              }
            },
        include: {
          subscription: { select: { status: true, planType: true, endDate: true } },
          members: { where: { userId: userId, isActive: true }, select: { role: { select: { name: true } } } },
          businessCategory: { select: { name: true } }
        },
        orderBy: { id: 'asc' }
      });

      if (!businesses) {
        return {
          message: 'No se encontraron negocios.',
          status: 404,
          data: null
        };
      }

      if (businesses.length === 0) {
        return {
          message: 'No hay negocios registrados.',
          status: 404,
          data: null
        };
      }

      // Desactivación automática al vuelo: si alguna suscripción activa ya expiró, marcarla PAST_DUE
      const now = new Date();
      const expiredBizIds = businesses
        .filter(b => !b.billingExempt && !b.isWarehouseHub && b.subscription && b.subscription.status === 'ACTIVE' && new Date(b.subscription.endDate) < now)
        .map(b => b.id);

      if (expiredBizIds.length > 0) {
        await prisma.subscription.updateMany({
          where: { businessId: { in: expiredBizIds } },
          data: { status: 'PAST_DUE' }
        });
        businesses.forEach(b => {
          if (b.subscription && expiredBizIds.includes(b.id)) {
            b.subscription.status = 'PAST_DUE';
          }
        });
      }

      const formattedBusinesses = businesses.map(business => {
        const memberRole = business.members[0]?.role?.name || (isSuperAdmin ? 'Dueño' : 'Miembro');
        const hashId = new HashId();
        const hashedId = hashId.encode(business.id);
        // console.log(`Negocio ID: ${business.id} => Hashed ID: ${hashedId}`);
        const isExempt = Boolean(business.billingExempt || business.isWarehouseHub);
        const subscription = isExempt
          ? (business.subscription && business.subscription.status === 'ACTIVE'
              ? business.subscription
              : { status: 'ACTIVE', planType: 'ENTERPRISE', endDate: new Date('2099-12-31T23:59:59.000Z') })
          : business.subscription;

        return {
          ...business,
          subscription,
          memberRole: memberRole,
          id: hashedId
        };
      });

      return {
        message: 'Negocios obtenidos exitosamente',
        status: 200,
        data: formattedBusinesses
      };

    } catch (error) {

      console.error('Error al obtener los negocios:', error);

      return {
        message: 'Por favor contacte al administrador',
        status: 500,
        data: null
      };
    }
  }

  async findOne(businessId: number, userId: number) {
      try {
          const isSuperAdmin = await this.isSuperAdminUser(userId);

          // 1. Buscamos el negocio y el rol del usuario
          // QUITAMOS el include de exchangeRates porque esa lógica estaba mal
          const business = await prisma.business.findFirst({
              where: isSuperAdmin
                  ? { id: businessId }
                  : {
                      id: businessId,
                      members: {
                          some: { userId: userId, isActive: true }
                      }
                  },
              include: {
                  members: {
                      where: { userId: userId, isActive: true },
                      select: { id: true, role: { select: { id: true, name: true, code: true } } }
                  },
                  subscription: { select: { status: true, planType: true, endDate: true } },
                  businessCategory: { select: { name: true, isRestaurant: true } },
                  subscriptionPayments: {},
                  // ❌ Eliminamos exchangeRates de aquí.
                  // No podemos confiar en una simple relación de base de datos 
                  // para una lógica de negocio condicional.
              }
          });

          if (!business) {
              return {
                  message: 'Empresa no encontrada o no tienes acceso.',
                  status: 404,
                  data: null
              };
          }

          // Desactivación al vuelo si la fecha ya expiró (salvo si es exento o warehouse hub)
          const isBillingExempt = Boolean(business.billingExempt || business.isWarehouseHub);
          if (!isBillingExempt && business.subscription && business.subscription.status === 'ACTIVE' && new Date(business.subscription.endDate) < new Date()) {
              await prisma.subscription.update({
                  where: { businessId: business.id },
                  data: { status: 'PAST_DUE' }
              });
              business.subscription.status = 'PAST_DUE';
          }
          if (isBillingExempt && (!business.subscription || business.subscription.status !== 'ACTIVE')) {
              (business as any).subscription = {
                  status: 'ACTIVE',
                  planType: 'ENTERPRISE',
                  endDate: new Date('2099-12-31T23:59:59.000Z')
              };
          }

          // 2. Resolvemos la tasa REAL usando tu función inteligente
          // Esto buscará BCV (Global) o Manual según la configuración del negocio
          let activeRate = null;
          try {
              activeRate = await resolveBusinessExchangeRate(business.id);
          } catch (e) {
              console.warn(`Advertencia: Negocio ${businessId} sin tasa activa.`);
              // No lanzamos error 500 para no bloquear el acceso al dashboard,
              // pero enviamos null o una tasa por defecto.
          }

          // 3. Formateamos la respuesta
          const activeMember = business.members[0];
          const memberRoleCode = activeMember?.role?.code || (isSuperAdmin ? 'OWNER' : null);
          const memberPermissions = activeMember?.id
              ? await permissionService.getEffectivePermissionsForMember(activeMember.id)
              : (isSuperAdmin ? await getRolePermissions('OWNER') : []);

          const formattedBusiness = {
              ...business,
              memberRole: activeMember?.role?.name || (isSuperAdmin ? 'Dueño' : 'Miembro'),
              memberRoleCode,
              memberPermissions,
              isSuperAdmin,
              isRestaurant: business.businessCategory.isRestaurant,
              enableCopCurrency: (business as any).enableCopCurrency ?? false,
              copExchangeRate: (business as any).copExchangeRate ? Number((business as any).copExchangeRate) : 4000.0,
              
              // Inyectamos la tasa correcta calculada
              // Lo enviamos como un objeto único o array según lo espere tu frontend
              currentExchangeRate: activeRate ? {
                  id: activeRate.id,
                  rate: Number(activeRate.rate),
                  source: activeRate.source,
                  lastUpdate: activeRate.createdAt
              } : null
          };

          return {
              message: 'Empresa obtenida exitosamente',
              status: 200,
              data: formattedBusiness
          };

      } catch (error) {
          console.error('Error al obtener la empresa:', error);
          return {
              message: 'Por favor contacte al administrador',
              status: 500,
              data: null
          };
      }
  }

  // 4. ACTUALIZAR DATOS
  async updateGeneralInfo(businessId: number, userId: number, data: UpdateBusinessInterface) {
    try {
      const access = await this.verifyAccess(businessId, userId, { permission: 'BUSINESS_SETTINGS_EDIT' });
      if (access.status !== 200) return access;

      // Validar nombre / enlace único si el usuario lo cambia
      if (data.name && String(data.name).trim()) {
        const nameConflict = await findConflictingBusinessBySlug(String(data.name), businessId);
        if (nameConflict) {
          return {
            status: 409,
            message: 'Ya existe otra tienda con ese nombre o enlace. Por favor elige un nombre distinto.',
            data: null
          };
        }
      }

      // Obtener logo actual antes de actualizar
      const currentBusiness = await prisma.business.findUnique({
        where: { id: businessId },
        select: { logoUrl: true }
      });
      const oldLogoUrl = currentBusiness?.logoUrl;

      // Sanitización: Solo permitimos campos cosméticos aquí
      const allowedData = {
        name: data.name,
        document: data.document !== undefined ? data.document : undefined,
        address: data.address,
        logoUrl: data.logoUrl,
        businessCategoryId: data.businessCategoryId,
        closingNotificationPhone: data.closingNotificationPhone
      };

      const updated = await prisma.business.update({
        where: { id: businessId },
        data: allowedData
      });

      // Eliminar logo anterior si se subió uno nuevo y es diferente
      if (data.logoUrl && oldLogoUrl && data.logoUrl !== oldLogoUrl) {
        this.deleteOldLogo(oldLogoUrl).catch(err => {
          console.error('Error al eliminar logo anterior:', err);
        });
      }

      return {
        message: 'Información general actualizada',
        status: 200,
        data: updated
      };
    } catch (error) {
       // ... manejo de error estándar
       return { status: 500, message: 'Error interno', data: null };
    }
  }

  private async deleteOldLogo(logoUrl: string): Promise<void> {
    try {
      // Solo eliminar si es una URL de Cloudinary
      if (!logoUrl.includes('cloudinary.com')) return;

      // Configurar Cloudinary con las credenciales del entorno
      cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
      });

      // Extraer public_id de la URL de Cloudinary
      // Formato: https://res.cloudinary.com/{cloud}/image/upload/v{version}/{public_id}.{ext}
      const urlParts = logoUrl.split('/');
      const uploadIndex = urlParts.findIndex(part => part === 'upload');
      if (uploadIndex === -1) return;

      // Partes después de 'upload' contienen la información
      // Formato: v{version}/{public_id}.{ext}
      const afterUpload = urlParts.slice(uploadIndex + 1);
      
      // El public_id es todo lo que viene después de la versión (empezando en v1234567890)
      // hasta la extensión
      const pathAfterUpload = afterUpload.join('/');
      
      // Buscar el public_id - empieza después de v{version}
      const versionMatch = pathAfterUpload.match(/v\d+\/(.+?)$/);
      if (!versionMatch) return;
      
      const publicId = versionMatch[1];
      if (!publicId) return;

      await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true });
      console.log('Logo anterior eliminado:', publicId);
    } catch (error) {
      console.error('Error al eliminar logo de Cloudinary:', error);
    }
  }

  async updatePolicies(businessId: number, userId: number, data: { 
    enableGlobalCredit?: boolean;
    enableSimpleCredit?: boolean;
    defaultCreditLimit?: number;
    enableManagerCommission?: boolean;
    managerCommissionPercentage?: number;
    managerMemberId?: number | null;
    enableLateFee?: boolean;
    lateFeePercentage?: number;
    enableCreditPriceSurcharge?: boolean;
    creditSurchargePercentage?: number;
  }) {
    try {
      // Seguridad Estricta: Solo OWNER debería cambiar políticas financieras globales
      const access = await this.verifyAccess(businessId, userId, { permission: 'BUSINESS_POLICIES_EDIT' });
      if (access.status !== 200) return access;

      // VALIDACIÓN DE NEGOCIO
      if (data.defaultCreditLimit !== undefined && data.defaultCreditLimit < 0) {
        throw new BusinessError('El límite de crédito base no puede ser negativo.', 400);
      }
      if (data.managerCommissionPercentage !== undefined && (data.managerCommissionPercentage < 0 || data.managerCommissionPercentage > 100)) {
        throw new BusinessError('El porcentaje de comisión gerencial debe estar entre 0 y 100.', 400);
      }
      if (data.lateFeePercentage !== undefined && (data.lateFeePercentage < 0 || data.lateFeePercentage > 100)) {
        throw new BusinessError('El porcentaje de recargo por mora debe estar entre 0 y 100.', 400);
      }
      if (data.creditSurchargePercentage !== undefined && (data.creditSurchargePercentage < 0 || data.creditSurchargePercentage > 100)) {
        throw new BusinessError('El porcentaje de recargo por crédito debe estar entre 0 y 100.', 400);
      }

      const updateData: any = {};
      if (data.enableGlobalCredit !== undefined) updateData.enableGlobalCredit = data.enableGlobalCredit;
      if (data.enableSimpleCredit !== undefined) updateData.enableSimpleCredit = data.enableSimpleCredit;
      if (data.defaultCreditLimit !== undefined) updateData.defaultCreditLimit = data.defaultCreditLimit;
      if (data.enableManagerCommission !== undefined) updateData.enableManagerCommission = data.enableManagerCommission;
      if (data.managerCommissionPercentage !== undefined) updateData.managerCommissionPercentage = data.managerCommissionPercentage;
      if (data.managerMemberId !== undefined) {
        updateData.managerMemberId = data.managerMemberId ? Number(data.managerMemberId) : null;
      }
      if (data.enableLateFee !== undefined) updateData.enableLateFee = data.enableLateFee;
      if (data.lateFeePercentage !== undefined) updateData.lateFeePercentage = data.lateFeePercentage;
      if (data.enableCreditPriceSurcharge !== undefined) updateData.enableCreditPriceSurcharge = data.enableCreditPriceSurcharge;
      if (data.creditSurchargePercentage !== undefined) updateData.creditSurchargePercentage = data.creditSurchargePercentage;

      const updated = await prisma.business.update({
        where: { id: businessId },
        data: updateData
      });

      return {
        message: 'Políticas de negocio actualizadas',
        status: 200,
        data: {
            enableGlobalCredit: updated.enableGlobalCredit,
            enableSimpleCredit: updated.enableSimpleCredit ?? false,
            defaultCreditLimit: updated.defaultCreditLimit.toNumber(),
            enableManagerCommission: updated.enableManagerCommission,
            managerCommissionPercentage: Number(updated.managerCommissionPercentage),
            managerMemberId: updated.managerMemberId,
            enableLateFee: updated.enableLateFee,
            lateFeePercentage: Number(updated.lateFeePercentage || 10),
            enableCreditPriceSurcharge: updated.enableCreditPriceSurcharge,
            creditSurchargePercentage: Number(updated.creditSurchargePercentage || 10)
        }
      };
    } catch (error: any) {
        if (error instanceof BusinessError) {
            return { message: error.message, status: error.status, data: null };
        }
        console.error('Error policies:', error);
        return { message: 'Error al actualizar políticas', status: 500, data: null };
    }
  }

  async updateExchangeRateConfig(businessId: number, userId: number, data: UpdateExchangeConfigInterface) {
    try {
      // A. Verificación de seguridad (Solo dueños o admins deberían tocar dinero)
      // Reutilizamos tu método privado verifyAccess
      const accessCheck = await this.verifyAccess(businessId, userId, { permission: 'BUSINESS_EXCHANGE_RATE_EDIT' });
      if (accessCheck.status !== 200) return accessCheck;

      return await prisma.$transaction(async (tx) => {
        let newCurrentRate: number = 0;

        // --- CASO 1: ESTRATEGIA MANUAL ---
        if (data.strategy === ExchangeRateStrategy.MANUAL) {

          if (!data.manualRate || data.manualRate <= 0) {
            throw new BusinessError('Para la estrategia MANUAL, se requiere una tasa válida mayor a 0.', 400);
          }

          newCurrentRate = data.manualRate;

          // 1.1 Desactivar tasas manuales activas anteriores del negocio
          await tx.exchangeRate.updateMany({
            where: {
              businessId: businessId,
              source: ExchangeRateStrategy.MANUAL,
              isActive: true
            },
            data: { isActive: false }
          });

          // 1.2 Crear el registro histórico de auditoría
          await tx.exchangeRate.create({
            data: {
              businessId: businessId, // Es privado de este negocio
              rate: data.manualRate,
              source: ExchangeRateStrategy.MANUAL,
              isActive: true
            }
          });
        }

        // --- CASO 2: ESTRATEGIA API (BCV o PARALELO) ---
        else {
          // 2.1 Buscar la última tasa GLOBAL disponible en el sistema para esa estrategia
          // Esto es vital: Si el usuario cambia a BCV, el sistema debe buscar 
          // cuánto vale el BCV YA MISMO para actualizar la caché del negocio.
          const globalRate = await tx.exchangeRate.findFirst({
            where: {
              businessId: null, // Tasa global
              source: data.strategy, // API_BCV o API_PARALLEL
              isActive: true
            },
            orderBy: { createdAt: 'desc' } // La más reciente
          });

          if (!globalRate) {
            // Fallback de seguridad si el sistema es nuevo y no ha corrido el cron job aún
            console.warn(`No se encontró tasa global para ${data.strategy}. Se mantendrá tasa actual.`);
            // En este caso extremo, no actualizamos el currentExchangeRate o usamos 1.0
            // Para este ejemplo, lanzaré error para obligar a tener el sistema configurado
            throw new BusinessError(`El sistema no tiene tasas cargadas para ${data.strategy} actualmente.`, 400);
          }

          newCurrentRate = Number(globalRate.rate);

        }

        // --- ACTUALIZACIÓN DEL NEGOCIO (CACHE) ---
        const businessUpdateData: any = {
          rateStrategy: data.strategy,
          manualRate: data.strategy === ExchangeRateStrategy.MANUAL ? data.manualRate : null,
          currentExchangeRate: newCurrentRate
        };
        if (typeof data.enableCopCurrency === 'boolean') {
          businessUpdateData.enableCopCurrency = data.enableCopCurrency;

          if (data.enableCopCurrency === true) {
            // Asegurar que el método Efectivo Pesos (COP) esté activo en la plataforma
            try {
              const copPm = await tx.paymentMethod.findFirst({
                where: {
                  OR: [
                    { currency: 'COP' },
                    { name: { contains: 'Pesos', mode: 'insensitive' } }
                  ]
                }
              });
              if (!copPm) {
                await tx.paymentMethod.create({
                  data: {
                    name: 'Efectivo Pesos (COP)',
                    type: 'CASH',
                    currency: 'COP',
                    isActive: true
                  }
                });
              } else if (!copPm.isActive) {
                await tx.paymentMethod.update({
                  where: { id: copPm.id },
                  data: { isActive: true }
                });
              }
            } catch (e) {
              console.error('Error al auto-activar método de pago COP:', e);
            }
          }
        }
        if (data.copExchangeRate !== undefined && data.copExchangeRate !== null) {
          businessUpdateData.copExchangeRate = Number(data.copExchangeRate);
        }
        const updatedBusiness = await tx.business.update({
          where: { id: businessId },
          data: businessUpdateData
        });

        return {
          message: 'Configuración de tasa actualizada exitosamente',
          status: 200,
          data: {
            strategy: updatedBusiness.rateStrategy,
            currentRate: updatedBusiness.currentExchangeRate.toString(),
            enableCopCurrency: updatedBusiness.enableCopCurrency,
            copExchangeRate: updatedBusiness.copExchangeRate ? Number(updatedBusiness.copExchangeRate) : 4000.0
          }
        };
      });

    } catch (error: any) {

      if (error instanceof BusinessError) {
        return {
          message: error.message,
          status: error.status,
          data: null
        };
      }

      console.error('Error al configurar tasa de cambio:', error);
      return {
        message: error.message || 'Error interno al actualizar la tasa',
        status: error.message.includes('tasa válida') ? 400 : 500, // Manejo de error semántico
        data: null
      };
    }
  }

  async findOneForSettings(businessId: number, userId: number) {
    try {
      const isSuperAdmin = await this.isSuperAdminUser(userId);
      const business = await prisma.business.findFirst({
        where: isSuperAdmin
          ? { id: businessId }
          : {
              id: businessId,
              members: { some: { userId: userId, isActive: true } }
            },
        include: {
            businessCategory: true, // Para mostrar la categoría actual en el select
            subscription: true
        }
      });

      if (!business) return { status: 404, message: 'Negocio no encontrado', data: null };

      // TRANSFORMACIÓN DE DATOS (Mapeo DTO)
      // Esto es crucial para que tu formulario React reciba los datos listos para usar
      const settingsDTO = {
          general: {
              name: business.name,
              document: business.document || '',
              address: business.address,
              logoUrl: business.logoUrl,
              businessCategoryId: business.businessCategoryId,
              closingNotificationPhone: business.closingNotificationPhone
          },
          rates: {
              strategy: business.rateStrategy,
              manualRate: business.manualRate?.toNumber() || 0,
              currentRate: business.currentExchangeRate.toNumber(),
              enableCopCurrency: (business as any).enableCopCurrency ?? false,
              copExchangeRate: (business as any).copExchangeRate ? Number((business as any).copExchangeRate) : 4000.0
          },
          policies: {
              enableGlobalCredit: business.enableGlobalCredit,
              enableSimpleCredit: (business as any).enableSimpleCredit ?? false,
              defaultCreditLimit: business.defaultCreditLimit.toNumber(),
              enableManagerCommission: business.enableManagerCommission,
              managerCommissionPercentage: business.managerCommissionPercentage ? business.managerCommissionPercentage.toNumber() : 0,
              managerMemberId: business.managerMemberId,
              enableLateFee: business.enableLateFee ?? false,
              lateFeePercentage: business.lateFeePercentage ? business.lateFeePercentage.toNumber() : 10,
              enableCreditPriceSurcharge: business.enableCreditPriceSurcharge ?? false,
              creditSurchargePercentage: business.creditSurchargePercentage ? business.creditSurchargePercentage.toNumber() : 10
          },
          subscription: business.subscription ? {
              planType: business.subscription.planType,
              status: business.subscription.status,
              endDate: business.subscription.endDate
          } : null,
          ticketConfig: business.ticketConfig || null,
          labelConfig: business.labelConfig || null,
          accountingConfig: business.accountingConfig || null
      };

      return {
        status: 200,
        message: 'Configuración recuperada',
        data: settingsDTO
      };

    } catch (error) {
        console.error(error);
        return { status: 500, message: 'Error al obtener configuración', data: null };
    }
  }

  async updateTicketConfig(businessId: number, userId: number, ticketConfig: any) {
    try {
      const access = await this.verifyAccess(businessId, userId, { permission: 'BUSINESS_SETTINGS_EDIT' });
      if (access.status !== 200) return access;

      const updated = await prisma.business.update({
        where: { id: businessId },
        data: {
          ticketConfig: ticketConfig
        }
      });

      return {
        status: 200,
        message: 'Diseño de ticket actualizado exitosamente',
        data: updated.ticketConfig
      };
    } catch (error) {
      console.error('Error al actualizar diseño de ticket:', error);
      return { status: 500, message: 'Error interno al actualizar diseño de ticket', data: null };
    }
  }

  async updateLabelConfig(businessId: number, userId: number, labelConfig: any) {
    try {
      const access = await this.verifyAccess(businessId, userId, { permission: 'BUSINESS_SETTINGS_EDIT' });
      if (access.status !== 200) return access;

      const updated = await prisma.business.update({
        where: { id: businessId },
        data: {
          labelConfig: labelConfig
        }
      });

      return {
        status: 200,
        message: 'Diseño de etiquetas actualizado exitosamente',
        data: updated.labelConfig
      };
    } catch (error) {
      console.error('Error al actualizar diseño de etiquetas:', error);
      return { status: 500, message: 'Error interno al actualizar diseño de etiquetas', data: null };
    }
  }

  async updateAccountingConfig(businessId: number, userId: number, accountingConfig: any) {
    try {
      const access = await this.verifyAccess(businessId, userId, { permission: 'BUSINESS_SETTINGS_EDIT' });
      if (access.status !== 200) return access;

      const updated = await prisma.business.update({
        where: { id: businessId },
        data: {
          accountingConfig: accountingConfig
        }
      });

      return {
        status: 200,
        message: 'Configuración contable y financiera actualizada exitosamente',
        data: updated.accountingConfig
      };
    } catch (error) {
      console.error('Error al actualizar configuración contable:', error);
      return { status: 500, message: 'Error interno al actualizar configuración contable', data: null };
    }
  }

  // Helper privado para verificar si el usuario pertenece al negocio
  private async verifyAccess(
    businessId: number,
    userId: number,
    options?: { roleCodes?: string[]; permission?: BusinessPermissionCode }
  ) {
    try {
      const member = await prisma.businessMember.findFirst({
        where: { businessId, userId, isActive: true },
        include: {
          role: { select: { id: true, code: true, name: true } },
          user: { select: { isSuperAdmin: true } }
        }
      });

      if (!member) {
        const isSuperAdmin = await this.isSuperAdminUser(userId);
        if (isSuperAdmin) {
          return {
            message: 'Acceso verificado',
            status: 200,
            data: {
              id: null,
              businessId,
              userId,
              role: { code: 'OWNER', name: 'Dueño' },
              user: { isSuperAdmin: true }
            }
          };
        }

        return {
          message: 'No tienes permisos para modificar esta empresa.',
          status: 403,
          data: null
        };
      }

      if (options?.permission) {
        const allowedByPermission = await canAccessBusinessPermission(
          member.role.code,
          options.permission,
          member.user.isSuperAdmin,
          {
            businessId,
            memberId: member.id,
            roleId: member.role.id,
          }
        );

        if (!allowedByPermission) {
          return {
            message: 'No tienes permisos para realizar esta acción en esta empresa.',
            status: 403,
            data: null
          };
        }
      }

      if (options?.roleCodes?.length) {
        const allowed = options.roleCodes;
        if (!allowed.includes(member.role.code)) {
          return {
            message: 'No tienes permisos para realizar esta acción en esta empresa.',
            status: 403,
            data: null
          };
        }
      }

      return {
        message: 'Acceso verificado',
        status: 200,
        data: member
      };
    } catch (error) {
      console.error('Error al verificar acceso:', error);
      return {
        message: 'Error al verificar permisos',
        status: 500,
        data: null
      };
    }
  }
}
