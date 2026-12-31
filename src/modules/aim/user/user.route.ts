import { Router, Request, Response, NextFunction } from 'express';
import { UserController } from './user.controller';
import { UserValidator } from './user.validator';
import {
  handleValidationErrors,
  authMiddleware,
  requireSuperAdmin,
  signupRateLimiter,
} from '@/middlewares';

const router = Router();
const controller = new UserController();
const validator = new UserValidator(); // Instanciamos el validador

// Autoriza antes de ejecutar validadores que consultan la BD (evita enumeración de IDs y cédulas)
const requireSelfOrSuperAdmin = (req: Request, res: Response, next: NextFunction) => {
  const rawId = String(req.params.id || '').trim();
  const targetId = Number(rawId);
  if (!/^\d+$/.test(rawId) || !Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ message: 'El ID debe ser numérico', data: null });
  }

  const authUserId = Number(req.user?.id);
  const isSuperAdmin = Boolean(req.user?.isSuperAdmin);
  if (!isSuperAdmin && authUserId !== targetId) {
    return res.status(403).json({
      message: 'No tienes permiso para acceder a este usuario.',
      data: null,
    });
  }

  return next();
};

// RUTAS

// 1. Crear: Rate limit -> Validador -> Middleware de Errores -> Controlador
router.post(
  '/',
  signupRateLimiter,
  validator.validateCreate, 
  handleValidationErrors, 
  controller.create
);

// 2. Listar todos: Solo SuperAdmin
router.get('/', authMiddleware, requireSuperAdmin, controller.findAll);

// 3. Obtener uno: Auth -> Self/SuperAdmin -> Validador -> Controlador
router.get(
  '/:id',
  authMiddleware,
  requireSelfOrSuperAdmin,
  validator.validateId, 
  handleValidationErrors, 
  controller.findOne
);

// 4. Actualizar: Auth -> Self/SuperAdmin -> Validador -> Controlador (allowlist en service)
router.patch(
  '/:id',
  authMiddleware,
  requireSelfOrSuperAdmin,
  validator.validateId, 
  validator.validateUpdate, 
  handleValidationErrors, 
  controller.update
);

// 5. Eliminar: Auth -> Self/SuperAdmin -> Validador -> Controlador
router.delete(
  '/:id',
  authMiddleware,
  requireSelfOrSuperAdmin,
  validator.validateId, 
  handleValidationErrors, 
  controller.remove
);

export const UserRoute = router;

export default router;