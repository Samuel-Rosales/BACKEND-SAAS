import { Router } from 'express';
import { MovementsReportController } from './movements-report.controller';
import { authMiddleware } from '@/middlewares/auth.middleware';
import { requireBusinessPermission } from '@/middlewares';

const router = Router();
const controller = new MovementsReportController();

router.use(authMiddleware);

router.get(
    '/overview',
    requireBusinessPermission(['REPORTS_INVENTORY_VIEW', 'STOCK_MOVEMENTS_READ']),
    controller.getOverview
);

router.get(
    '/',
    requireBusinessPermission(['REPORTS_INVENTORY_VIEW', 'STOCK_MOVEMENTS_READ']),
    controller.getMovements
);

router.get(
    '/export',
    requireBusinessPermission(['REPORTS_INVENTORY_VIEW', 'STOCK_MOVEMENTS_READ']),
    controller.getExportData
);

router.get(
    '/pdf',
    requireBusinessPermission(['REPORTS_INVENTORY_VIEW', 'STOCK_MOVEMENTS_READ']),
    controller.generatePDF
);

export const MovementsReportRoute = router;
