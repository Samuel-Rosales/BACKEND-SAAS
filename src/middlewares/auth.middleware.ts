import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '@/utils/jwt.util';
import { prisma } from '@/configs';
import { HashId } from '@/utils/hash-id';

// Extendemos la interfaz de Express para que req.user exista
declare global {
  namespace Express {
    interface Request {
      user?: any; // Aquí guardaremos los datos del usuario decodificado
    }
  }
}

export const authMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'No autorizado. Token faltante.' });
  }

  const token = authHeader.split(' ')[1];

  let decoded: any;
  try {
    decoded = verifyToken(token);
    if (!decoded || !decoded.id) {
      return res.status(401).json({ message: 'Token inválido o expirado.' });
    }
  } catch (jwtErr) {
    return res.status(401).json({ message: 'Token inválido o expirado.' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: decoded.id } });
    if (!user) return res.status(401).json({ message: 'Usuario no encontrado.' });

    req.user = user;

    const businessIdHeader = req.headers['x-business-id'];
    
    if (businessIdHeader && typeof businessIdHeader === 'string') {
      const hashId = new HashId();
      const businessId = Number(hashId.decode(businessIdHeader));

      // Validamos que sea un número válido
      if (isNaN(businessId)) {
        return res.status(400).json({ message: 'Header x-business-id inválido' });
      }

      // Aseguramos que el negocio exista
      const businessExists = await prisma.business.findUnique({ where: { id: businessId }, select: { id: true } });
      if (!businessExists) {
        return res.status(404).json({ message: 'Negocio no encontrado.' });
      }

      // Intentamos resolver membresía (para obtener roleId/membershipId cuando aplique)
      const membership = await prisma.businessMember.findFirst({
        where: {
          userId: user.id,
          businessId: businessId,
          isActive: true,
        },
      });

      // Si NO hay membresía:
      // - Super admin: permitimos seleccionar el negocio de forma transparente (sin aparecer en la lista de empleados de la tienda)
      //   resolviendo una membresía operativa de respaldo (Dueño o primer miembro activo) para trazabilidad interna en escrituras.
      // - Usuario normal: 403.
      if (!membership && !user.isSuperAdmin) {
        return res.status(403).json({ message: 'No tienes acceso a esta empresa.' });
      }

      // Inyectamos el ID seguro del negocio
      req.user.businessId = businessId;

      if (membership) {
        req.user.roleId = membership.roleId;
        req.user.membershipId = membership.id;
      } else if (user.isSuperAdmin) {
        const fallbackMembership =
          (await prisma.businessMember.findFirst({
            where: { businessId, isActive: true, role: { code: 'OWNER' } },
            orderBy: { id: 'asc' },
          })) ||
          (await prisma.businessMember.findFirst({
            where: { businessId, isActive: true },
            orderBy: { id: 'asc' },
          }));

        if (fallbackMembership) {
          req.user.roleId = fallbackMembership.roleId;
          req.user.membershipId = fallbackMembership.id;
          req.user.isVirtualSuperAdminAccess = true;
        }
      }
    }

    next();
  } catch (error) {
    console.error('[authMiddleware] DB/Internal error during auth check:', error);
    // Un error de base de datos o timeout jamás debe retornar 401 porque causa que el frontend cierre la sesión
    res.status(500).json({ message: 'Error interno de autenticación en el servidor.' });
  }
};
