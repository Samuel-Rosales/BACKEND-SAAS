import { Request, Response } from 'express';
import { StoreService } from './store.service';
import { ImageBankService } from './imageBank.service';

const service = new StoreService();

export class StoreController {
    async getPublicStorefront(req: Request, res: Response) {
        try {
            const { slug } = req.params;
            const { status, message, data } = await service.getPublicStorefront(slug);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.getPublicStorefront:', error);
            return res.status(500).json({ message: 'Error interno al cargar la tienda online', data: null });
        }
    }

    async createPublicOrder(req: Request, res: Response) {
        try {
            const { slug } = req.params;
            const origin = (req.headers.origin as string) || req.body?.origin || null;
            const { status, message, data } = await service.createPublicOrder(slug, req.body, origin);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.createPublicOrder:', error);
            return res.status(500).json({ message: 'Error interno al registrar el pedido online', data: null });
        }
    }

    async trackPublicOrder(req: Request, res: Response) {
        try {
            const { token } = req.params;
            const { status, message, data } = await service.getPublicOrderTracking(token);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.trackPublicOrder:', error);
            return res.status(500).json({ message: 'Error interno al consultar seguimiento del pedido', data: null });
        }
    }

    async getPublicDelivery(req: Request, res: Response) {
        try {
            const { token } = req.params;
            const { status, message, data } = await service.getPublicDeliveryInfo(token);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.getPublicDelivery:', error);
            return res.status(500).json({ message: 'Error interno al cargar datos de delivery', data: null });
        }
    }

    async confirmPublicDelivery(req: Request, res: Response) {
        try {
            const { token } = req.params;
            const { status, message, data } = await service.confirmPublicDelivery(token, req.body?.code);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.confirmPublicDelivery:', error);
            return res.status(500).json({ message: 'Error interno al confirmar entrega', data: null });
        }
    }

    async invoiceOrder(req: Request, res: Response) {
        try {
            const { businessId, membershipId } = req.user;
            const orderId = Number(req.params.orderId);
            const origin = (req.headers.origin as string) || null;
            if (!businessId || !membershipId || !orderId) {
                return res.status(400).json({ message: 'Parámetros inválidos', data: null });
            }
            const { status, message, data } = await service.invoiceOnlineOrder(businessId, membershipId, orderId, origin);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.invoiceOrder:', error);
            return res.status(500).json({ message: 'Error interno al facturar el pedido online', data: null });
        }
    }

    async getConfig(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const { status, message, data } = await service.getStoreConfig(businessId);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.getConfig:', error);
            return res.status(500).json({ message: 'Error interno al obtener configuración de tienda', data: null });
        }
    }

    async updateConfig(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const { status, message, data } = await service.updateStoreConfig(businessId, req.body);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.updateConfig:', error);
            return res.status(500).json({ message: 'Error interno al actualizar configuración de tienda', data: null });
        }
    }

    async getPendingCount(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const { status, message, data } = await service.getPendingOrdersCount(businessId);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.getPendingCount:', error);
            return res.status(500).json({ message: 'Error interno al contar pedidos pendientes', data: null });
        }
    }

    async listOrders(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const origin = (req.headers.origin as string) || null;
            const { status, message, data, pagination } = await service.listOnlineOrders(businessId, origin, {
                search: req.query.search ? String(req.query.search) : undefined,
                status: req.query.status ? String(req.query.status) : undefined,
                deliveryType: req.query.deliveryType ? String(req.query.deliveryType) : undefined,
                invoiced: req.query.invoiced ? String(req.query.invoiced) : undefined,
                dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
                dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
                page: req.query.page ? Number(req.query.page) : 1,
                limit: req.query.limit ? Number(req.query.limit) : 10,
            });
            return res.status(status).json({ data, pagination, message });
        } catch (error) {
            console.error('Error in StoreController.listOrders:', error);
            return res.status(500).json({ message: 'Error interno al listar pedidos online', data: null });
        }
    }

    async getReports(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const { status, message, data } = await service.getStoreReports(
                businessId,
                req.query.dateFrom ? String(req.query.dateFrom) : undefined,
                req.query.dateTo ? String(req.query.dateTo) : undefined
            );
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.getReports:', error);
            return res.status(500).json({ message: 'Error interno al generar reportes de tienda', data: null });
        }
    }

    async updateOrderStatus(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            const orderId = Number(req.params.orderId);
            if (!businessId || !orderId) {
                return res.status(400).json({ message: 'Parámetros inválidos', data: null });
            }
            const origin = (req.headers.origin as string) || null;
            const { status, message, data } = await service.updateOrderStatus(businessId, orderId, req.body.status, origin);
            return res.status(status).json({ data, message });
        } catch (error) {
            console.error('Error in StoreController.updateOrderStatus:', error);
            return res.status(500).json({ message: 'Error interno al actualizar estado del pedido', data: null });
        }
    }

    async searchImageBank(req: Request, res: Response) {
        try {
            const q = String(req.query.q || '').trim();
            const barcode = req.query.barcode ? String(req.query.barcode).trim() : undefined;
            if (!q && !barcode) {
                return res.status(200).json({ data: [], message: 'Escribe un nombre o código de barras para buscar' });
            }
            const data = await ImageBankService.search(q, barcode);
            return res.status(200).json({ data, message: 'OK' });
        } catch (error) {
            console.error('Error in StoreController.searchImageBank:', error);
            return res.status(500).json({ message: 'Error al buscar en el banco de imágenes', data: [] });
        }
    }

    async previewImageAutocomplete(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const data = await ImageBankService.previewAutocomplete(Number(businessId));
            return res.status(200).json({ data, message: 'OK' });
        } catch (error) {
            console.error('Error in StoreController.previewImageAutocomplete:', error);
            return res.status(500).json({ message: 'Error al buscar coincidencias de imágenes', data: null });
        }
    }

    async applyImageBank(req: Request, res: Response) {
        try {
            const { businessId } = req.user;
            if (!businessId) return res.status(400).json({ message: 'Falta businessId', data: null });
            const { items } = req.body || {};
            // Forzar overwrite=false para nunca pisar fotos propias ni limpiar imagePublicId existente
            const data = await ImageBankService.applyImages(Number(businessId), items, false);
            return res.status(200).json({
                data,
                message: `Se asignaron ${data.updatedCount} imagen(es) correctamente.`,
            });
        } catch (error: any) {
            console.error('Error in StoreController.applyImageBank:', error);
            return res.status(error?.statusCode || 500).json({
                message: error?.message || 'Error al aplicar imágenes del banco',
                data: null,
            });
        }
    }
}
