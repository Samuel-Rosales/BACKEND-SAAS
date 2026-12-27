import { Router } from 'express';
import { StoreController } from './store.controller';
import { authMiddleware } from '@/middlewares/auth.middleware';
import { requireBusinessPermission } from '@/middlewares';

const router = Router();
const controller = new StoreController();

// Rutas PÚBLICAS (sin autenticación, para compradores y repartidores)
router.get('/public/track/:token', controller.trackPublicOrder.bind(controller));
router.get('/public/delivery/:token', controller.getPublicDelivery.bind(controller));
router.post('/public/delivery/:token/confirm', controller.confirmPublicDelivery.bind(controller));
router.get('/public/:slug', controller.getPublicStorefront.bind(controller));
router.post('/public/:slug/order', controller.createPublicOrder.bind(controller));

// Rutas PRIVADAS (comerciante autenticado con permisos de ventas)
router.get('/config', authMiddleware, requireBusinessPermission('SALES_READ'), controller.getConfig.bind(controller));
router.put('/config', authMiddleware, requireBusinessPermission('SALES_WRITE'), controller.updateConfig.bind(controller));
router.get('/orders/pending-count', authMiddleware, requireBusinessPermission('SALES_READ'), controller.getPendingCount.bind(controller));
router.get('/orders', authMiddleware, requireBusinessPermission('SALES_READ'), controller.listOrders.bind(controller));
router.get('/reports', authMiddleware, requireBusinessPermission('SALES_READ'), controller.getReports.bind(controller));
router.get('/image-bank/search', authMiddleware, requireBusinessPermission('SALES_READ'), controller.searchImageBank.bind(controller));
router.post('/image-bank/preview-autocomplete', authMiddleware, requireBusinessPermission('SALES_READ'), controller.previewImageAutocomplete.bind(controller));
router.post('/image-bank/apply', authMiddleware, requireBusinessPermission('SALES_WRITE'), controller.applyImageBank.bind(controller));
router.patch('/orders/:orderId/status', authMiddleware, requireBusinessPermission('SALES_WRITE'), controller.updateOrderStatus.bind(controller));
router.post('/orders/:orderId/invoice', authMiddleware, requireBusinessPermission('SALES_WRITE'), controller.invoiceOrder.bind(controller));

export const StoreRoute = router;
