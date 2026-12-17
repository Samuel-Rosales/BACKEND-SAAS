import { Router } from 'express';
import { AdminNotificationController } from './admin-notification.controller';

const router = Router();
const controller = new AdminNotificationController();

router.get('/', controller.list.bind(controller));
router.patch('/read-all', controller.markAllAsRead.bind(controller));
router.patch('/:id/read', controller.markAsRead.bind(controller));
router.post('/device-token', controller.registerDeviceToken.bind(controller));

export default router;
