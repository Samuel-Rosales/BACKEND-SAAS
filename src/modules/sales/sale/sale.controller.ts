import { Request, Response } from 'express';
import { SaleService } from './sale.service';

const service = new SaleService();

export class SaleController {

    async create(req: Request, res: Response) {
        try {
            const { businessId, membershipId } = req.user;

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            if (!membershipId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID del miembro (vendedor) en el header.',
                    data: null
                });
            }
            
            const {data, message, status} = await service.create(
                businessId,
                membershipId,
                req.body,
                Boolean(req.user?.isSuperAdmin)
            );

            return res.status(status).json({
                data,
                message
            });

        } catch (error) {
            console.error('Error en SaleController.create:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno del servidor al crear la venta',
                data: null
            });
        }
    }

    async findAll(req: Request, res: Response) {
        try {
            const { businessId } = req.user!;
            
            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            const query = {
                page: req.query.page ? Number(req.query.page) : undefined,
                limit: req.query.limit ? Number(req.query.limit) : undefined,
                fromDate: req.query.fromDate as string,
                toDate: req.query.toDate as string,
                tzOffset: req.query.tzOffset === undefined ? undefined : Number(req.query.tzOffset),
                clientId: req.query.clientId ? Number(req.query.clientId) : undefined,
                paymentStatus: req.query.paymentStatus as string,
                search: req.query.search as string,
            };

            const {data, message, status, pagination} = await service.findAll(businessId, query);

            return res.status(status).json({
                data,
                message,
                pagination
            });

        } catch (error) {
            console.error('Error en SaleController.findAll:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al obtener las ventas',
                data: null
            });
        }
    }
    
    async findOne(req: Request, res: Response) {
        try {
            const { businessId } = req.user!;
            const id = Number(req.params.id);

            if (isNaN(id)) {
                return res.status(400).json({
                    status: 400,
                    message: 'El ID de la venta debe ser un número válido',
                    data: null
                });
            }

            const {data, message, status} = await service.findOne(businessId, id);

            return res.status(status).json({
                data,
                message
            });

        } catch (error) {
            console.error('Error en SaleController.findOne:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al buscar la venta',
                data: null
            });
        }
    }

    async update(req: Request, res: Response) {
        try {
            const { businessId } = req.user!;
            const id = Number(req.params.id);

            if (isNaN(id)) {
                return res.status(400).json({
                    status: 400,
                    message: 'El ID de la venta debe ser un número válido',
                    data: null
                });
            }

            const {data, message, status} = await service.update(businessId, id, req.body);

            return res.status(status).json({
                data,
                message
            });

        } catch (error) {
            console.error('Error en SaleController.update:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al actualizar la venta',
                data: null
            });
        }
    }

    async addPayment(req: Request, res: Response) {
        try {
            const { businessId } = req.user;

            const saleId = Number(req.params.id);
            //console.log('Received addPayment request for businessId:', businessId, 'with body:', req.body);

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            const { data, message, status } = await service.addPayment(businessId, saleId, req.body);

            return res.status(status).json({
                data,
                message
            });  
        } catch (error) {
            console.error('Error en SaleController.addPayment:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al agregar pago',
                data: null
            });
        }
    }

    async addClientBulkPayment(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            const clientId = Number(req.params.clientId);

            if (!businessId || !clientId || isNaN(clientId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'ID de empresa o cliente inválido.',
                    data: null
                });
            }

            const { data, message, status } = await service.addClientBulkPayment(businessId, clientId, req.body);

            return res.status(status).json({
                data,
                message
            });
        } catch (error) {
            console.error('Error en SaleController.addClientBulkPayment:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al procesar abono global',
                data: null
            });
        }
    }

    async getClientHistory(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            const clientId = Number(req.params.clientId);

            if (!businessId || !clientId || isNaN(clientId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'ID de empresa o cliente inválido.',
                    data: null
                });
            }

            const { data, message, status } = await service.getClientHistory(businessId, clientId);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error en SaleController.getClientHistory:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al obtener el historial del cliente',
                data: null
            });
        }
    }

    async voidClientBulkPayment(req: Request, res: Response) {
        try {
            const { businessId, membershipId, roleCode, isSuperAdmin } = req.user;
            const clientId = Number(req.params.clientId);
            const paymentIds = Array.isArray(req.body?.paymentIds)
                ? req.body.paymentIds.map((id: any) => Number(id)).filter((id: number) => !isNaN(id) && id > 0)
                : [];
            const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';

            if (!businessId || !membershipId || !clientId || isNaN(clientId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'Datos de sesión o cliente inválidos.',
                    data: null
                });
            }

            if (paymentIds.length === 0) {
                return res.status(400).json({
                    status: 400,
                    message: 'Debes indicar los IDs de los tramos del abono global a anular.',
                    data: null
                });
            }

            const { data, message, status } = await service.voidClientBulkPayment(
                businessId,
                clientId,
                paymentIds,
                { memberId: membershipId, roleCode, isSuperAdmin },
                reason
            );

            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error en SaleController.voidClientBulkPayment:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al anular el abono global',
                data: null
            });
        }
    }

    async findCredits(req: Request, res: Response) {
        try {

            const { businessId } = req.user;

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
            const { data, message, status } = await service.findCredits(businessId, search);

            return res.status(status).json({
                data,
                message
            });
        }
        catch (error) {

            console.error('Error en SaleController.findCredits:', error);

            return res.status(500).json({
                status: 500,
                message: 'Error interno al obtener créditos',
                data: null
            });
        }
    }

    async getPaymentHistory(req: Request, res: Response) {
        try {

            const { businessId } = req.user;
            const saleId = Number(req.params.id);

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }
            
            const { data, message, status } = await service.getPaymentHistory(businessId, saleId);

            return res.status(status).json({
                data,
                message
            });
        } catch (error) {

            console.error('Error en SaleController.getPaymentHistory:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al obtener el historial de pagos',
                data: null
            });
        }
    }

    async cancel(req: Request, res: Response) {
        try {
            const { businessId, membershipId } = req.user;
            const saleId = Number(req.params.id);
            //console.log('Received cancel request for businessId:', businessId, 'saleId:', saleId, 'with body:', req.body);
            const reason = req.body.reason as string;

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            if (!membershipId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID del miembro (vendedor) en el header.',
                    data: null
                });
            }

            if (isNaN(saleId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'El ID de la venta debe ser un número válido',
                    data: null
                });
            }

            if (!reason || reason.trim() === '') {
                return res.status(400).json({
                    status: 400,
                    message: 'La razón de la anulación es obligatoria',
                    data: null
                });
            }

            const { data, message, status } = await service.cancel(businessId, saleId, membershipId, reason);

            return res.status(status).json({
                data,
                message
            });

        } catch (error) {
            console.error('Error en SaleController.cancel:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al anular la venta',
                data: null
            });
        }
    }

    async confirmFiscalPrint(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            const saleId = Number(req.params.id);
            const { fiscalInvoiceNumber, printerSerial } = req.body;

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            if (isNaN(saleId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'El ID de la venta debe ser un número válido',
                    data: null
                });
            }

            if (!fiscalInvoiceNumber || String(fiscalInvoiceNumber).trim() === '') {
                return res.status(400).json({
                    status: 400,
                    message: 'El número de factura fiscal SENIAT es obligatorio',
                    data: null
                });
            }

            const { data, message, status } = await service.confirmFiscalPrint(businessId, saleId, {
                fiscalInvoiceNumber: String(fiscalInvoiceNumber).trim(),
                fiscalPrinterSerial: printerSerial ? String(printerSerial).trim() : undefined
            });

            return res.status(status).json({
                data,
                message
            });

        } catch (error) {
            console.error('Error en SaleController.confirmFiscalPrint:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al confirmar factura fiscal',
                data: null
            });
        }
    }

    async changePaymentMethod(req: Request, res: Response) {
        try {
            const { businessId } = req.user!;
            const userId = req.user!.id;
            const saleId = Number(req.params.id);

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            if (isNaN(saleId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'El ID de la venta debe ser un número válido',
                    data: null
                });
            }

            const { data, message, status } = await service.changePaymentMethod(businessId, saleId, userId, req.body);

            return res.status(status).json({
                data,
                message
            });
        } catch (error) {
            console.error('Error en SaleController.changePaymentMethod:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno del servidor al cambiar método de pago',
                data: null
            });
        }
    }

    async applyLateFee(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            const saleId = Number(req.params.id);
            const installmentId = Number(req.params.installmentId);
            const { customPercentage } = req.body || {};

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            if (isNaN(saleId) || isNaN(installmentId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'Los IDs de venta y cuota deben ser números válidos',
                    data: null
                });
            }

            const { data, message, status } = await service.applyLateFee(businessId, saleId, installmentId, customPercentage);

            return res.status(status).json({
                data,
                message
            });
        } catch (error) {
            console.error('Error en SaleController.applyLateFee:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al aplicar mora',
                data: null
            });
        }
    }

    async removeLateFee(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            const saleId = Number(req.params.id);
            const installmentId = Number(req.params.installmentId);

            if (!businessId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa en el header.',
                    data: null
                });
            }

            if (isNaN(saleId) || isNaN(installmentId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'Los IDs de venta y cuota deben ser números válidos',
                    data: null
                });
            }

            const { data, message, status } = await service.removeLateFee(businessId, saleId, installmentId);

            return res.status(status).json({
                data,
                message
            });
        } catch (error) {
            console.error('Error en SaleController.removeLateFee:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al exonerar mora',
                data: null
            });
        }
    }

    async voidPayment(req: Request, res: Response) {
        try {
            const { businessId, membershipId, roleCode, isSuperAdmin } = req.user;
            const saleId = Number(req.params.id);
            const paymentId = Number(req.params.paymentId);
            const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';

            if (!businessId || !membershipId) {
                return res.status(400).json({
                    status: 400,
                    message: 'Falta el ID de la empresa o del miembro en la sesión.',
                    data: null
                });
            }

            if (isNaN(saleId) || isNaN(paymentId)) {
                return res.status(400).json({
                    status: 400,
                    message: 'Los IDs de venta y abono deben ser números válidos.',
                    data: null
                });
            }

            const { data, message, status } = await service.voidPayment(
                businessId,
                saleId,
                paymentId,
                { memberId: membershipId, roleCode, isSuperAdmin },
                reason
            );

            return res.status(status).json({
                data,
                message
            });
        } catch (error) {
            console.error('Error en SaleController.voidPayment:', error);
            return res.status(500).json({
                status: 500,
                message: 'Error interno al anular el abono',
                data: null
            });
        }
    }
}
