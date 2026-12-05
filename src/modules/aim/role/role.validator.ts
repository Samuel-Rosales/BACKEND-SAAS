import { body, param, ValidationChain } from 'express-validator';
import { prisma } from '@/configs';

export class RoleValidator {
  public validateCreate: ValidationChain[] = [
    body('name')
      .trim()
      .notEmpty()
      .withMessage('El nombre del rol es obligatorio')
      .isString()
      .isLength({ min: 2, max: 60 })
      .withMessage('El nombre del rol debe tener entre 2 y 60 caracteres')
      .custom(async (name, { req }) => {
        const businessId: number | null = req.user?.businessId ?? null;
        const exist = await prisma.role.findFirst({
          where: {
            businessId,
            name: { equals: name.trim(), mode: 'insensitive' },
          },
        });
        if (exist) throw new Error(`Ya existe un rol llamado "${name.trim()}".`);
        return true;
      }),

    body('code')
      .optional({ values: 'falsy' })
      .trim()
      .isUppercase()
      .withMessage('El código debe estar en MAYÚSCULAS')
      .matches(/^[A-Z0-9_]+$/)
      .withMessage('El código solo puede contener letras mayúsculas, números y guiones bajos')
      .custom(async (code, { req }) => {
        const businessId: number | null = req.user?.businessId ?? null;
        const exist = await prisma.role.findFirst({
          where: { businessId, code },
        });
        if (exist) throw new Error(`El código ${code} ya existe.`);
        return true;
      }),

    body('permissions')
      .optional()
      .isArray()
      .withMessage('permissions debe ser un arreglo'),
  ];

  public validateUpdate: ValidationChain[] = [
    param('id').isInt().toInt(),

    body('name')
      .optional()
      .trim()
      .isLength({ min: 2, max: 60 })
      .withMessage('El nombre del rol debe tener entre 2 y 60 caracteres')
      .custom(async (name, { req }) => {
        const id = Number(req.params?.id);
        const businessId: number | null = req.user?.businessId ?? null;
        const exist = await prisma.role.findFirst({
          where: {
            businessId,
            name: { equals: name.trim(), mode: 'insensitive' },
            NOT: { id },
          },
        });
        if (exist) throw new Error(`Ya existe otro rol llamado "${name.trim()}".`);
        return true;
      }),

    body('code')
      .optional({ values: 'falsy' })
      .trim()
      .isUppercase()
      .matches(/^[A-Z0-9_]+$/)
      .custom(async (code, { req }) => {
        const id = Number(req.params?.id);
        const businessId: number | null = req.user?.businessId ?? null;
        const exist = await prisma.role.findFirst({
          where: { businessId, code, NOT: { id } },
        });
        if (exist) throw new Error(`El código ${code} ya está en uso.`);
        return true;
      }),

    body('permissions')
      .optional()
      .isArray()
      .withMessage('permissions debe ser un array'),
  ];

  public validateId: ValidationChain[] = [
    param('id').isInt().toInt().withMessage('ID inválido'),
  ];
}
