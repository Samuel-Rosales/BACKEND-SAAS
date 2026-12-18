import { body, param, ValidationChain } from 'express-validator';
import { prisma } from '@/configs';

export class MemberValidator {
  public validateAdd: ValidationChain[] = [
    // 1. CÉDULA
    body('ci')
      .trim()
      .notEmpty()
      .withMessage('La cédula es obligatoria')
      .isString()
      .withMessage('La cédula debe ser texto')
      .matches(/^\d{6,10}$/)
      .withMessage('La cédula debe contener solo números (entre 6 y 10 dígitos)'),

    // 2. NOMBRE
    body('name')
      .trim()
      .notEmpty()
      .withMessage('El nombre es obligatorio')
      .isString()
      .withMessage('El nombre debe ser texto'),

    // 3. CONTRASEÑA (Opcional; si no se envía, se usa la cédula)
    body('password')
      .optional({ checkFalsy: true })
      .isString()
      .withMessage('La contraseña debe ser texto')
      .isLength({ min: 6 })
      .withMessage('La contraseña debe tener al menos 6 caracteres'),

    // 4. ROL
    body('roleId')
      .notEmpty()
      .withMessage('El Rol es obligatorio')
      .isInt()
      .toInt()
      .withMessage('El Rol debe ser un número entero')
      .custom(async (roleId, { req }) => {
        const businessId: number | null = req.user?.businessId ?? null;
        const role = await prisma.role.findFirst({
          where: {
            id: roleId,
            code: { not: 'OWNER' },
            OR: [
              ...(businessId ? [{ businessId }] : []),
              { businessId: null },
            ],
          },
        });
        if (!role) throw new Error('El rol especificado no pertenece a esta tienda.');
        return true;
      }),

    // 5. COMISIÓN POR VENTA (Exclusivo PREMIUM)
    body('commissionPercentage')
      .optional({ nullable: true, checkFalsy: true })
      .isFloat({ min: 0, max: 100 })
      .withMessage('El porcentaje de comisión debe estar entre 0% y 100%')
      .toFloat(),
  ];

  public validateUpdate: ValidationChain[] = [
    param('id').isInt().toInt().withMessage('ID inválido'),
    body('name')
      .optional()
      .trim()
      .notEmpty()
      .withMessage('El nombre no puede estar vacío')
      .isString()
      .withMessage('El nombre debe ser texto')
      .isLength({ min: 2, max: 120 })
      .withMessage('El nombre debe tener entre 2 y 120 caracteres'),
    body('roleId')
      .optional()
      .isInt()
      .toInt()
      .withMessage('El Rol debe ser un número entero')
      .custom(async (roleId, { req }) => {
        const businessId: number | null = req.user?.businessId ?? null;
        const role = await prisma.role.findFirst({
          where: {
            id: roleId,
            code: { not: 'OWNER' },
            OR: [
              ...(businessId ? [{ businessId }] : []),
              { businessId: null },
            ],
          },
        });
        if (!role) throw new Error('El rol especificado no pertenece a esta tienda.');
        return true;
      }),
    body('isActive').optional().isBoolean().withMessage('El estado debe ser un booleano'),
    body('commissionPercentage')
      .optional({ nullable: true, checkFalsy: true })
      .isFloat({ min: 0, max: 100 })
      .withMessage('El porcentaje de comisión debe estar entre 0% y 100%')
      .toFloat(),
  ];

  public validateUpdatePermissions: ValidationChain[] = [
    param('id').isInt().toInt().withMessage('ID inválido'),
    body('resetToRole').optional().isBoolean().withMessage('resetToRole debe ser booleano'),
    body('permissionCodes').optional().isArray().withMessage('permissionCodes debe ser un arreglo'),
  ];

  public validateId: ValidationChain[] = [
    param('id').isInt().toInt().withMessage('ID inválido'),
  ];
}
