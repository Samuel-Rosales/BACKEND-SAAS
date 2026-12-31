import { prisma } from '@/configs';
import { AuthInterface } from './interface/auth.interface';
import bcrypt from 'bcryptjs';
import { generateToken, verifyToken } from '@/utils/jwt.util';

export class AuthService {

    async login(data: AuthInterface) {
        try {
            // 1. Buscar usuario por email
            const user = await prisma.user.findUnique({
            where: { ci: data.ci },
            include: {
                // Incluimos las membresías para que el frontend sepa 
                // a qué empresas puede entrar este usuario
                memberships: {
                where: { isActive: true },
                include: { 
                    business: { select: { id: true, name: true, logoUrl: true } },
                    role: { select: { code: true, name: true } }
                }
                }
            }
            });

            if (!user) {
                return {
                    status: 401,
                    message: 'Credenciales inválidas. Cédula o contraseña incorrecta.',
                    data: null
                };
            }

            // 2. Comparar contraseñas (Hash vs Texto plano)
            const isMatch = await bcrypt.compare(data.password, user.password);

            if (!isMatch) {
                return {
                    status: 401,
                    message: 'Credenciales inválidas. Cédula o contraseña incorrecta.',
                    data: null
                };
            }

            // 3. Generar Token
            // Guardamos el ID del usuario en el token.
            // OJO: No guardamos el businessId todavía, porque el usuario debe ELEGIR a qué empresa entrar.
            const token = generateToken({ id: user.id, ci: user.ci });

            // 4. Retornar datos (Excluyendo contraseña)
            const { password, ...userWithoutPass } = user;

            return {
                status: 200,
                message: 'Inicio de sesión exitoso',
                data: {
                    user: userWithoutPass,
                    token,
                    // El frontend usará esto para mostrar: "¿A qué empresa quieres entrar hoy?"
                    availableBusinesses: user.memberships.map(m => ({
                        businessId: m.businessId,
                        businessName: m.business.name,
                        role: m.role.name,
                        roleCode: m.role.code
                    }))
                }
            };
        } catch (error) {
            console.error(error);

            return {
                status: 500,
                message: 'Error al iniciar sesión',
                data: null
            };
        }
    }

    async getMe(userId: number) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                    id: true,
                    ci: true,
                    name: true,
                    isSuperAdmin: true,
                }
            });

            if (!user) {
                return {
                    message: 'Usuario no encontrado o inactivo',
                    status: 404,
                    data: null
                };
            }

            // Mapeo opcional si tu frontend espera firstName/lastName pero tu DB tiene 'name'
            // const formattedUser = {
            //    ...user,
            //    firstName: user.name.split(' ')[0],
            //    lastName: user.name.split(' ').slice(1).join(' ') || ''
            // };

            return {
                message: 'Perfil de usuario obtenido',
                status: 200,
                data: user // o formattedUser
            };

        } catch (error) {
            console.error('Error en getMe:', error);
            return {
                message: 'Error interno del servidor',
                status: 500,
                data: null
            };
        }
    }

    async refreshToken(token: string) {
        try {
            const decoded = verifyToken(token);
            const userId = Number(decoded?.id);
            if (!decoded || !Number.isInteger(userId) || userId <= 0) {
                return {
                    status: 401,
                    message: 'Token inválido o expirado',
                    data: null
                };
            }

            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: { id: true, ci: true }
            });
            if (!user) {
                return {
                    status: 401,
                    message: 'Usuario no encontrado',
                    data: null
                };
            }

            const newToken = generateToken({ id: user.id, ci: user.ci });

            return {
                status: 200,
                message: 'Token renovado',
                data: { token: newToken }
            };
        } catch (error) {
            console.error('Error en refreshToken:', error);
            return {
                status: 500,
                message: 'Error al renovar token',
                data: null
            };
        }
    }
}