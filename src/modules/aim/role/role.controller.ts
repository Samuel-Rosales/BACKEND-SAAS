import { Request, Response } from 'express';
import { RoleService } from './role.service';
import { canAccessBusinessPermission } from '@/utils';

export class RoleController {
  private service = new RoleService();

  private async ensureRoleMutationAuthorized(req: Request, res: Response): Promise<boolean> {
    const businessId: number | null = req.user?.businessId ?? null;
    const isSuperAdmin = Boolean(req.user?.isSuperAdmin);

    if (businessId === null) {
      if (!isSuperAdmin) {
        res.status(403).json({ message: 'Acceso restringido al administrador general.', data: null });
        return false;
      }
      return true;
    }

    const allowed = await canAccessBusinessPermission(
      req.user?.roleCode || '',
      ['BUSINESS_SETTINGS_EDIT', 'MEMBERS_MANAGE'],
      isSuperAdmin,
      {
        businessId,
        roleId: req.user?.roleId,
        memberId: req.user?.membershipId,
      },
    );

    if (!allowed) {
      res.status(403).json({
        message: 'No tienes permisos para administrar los roles de esta empresa.',
        data: null,
      });
      return false;
    }

    return true;
  }

  create = async (req: Request, res: Response) => {
    if (!(await this.ensureRoleMutationAuthorized(req, res))) return;
    const businessId: number | null = req.user?.businessId ?? null;
    const { status, data, message } = await this.service.create(req.body, businessId);
    res.status(status).json({ message, data });
  };

  findAll = async (req: Request, res: Response) => {
    const businessId: number | null = req.user?.businessId ?? null;
    const { status, data, message } = await this.service.findAll(businessId);
    res.status(status).json({ message, data });
  };

  findAllWithOwner = async (req: Request, res: Response) => {
    if (!(await this.ensureRoleMutationAuthorized(req, res))) return;
    const businessId: number | null = req.user?.businessId ?? null;
    const { status, data, message } = await this.service.findAllWithOwner(businessId);
    res.status(status).json({ message, data });
  };

  findOne = async (req: Request, res: Response) => {
    const { id } = req.params;
    const businessId: number | null = req.user?.businessId ?? null;
    const { status, data, message } = await this.service.findOne(+id, businessId);
    res.status(status).json({ message, data });
  };

  update = async (req: Request, res: Response) => {
    if (!(await this.ensureRoleMutationAuthorized(req, res))) return;
    const { id } = req.params;
    const businessId: number | null = req.user?.businessId ?? null;
    const { status, data, message } = await this.service.update(+id, req.body, businessId);
    res.status(status).json({ message, data });
  };

  remove = async (req: Request, res: Response) => {
    if (!(await this.ensureRoleMutationAuthorized(req, res))) return;
    const { id } = req.params;
    const businessId: number | null = req.user?.businessId ?? null;
    const { status, data, message } = await this.service.remove(+id, businessId);
    res.status(status).json({ message, data });
  };
}
