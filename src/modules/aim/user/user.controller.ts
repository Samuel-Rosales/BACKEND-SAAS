import { Request, Response } from 'express';
import { UserService } from './user.service';

export class UserController {
    private service = new UserService();

    private canAccessUser(req: Request, targetUserId: number): boolean {
        const authUserId = Number(req.user?.id);
        const isSuperAdmin = Boolean(req.user?.isSuperAdmin);
        return isSuperAdmin || (Number.isInteger(authUserId) && authUserId === targetUserId);
    }

    create = async (req: Request, res: Response) => {
        const { message, status, data } = await this.service.create(req.body);

        return res.status(status).json({
            message,
            data
        });
    };

    findAll = async (req: Request, res: Response) => {

        const { message, status, data } = await this.service.findAll();

        return res.status(status).json({
            data,
            message
        });
    };

    findOne = async (req: Request, res: Response) => {

        const targetId = Number(req.params.id);
        if (!this.canAccessUser(req, targetId)) {
            return res.status(403).json({
                message: 'No tienes permiso para acceder a este usuario.',
                data: null
            });
        }

        const { message, status, data } = await this.service.findOne(targetId);
        
        return res.status(status).json({
            message,
            data
        });
    };

    update = async (req: Request, res: Response) => {

        const targetId = Number(req.params.id);
        if (!this.canAccessUser(req, targetId)) {
            return res.status(403).json({
                message: 'No tienes permiso para modificar este usuario.',
                data: null
            });
        }

        const { message, status, data } = await this.service.update(targetId, req.body);
        
        return res.status(status).json({
            message,
            data
        });
    };

    remove = async (req: Request, res: Response) => {

        const targetId = Number(req.params.id);
        if (!this.canAccessUser(req, targetId)) {
            return res.status(403).json({
                message: 'No tienes permiso para eliminar este usuario.',
                data: null
            });
        }

        const { status, message, data } = await this.service.remove(targetId);
        
        return res.status(status).json({
            message,
            data
        });
    };
}