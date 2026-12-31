import { prisma } from '@/configs';
import { ExchangeRateStrategy, PlanType, SubStatus, SubscriptionPaymentStatus } from '@prisma/client';
import { addMonths } from 'date-fns';
import { CreateSubscriptionPaymentInterface } from './interfaces';
import { normalizeVesReference, tesoroPagosService } from './tesoro-pagos.service';
import { adminNotificationService } from '@/modules/admin/notifications/admin-notification.service';

export class SubscriptionPaymentService {

  private async ensurePlanByCode(code: string) {
    const existing = await prisma.subscriptionPlan.findUnique({ where: { code } });
    if (existing) return existing;

    const created = await prisma.subscriptionPlan.create({
      data: {
        code,
        name: code,
        priceMonthly: 0 as any,
        isActive: true,
      },
    });

    const monthsOptions = [1, 3, 6, 12];
    await prisma.subscriptionPlanPrice.createMany({
      data: monthsOptions.map((months) => ({
        planId: created.id,
        months,
        price: (Number(created.priceMonthly) * months) as any,
        isActive: true,
      })),
      skipDuplicates: true,
    });

    return created;
  }

  private normalizePlanType(code: string): PlanType | null {
    const upper = String(code).toUpperCase();
    const allowed = Object.values(PlanType);
    return allowed.includes(upper as PlanType) ? (upper as PlanType) : null;
  }

  private async findApprovedDuplicateReference(
    tx: any,
    currency: string,
    normalizedRef: string,
    canonicalVesRef: string | null,
  ): Promise<boolean> {
    if (currency === 'VES' && canonicalVesRef) {
      const rows = await tx.$queryRaw<Array<{ id: number }>>`
        SELECT id
        FROM "SubscriptionPayment"
        WHERE status = 'APPROVED'::"SubscriptionPaymentStatus"
          AND currency = 'VES'::"Currency"
          AND (
            reference = ${normalizedRef}
            OR LPAD(RIGHT(regexp_replace(reference, '[^0-9]', '', 'g'), 6), 6, '0') = ${canonicalVesRef}
          )
        LIMIT 1
      `;
      return rows.length > 0;
    }

    const existing = await tx.subscriptionPayment.findFirst({
      where: {
        reference: normalizedRef,
        currency: currency as any,
        status: SubscriptionPaymentStatus.APPROVED,
      },
      select: { id: true },
    });
    return Boolean(existing);
  }

  async create(businessId: number, userId: number, data: CreateSubscriptionPaymentInterface) {
    try {
      const [subscription, business] = await Promise.all([
        prisma.subscription.findUnique({
          where: { businessId },
          select: { id: true, planId: true, planType: true, endDate: true },
        }),
        prisma.business.findUnique({
          where: { id: businessId },
          select: { id: true, name: true, closingNotificationPhone: true },
        }),
      ]);

      if (!subscription) {
        return {
          status: 404,
          message: 'El negocio no tiene una suscripción registrada',
          data: null,
        };
      }

      const resolvedPlan = await (async () => {
        if (data.planId) {
          const plan = await prisma.subscriptionPlan.findUnique({ where: { id: data.planId } });
          if (!plan || !plan.isActive) return null;
          const planType = this.normalizePlanType(plan.code);
          return planType ? { planId: plan.id, planType } : null;
        }

        const planType = data.planType ?? subscription.planType ?? PlanType.TRIAL;
        const plan = await this.ensurePlanByCode(String(planType));
        return { planId: plan.id, planType };
      })();

      if (!resolvedPlan) {
        return {
          status: 400,
          message: 'Plan inválido',
          data: null,
        };
      }

      // ─── Validación estricta del monto reportado ───
      const reportedAmount = Number(data.amount);
      if (!Number.isFinite(reportedAmount) || reportedAmount <= 0) {
        return {
          status: 400,
          message: 'El monto reportado debe ser un número mayor a 0.',
          data: null,
        };
      }

      // ─── Normalización y validación anti-reuso de referencia aprobada ───
      const normalizedRef = String(data.reference || '').trim();
      const canonicalVesRef = data.currency === 'VES'
        ? normalizeVesReference(normalizedRef)
        : null;

      if (data.currency === 'VES' && normalizedRef.length > 0 && !canonicalVesRef) {
        return {
          status: 400,
          message: 'La referencia de Pago Móvil debe contener al menos 6 dígitos.',
          data: null,
        };
      }

      if (normalizedRef.length > 0) {
        const isDuplicateRef = await this.findApprovedDuplicateReference(
          prisma,
          data.currency,
          normalizedRef,
          canonicalVesRef,
        );
        if (isDuplicateRef) {
          return {
            status: 409,
            message: 'Esta referencia de pago ya fue aprobada anteriormente. Usa el comprobante del nuevo pago.',
            data: null,
          };
        }
      }

      // ─── Validación de monto oficial en servidor (anti price-tampering) ───
      const officialPriceRecord = await prisma.subscriptionPlanPrice.findFirst({
        where: {
          planId: resolvedPlan.planId,
          months: data.monthsPurchased,
          isActive: true,
        },
        select: { price: true },
      });
      const planInfo = await prisma.subscriptionPlan.findUnique({
        where: { id: resolvedPlan.planId },
        select: { priceMonthly: true, code: true },
      });

      const expectedUsd = officialPriceRecord && Number(officialPriceRecord.price) > 0
        ? Number(officialPriceRecord.price)
        : (planInfo && Number(planInfo.priceMonthly) > 0
          ? Number(planInfo.priceMonthly) * data.monthsPurchased
          : 0);

      // Nunca auto-aprobar planes TRIAL o sin precio oficial positivo
      let canAttemptAutoApprove = resolvedPlan.planType !== PlanType.TRIAL && expectedUsd > 0;
      let amountValidationWarning = '';

      if (data.currency === 'VES' && canAttemptAutoApprove) {
        // Priorizar siempre tasa global oficial BCV de plataforma (evita manipulación por negocio o tasa paralela)
        const globalRateRecord = await prisma.exchangeRate.findFirst({
          where: {
            businessId: null,
            isActive: true,
            source: ExchangeRateStrategy.API_BCV,
          },
          orderBy: { createdAt: 'desc' },
          select: { rate: true },
        });
        const authoritativeRate = Number(globalRateRecord?.rate || 0);

        if (authoritativeRate > 0) {
          const expectedVes = Number((expectedUsd * authoritativeRate).toFixed(2));
          const minAcceptableVes = expectedVes * 0.97; // Tolerancia 3% por redondeo / variación intradía BCV
          if (reportedAmount < minAcceptableVes) {
            canAttemptAutoApprove = false;
            amountValidationWarning = `El monto reportado (Bs. ${reportedAmount.toFixed(2)}) es inferior al precio oficial del plan (${resolvedPlan.planType}, ${data.monthsPurchased}m ≈ Bs. ${expectedVes.toFixed(2)}).`;
            if (!data.forceUnderReview) {
              return {
                status: 400,
                message: `${amountValidationWarning} Verifica el monto o envíalo a revisión manual.`,
                data: {
                  autoApproved: false,
                  expectedAmountVes: expectedVes,
                  canForceReview: true,
                },
              };
            }
          }
        } else {
          // Sin tasa global oficial BCV activa no auto-aprobar: enviar a revisión manual
          canAttemptAutoApprove = false;
          amountValidationWarning = 'No hay tasa oficial BCV global activa para verificar automáticamente el monto en Bs.';
        }
      }

      // ─── Validación automática con Banco del Tesoro si es VES (Pago Móvil) ───
      let autoApproved = false;
      let bankMessage = amountValidationWarning;
      const now = new Date();

      if (data.currency === 'VES' && normalizedRef && canAttemptAutoApprove) {
        try {
          const valResult = await tesoroPagosService.validatePayment({
            amountBs: reportedAmount,
            originBank: data.originBank,
            originPhone: data.originPhone,
            reference: canonicalVesRef || normalizedRef,
          });

          bankMessage = valResult.message;
          if (valResult.approved) {
            autoApproved = true;
          } else if (!data.forceUnderReview) {
            // El banco respondió que el pago no fue encontrado y no se forzó revisión
            return {
              status: 400,
              message:
                valResult.message ||
                'Pago no encontrado en Banco del Tesoro. Verifica el monto, banco emisor y referencia.',
              data: {
                autoApproved: false,
                bankMessage: valResult.message,
                canForceReview: true,
              },
            };
          }
        } catch (err: any) {
          console.error('[SubscriptionPaymentService] Error consultando Banco del Tesoro:', err);
          bankMessage = err?.message || 'Error técnico al consultar el banco';
        }
      }

      const initialStatus = autoApproved
        ? SubscriptionPaymentStatus.APPROVED
        : SubscriptionPaymentStatus.UNDER_REVIEW;

      const reviewNote = autoApproved
        ? `Aprobado automáticamente por verificación en línea. Banco: ${data.originBank || '0102'}`
        : data.reviewNote?.trim() ||
          (data.currency === 'VES' && (data.originBank || data.originPhone || bankMessage)
            ? `Revisión manual (Banco: ${data.originBank || '—'} | Tel: ${data.originPhone || '—'})${bankMessage ? ` — ${bankMessage}` : ''}`.slice(0, 500)
            : undefined);

      // Transacción atómica con advisory lock para eliminar condiciones de carrera TOCTOU
      const txResult = await prisma.$transaction(async (tx) => {
        if (normalizedRef.length > 0) {
          const lockKey = `subpay:${data.currency}:${canonicalVesRef || normalizedRef}`;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

          const alreadyApproved = await this.findApprovedDuplicateReference(
            tx,
            data.currency,
            normalizedRef,
            canonicalVesRef,
          );
          if (alreadyApproved) {
            return { duplicateConflict: true as const };
          }
        }

        const storedReference = data.currency === 'VES' && canonicalVesRef
          ? canonicalVesRef
          : normalizedRef;

        const createdPayment = await tx.subscriptionPayment.create({
          data: {
            businessId,
            subscriptionId: subscription.id,
            createdById: userId,
            planType: resolvedPlan.planType,
            planId: resolvedPlan.planId,
            monthsPurchased: data.monthsPurchased,
            amount: reportedAmount as any,
            currency: data.currency,
            reference: storedReference,
            proofUrl: data.proofUrl,
            reviewNote: reviewNote,
            status: initialStatus,
            reviewedAt: autoApproved ? now : undefined,
            reviewedById: autoApproved ? userId : undefined,
          },
          include: {
            subscription: {
              select: {
                id: true,
                planId: true,
                planType: true,
                status: true,
                startDate: true,
                endDate: true,
              },
            },
            plan: true,
          },
        });

        let updatedSub = createdPayment.subscription;
        let resolvedEndDate = updatedSub.endDate;

        if (autoApproved) {
          const baseDate =
            updatedSub.endDate && new Date(updatedSub.endDate) > now
              ? new Date(updatedSub.endDate)
              : now;
          resolvedEndDate = addMonths(baseDate, data.monthsPurchased);

          updatedSub = await tx.subscription.update({
            where: { id: subscription.id },
            data: {
              status: SubStatus.ACTIVE,
              planId: resolvedPlan.planId,
              planType: resolvedPlan.planType,
              endDate: resolvedEndDate,
              lastPaymentRef: createdPayment.reference,
            },
            select: {
              id: true,
              planId: true,
              planType: true,
              status: true,
              startDate: true,
              endDate: true,
            },
          });
        }

        return {
          duplicateConflict: false as const,
          payment: createdPayment,
          updatedSubscription: updatedSub,
          newEndDate: resolvedEndDate,
        };
      });

      if (txResult.duplicateConflict) {
        return {
          status: 409,
          message: 'Esta referencia de pago ya fue aprobada anteriormente. Usa el comprobante del nuevo pago.',
          data: null,
        };
      }

      const { payment, updatedSubscription, newEndDate } = txResult;

      const deliveryNote = {
        number: `NE-SUB-${String(payment.id).padStart(6, '0')}`,
        paymentId: payment.id,
        businessId,
        businessName: business?.name || 'Mi Negocio',
        businessPhone: business?.closingNotificationPhone || data.originPhone || '—',
        planName: resolvedPlan.planType,
        monthsPurchased: data.monthsPurchased,
        amount: Number(data.amount),
        currency: data.currency,
        reference: data.reference,
        originBank: data.originBank || '—',
        originPhone: data.originPhone || '—',
        validUntil: newEndDate,
        paidAt: now,
        status: autoApproved ? 'PAGADO / ACTIVO' : 'EN REVISIÓN',
        autoApproved,
        verifiedBy: autoApproved ? 'Acreditación y Verificación Automática en Línea' : 'Pendiente por Administrador',
      };

      void adminNotificationService.notifyPayment({
        paymentId: payment.id,
        businessId,
        businessName: business?.name || 'Mi Negocio',
        planType: String(resolvedPlan.planType),
        monthsPurchased: data.monthsPurchased,
        amount: Number(data.amount),
        currency: data.currency,
        reference: data.reference,
        autoApproved,
      });

      return {
        status: 201,
        message: autoApproved
          ? '¡Pago verificado y acreditado automáticamente! Tu suscripción fue activada con los meses correspondientes.'
          : 'Pago registrado y enviado a revisión',
        data: {
          ...payment,
          subscription: updatedSubscription,
          autoApproved,
          bankMessage,
          deliveryNote,
        },
      };
    } catch (error: any) {
      // Unique constraint on (businessId, reference)
      if (error?.code === 'P2002') {
        return {
          status: 409,
          message: 'Ya existe un pago con esa referencia para este negocio',
          data: null,
        };
      }

      console.error('SubscriptionPaymentService.create error:', error);
      return {
        status: 500,
        message: 'Error interno al registrar el pago',
        data: null,
      };
    }
  }

  async getDeliveryNote(businessId: number, paymentId: number) {
    try {
      const payment = await prisma.subscriptionPayment.findFirst({
        where: { id: paymentId, businessId },
        include: {
          business: { select: { id: true, name: true, closingNotificationPhone: true } },
          subscription: true,
          plan: true,
        },
      });

      if (!payment) {
        return { status: 404, message: 'Pago no encontrado', data: null };
      }

      const isApproved = payment.status === SubscriptionPaymentStatus.APPROVED;
      const deliveryNote = {
        number: `NE-SUB-${String(payment.id).padStart(6, '0')}`,
        paymentId: payment.id,
        businessId: payment.businessId,
        businessName: payment.business?.name || 'Mi Negocio',
        businessPhone: payment.business?.closingNotificationPhone || '—',
        planName: payment.plan?.name || String(payment.planType),
        monthsPurchased: payment.monthsPurchased,
        amount: Number(payment.amount),
        currency: payment.currency,
        reference: payment.reference,
        status: isApproved ? 'PAGADO / ACTIVO' : 'EN REVISIÓN',
        createdAt: payment.createdAt,
        reviewedAt: payment.reviewedAt,
        validUntil: payment.subscription?.endDate,
        isApproved,
        verifiedBy: isApproved ? 'Acreditación y Verificación Automática en Línea' : 'Pendiente por Administrador',
      };

      return { status: 200, message: 'Nota de entrega obtenida', data: deliveryNote };
    } catch (error) {
      console.error('getDeliveryNote error:', error);
      return { status: 500, message: 'Error al generar la nota de entrega', data: null };
    }
  }

  async findAllMy(businessId: number) {
    try {
      const payments = await prisma.subscriptionPayment.findMany({
        where: { businessId },
        orderBy: { createdAt: 'desc' },
        include: {
          subscription: {
            select: {
              id: true,
              planId: true,
              planType: true,
              status: true,
              startDate: true,
              endDate: true,
            },
          },
          plan: true,
          reviewedBy: { select: { id: true, name: true, ci: true } },
        },
      });

      return {
        status: 200,
        message: 'Pagos obtenidos exitosamente',
        data: payments,
      };
    } catch (error) {
      console.error('SubscriptionPaymentService.findAllMy error:', error);
      return {
        status: 500,
        message: 'Error interno al obtener pagos',
        data: null,
      };
    }
  }

  async findAllMyPaginated(businessId: number, page: number = 1, limit: number = 20) {
    try {
      const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
      const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 100) : 20;
      const skip = (safePage - 1) * safeLimit;

      const [payments, total] = await Promise.all([
        prisma.subscriptionPayment.findMany({
          where: { businessId },
          orderBy: { createdAt: 'desc' },
          skip,
          take: safeLimit,
          include: {
            business: { select: { id: true, name: true } },
            subscription: {
              select: {
                id: true,
                planId: true,
                planType: true,
                status: true,
                startDate: true,
                endDate: true,
              },
            },
            plan: { select: { id: true, code: true, name: true } },
            reviewedBy: { select: { id: true, name: true, ci: true } },
          },
        }),
        prisma.subscriptionPayment.count({ where: { businessId } }),
      ]);

      return {
        status: 200,
        message: 'Pagos obtenidos exitosamente',
        data: {
          payments,
          pagination: {
            total,
            page: safePage,
            limit: safeLimit,
            totalPages: Math.max(1, Math.ceil(total / safeLimit)),
          },
        },
      };
    } catch (error) {
      console.error('SubscriptionPaymentService.findAllMyPaginated error:', error);
      return {
        status: 500,
        message: 'Error interno al obtener pagos',
        data: null,
      };
    }
  }

  async findOneMy(businessId: number, id: number) {
    try {
      const payment = await prisma.subscriptionPayment.findFirst({
        where: { id, businessId },
        include: {
          subscription: {
            select: {
              id: true,
              planId: true,
              planType: true,
              status: true,
              startDate: true,
              endDate: true,
            },
          },
          plan: true,
          createdBy: { select: { id: true, name: true, ci: true } },
          reviewedBy: { select: { id: true, name: true, ci: true } },
        },
      });

      if (!payment) {
        return {
          status: 404,
          message: 'Pago no encontrado',
          data: null,
        };
      }

      return {
        status: 200,
        message: 'Pago obtenido exitosamente',
        data: payment,
      };
    } catch (error) {
      console.error('SubscriptionPaymentService.findOneMy error:', error);
      return {
        status: 500,
        message: 'Error interno al obtener pago',
        data: null,
      };
    }
  }

}
