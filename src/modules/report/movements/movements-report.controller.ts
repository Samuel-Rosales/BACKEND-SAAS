import { Request, Response } from 'express';
import React from 'react';
import { renderToStream } from '@react-pdf/renderer';
import { Readable } from 'stream';
import { MovementsReportService, type MovementsReportQuery } from './movements-report.service';
import MovementsReportPDF from '@/templates/MovementsReport';

const movementsReportService = new MovementsReportService();

const extractQuery = (req: Request): MovementsReportQuery => ({
    fromDate: req.query.fromDate as string | undefined,
    toDate: req.query.toDate as string | undefined,
    tzOffset: req.query.tzOffset === undefined ? undefined : Number(req.query.tzOffset),
    search: req.query.search as string | undefined,
    type: req.query.type as string | undefined,
    depotId: req.query.depotId as string | undefined,
    productId: req.query.productId as string | undefined,
    page: req.query.page as string | undefined,
    limit: req.query.limit as string | undefined
});

export class MovementsReportController {

    getOverview = async (req: Request, res: Response) => {
        const { businessId } = req.user;
        if (!businessId) {
            return res.status(400).json({ message: 'Falta el header x-business-id' });
        }

        try {
            const result = await movementsReportService.getOverview(businessId, extractQuery(req));
            if (result.status !== 200) {
                return res.status(result.status).json({ error: result.message });
            }

            return res.status(200).json({
                message: result.message,
                data: result.data
            });
        } catch (error) {
            console.error('Error en MovementsReportController.getOverview:', error);
            return res.status(500).json({ error: 'Error interno al calcular overview de movimientos' });
        }
    };

    getMovements = async (req: Request, res: Response) => {
        const { businessId } = req.user;
        if (!businessId) {
            return res.status(400).json({ message: 'Falta el header x-business-id' });
        }

        try {
            const result = await movementsReportService.getMovements(businessId, extractQuery(req));
            if (result.status !== 200) {
                return res.status(result.status).json({ error: result.message });
            }

            return res.status(200).json({
                message: result.message,
                data: result.data,
                pagination: result.pagination
            });
        } catch (error) {
            console.error('Error en MovementsReportController.getMovements:', error);
            return res.status(500).json({ error: 'Error interno al obtener reporte de movimientos' });
        }
    };

    getExportData = async (req: Request, res: Response) => {
        const { businessId } = req.user;
        if (!businessId) {
            return res.status(400).json({ message: 'Falta el header x-business-id' });
        }

        try {
            const result = await movementsReportService.getExportData(businessId, extractQuery(req), 10000);
            if (result.status !== 200 || !result.data) {
                return res.status(result.status).json({ error: result.message });
            }

            return res.status(200).json({
                message: result.message,
                data: result.data
            });
        } catch (error) {
            console.error('Error en MovementsReportController.getExportData:', error);
            return res.status(500).json({ error: 'Error interno al exportar reporte de movimientos' });
        }
    };

    generatePDF = async (req: Request, res: Response) => {
        const { businessId } = req.user;
        if (!businessId) {
            return res.status(400).json({ message: 'Falta el header x-business-id' });
        }

        try {
            const result = await movementsReportService.getExportData(businessId, extractQuery(req), 3000);
            if (result.status !== 200 || !result.data) {
                return res.status(result.status).json({ error: result.message });
            }

            const pdfStream = await renderToStream(
                React.createElement(MovementsReportPDF, {
                    businessName: result.data.businessName,
                    logoUrl: result.data.logoUrl,
                    fromDate: result.data.fromDate,
                    toDate: result.data.toDate,
                    filters: result.data.filters,
                    overview: result.data.overview,
                    movements: result.data.movements,
                    truncated: result.data.truncated
                }) as any
            );

            const filename = `reporte-movimientos-${result.data.fromDate}_${result.data.toDate}.pdf`;
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${filename}"`);

            req.on('close', () => {
                if (!res.writableFinished) {
                    (pdfStream as Readable).destroy();
                }
            });

            pdfStream.on('error', (err) => {
                console.error('Error en stream del PDF de movimientos:', err);
                if (!res.headersSent) {
                    res.status(500).json({ error: 'Error al compilar el documento PDF' });
                }
            });

            pdfStream.pipe(res);
        } catch (error) {
            console.error('Error generando PDF de reporte de movimientos:', error);
            return res.status(500).json({ error: 'Error interno al generar PDF de movimientos' });
        }
    };
}
