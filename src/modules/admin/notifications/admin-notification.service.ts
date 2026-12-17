import axios from 'axios';
import { prisma } from '@/configs';
import { AdminNotificationType } from '@prisma/client';

export interface CreateAdminNotificationInput {
  type: AdminNotificationType;
  title: string;
  message: string;
  metadata?: Record<string, any>;
}

class AdminNotificationService {
  /**
   * Persists an admin alert in PostgreSQL and optionally forwards it to
   * Telegram / Webhook when configured in environment variables.
   * Never throws so business flows (payments, error responses) are never blocked.
   */
  async create(input: CreateAdminNotificationInput) {
    try {
      const record = await prisma.adminNotification.create({
        data: {
          type: input.type,
          title: input.title.slice(0, 180),
          message: input.message.slice(0, 1000),
          metadata: input.metadata ?? undefined,
        },
      });

      this.dispatchExternalAlert(input).catch((err) => {
        console.warn('[AdminNotificationService] External dispatch warning:', err?.message);
      });

      return record;
    } catch (err: any) {
      console.error('[AdminNotificationService] Failed to persist notification:', err?.message);
      return null;
    }
  }

  private async dispatchExternalAlert(input: CreateAdminNotificationInput) {
    const botToken = process.env.ADMIN_TELEGRAM_BOT_TOKEN;
    const chatId = process.env.ADMIN_TELEGRAM_CHAT_ID;
    if (botToken && chatId) {
      const icon = input.type === 'PAYMENT' ? '💰' : input.type === 'ERROR' ? '🚨' : 'ℹ️';
      const text = `${icon} *${input.title}*\n${input.message}`;
      await axios.post(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        { chat_id: chatId, text, parse_mode: 'Markdown' },
        { timeout: 5000 }
      );
    }

    const webhookUrl = process.env.ADMIN_ALERT_WEBHOOK_URL;
    if (webhookUrl) {
      await axios.post(webhookUrl, input, { timeout: 5000 });
    }
  }

  async notifyPayment(params: {
    paymentId: number;
    businessId: number;
    businessName: string;
    planType: string;
    monthsPurchased: number;
    amount: number;
    currency: string;
    reference?: string | null;
    autoApproved: boolean;
  }) {
    const statusLabel = params.autoApproved ? 'APROBADO AUTOMÁTICO' : 'PENDIENTE REVISIÓN';
    const title = `Pago ${statusLabel}: ${params.businessName}`;
    const message = `${params.currency} ${params.amount.toFixed(2)} · Plan ${params.planType} (${params.monthsPurchased} mes/es) · Ref: ${params.reference || '—'}`;
    return this.create({
      type: AdminNotificationType.PAYMENT,
      title,
      message,
      metadata: params,
    });
  }

  async notifyServerError(params: {
    status: number;
    message: string;
    method?: string;
    path?: string;
    businessId?: string | number | null;
    stack?: string;
  }) {
    const title = `Error ${params.status} en ${params.method || 'API'} ${params.path || ''}`.trim();
    const message = `${params.message}${params.businessId ? ` (Negocio #${params.businessId})` : ''}`;
    return this.create({
      type: AdminNotificationType.ERROR,
      title,
      message,
      metadata: {
        status: params.status,
        method: params.method,
        path: params.path,
        businessId: params.businessId ?? null,
        stack: params.stack ? params.stack.slice(0, 800) : undefined,
      },
    });
  }

  async list(limit = 40) {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const [items, unreadCount] = await Promise.all([
      prisma.adminNotification.findMany({
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
      }),
      prisma.adminNotification.count({
        where: { isRead: false },
      }),
    ]);
    return { items, unreadCount };
  }

  async markAsRead(id: number) {
    return prisma.adminNotification.update({
      where: { id },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllAsRead() {
    const result = await prisma.adminNotification.updateMany({
      where: { isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { updated: result.count };
  }

  async registerDeviceToken(userId: number, token: string, platform = 'android') {
    return prisma.adminDeviceToken.upsert({
      where: { token },
      update: { userId, platform },
      create: { userId, token, platform },
    });
  }
}

export const adminNotificationService = new AdminNotificationService();
