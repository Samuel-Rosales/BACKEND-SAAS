import { Request, Response } from 'express';
import { adminNotificationService } from './admin-notification.service';

export class AdminNotificationController {
  async list(req: Request, res: Response) {
    try {
      const limit = Number(req.query.limit || 40);
      const data = await adminNotificationService.list(limit);
      return res.status(200).json({ ok: true, data });
    } catch (error: any) {
      return res.status(500).json({ ok: false, message: error?.message || 'Error cargando notificaciones' });
    }
  }

  async markAsRead(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ ok: false, message: 'ID inválido' });
      }
      const data = await adminNotificationService.markAsRead(id);
      return res.status(200).json({ ok: true, data });
    } catch (error: any) {
      return res.status(500).json({ ok: false, message: error?.message || 'Error actualizando notificación' });
    }
  }

  async markAllAsRead(_req: Request, res: Response) {
    try {
      const data = await adminNotificationService.markAllAsRead();
      return res.status(200).json({ ok: true, data });
    } catch (error: any) {
      return res.status(500).json({ ok: false, message: error?.message || 'Error marcando notificaciones' });
    }
  }

  async registerDeviceToken(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { token, platform } = req.body || {};
      if (!userId || !token || typeof token !== 'string') {
        return res.status(400).json({ ok: false, message: 'Token de dispositivo requerido' });
      }
      const data = await adminNotificationService.registerDeviceToken(userId, token, platform || 'android');
      return res.status(200).json({ ok: true, data });
    } catch (error: any) {
      return res.status(500).json({ ok: false, message: error?.message || 'Error registrando token' });
    }
  }
}
