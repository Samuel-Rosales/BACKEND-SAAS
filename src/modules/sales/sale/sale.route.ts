import { Router } from 'express';
import { SaleController } from './sale.controller';
import { SaleValidator } from './sale.validator';
import { handleValidationErrors } from '@/middlewares/validation.middleware';
import { authMiddleware } from '@/middlewares/auth.middleware';
import { requireBusinessPermission } from '@/middlewares';

const router = Router();
const controller = new SaleController();
const validator = new SaleValidator();

// Aplicar autenticación a todas las rutas
router.use(authMiddleware);

// 1. Crear Venta
router.post(
  '/', 
    requireBusinessPermission('SALES_WRITE'),
  validator.validateCreate, 
  handleValidationErrors, 
  controller.create
);

// 2. Listar Ventas (Con validación de query params)
router.get(
    '/', 
    requireBusinessPermission('SALES_READ'),
    validator.validateList,
    handleValidationErrors,
    controller.findAll
);


router.get(
    '/credit',
    requireBusinessPermission('SALES_READ'),
    controller.findCredits
);

// Abono Global FIFO por cliente (aplica un pago único a múltiples facturas pendientes)
router.post(
    '/credit/client/:clientId/bulk-payment',
    requireBusinessPermission('CREDITS_SALES_COLLECT'),
    controller.addClientBulkPayment
);

// Expediente completo del cliente (facturas, cuotas, abonos agrupados y KPIs)
router.get(
    '/credit/client/:clientId/history',
    requireBusinessPermission('SALES_READ'),
    controller.getClientHistory
);

// Anular Abono Global (revierte todos los tramos en una sola transacción atómica)
router.post(
    '/credit/client/:clientId/bulk-payment/void',
    requireBusinessPermission('CREDITS_SALES_COLLECT'),
    controller.voidClientBulkPayment
);

// 3. Obtener una Venta por ID
router.get(
    '/:id', 
    requireBusinessPermission('SALES_READ'),
    validator.validateId,
    handleValidationErrors,
    controller.findOne
);

router.get(
    '/:id/payment-history',
    requireBusinessPermission('SALES_READ'),
    validator.validateId,
    handleValidationErrors,
    controller.getPaymentHistory
);

// 4. Actualizar Venta (Solo status y remainingBalance)
router.patch(
    '/:id', 
    requireBusinessPermission('SALES_WRITE'),
    validator.validateUpdate, 
    handleValidationErrors, 
    controller.update
);

// 5. Agregar Pago a Venta
router.post(
    '/:id/sale-payment', 
    requireBusinessPermission('CREDITS_SALES_COLLECT'),
    validator.validateAddPayment,
    handleValidationErrors,
    controller.addPayment
);

// 5b. Anular Abono Individual (auditoría lógica + recálculo de cuotas, saldo, deuda y caja)
router.post(
    '/:id/sale-payment/:paymentId/void',
    requireBusinessPermission('CREDITS_SALES_COLLECT'),
    controller.voidPayment
);

router.post(
    '/:id/cancel',
    requireBusinessPermission('SALES_WRITE'),
    validator.validateId,
    handleValidationErrors,
    controller.cancel
);

// 6. Confirmación de Emisión Fiscal SENIAT (Planes PREMIUM / ENTERPRISE)
router.post(
    '/:id/fiscal-confirmation',
    requireBusinessPermission('SALES_WRITE'),
    validator.validateId,
    handleValidationErrors,
    controller.confirmFiscalPrint
);

// 7. Cambiar Método de Pago (Exclusivo Administradores)
router.patch(
    '/:id/change-payment-method',
    requireBusinessPermission('SALES_WRITE'),
    validator.validateChangePaymentMethod,
    handleValidationErrors,
    controller.changePaymentMethod
);

// 8. Aplicar Recargo por Mora a Cuota
router.post(
    '/:id/installment/:installmentId/apply-late-fee',
    requireBusinessPermission('CREDITS_SALES_COLLECT'),
    controller.applyLateFee
);

// 9. Retirar / Exonerar Recargo por Mora a Cuota
router.post(
    '/:id/installment/:installmentId/remove-late-fee',
    requireBusinessPermission('CREDITS_SALES_COLLECT'),
    controller.removeLateFee
);

export const SaleRoute = router;

export default router;
