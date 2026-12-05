import { Request, Response } from 'express';
import { MemberService } from '@/modules/aim/business-member/member.service';
import { permissionService } from '@/modules/aim/permission/permission.service';

export class MemberController {
    private service = new MemberService();

    addMember = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const { status, message, data } = await this.service.addMember(businessId, req.body);

        return res.status(status).json({
            data,
            message
        });
    };

    findAll = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const query = {
            page: req.query.page ? Number(req.query.page) : undefined,
            limit: req.query.limit ? Number(req.query.limit) : undefined
        };

        const { status, message, data, pagination } = await this.service.findAll(businessId, query);

        return res.status(status).json({
            data,
            message,
            pagination
        });
    };

    findOne = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const { id } = req.params;
        const { status, message, data } = await this.service.findOne(businessId, +id);

        return res.status(status).json({
            data,
            message
        });
    };

    update = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const { id } = req.params;
        const { status, message, data } = await this.service.update(businessId, +id, req.body);

        return res.status(status).json({
            data,
            message
        });
    };

    remove = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const { id } = req.params;
        const { status, message, data } = await this.service.remove(businessId, +id);

        return res.status(status).json({
            data,
            message
        });
    };

    getPermissions = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const { id } = req.params;
        const { status, message, data } = await permissionService.getMemberPermissionDetails(businessId, +id);

        return res.status(status).json({
            data,
            message
        });
    };

    updatePermissions = async (req: Request, res: Response) => {
        const businessId = req.user.businessId;

        if (!businessId) {
            return res.status(400).json({
                message: 'El ID del negocio es obligatorio',
                data: null
            });
        }

        const { id } = req.params;
        const { status, message, data } = await permissionService.updateMemberPermissions(
            businessId,
            +id,
            req.body
        );

        return res.status(status).json({
            data,
            message
        });
    };
}
