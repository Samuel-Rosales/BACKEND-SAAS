import { Conditions, SaleType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';

export interface CreateSaleInstallmentDto {
    number: number;
    amount: Decimal;
    amountPaid?: Decimal; 
    dueDate: Date | string;
}

export interface CreateSaleItemDto {
    productId: number;
    productPresentationId?: number; // Opcional (Si es null, es la unidad base)
    quantity: number; // Cantidad visual (ej: 2 Cajas)
    price?: Decimal | number; // Opcional: Sobreescribir precio del sistema (ej: Varios / Concepto Libre)
    depotId?: number;
    customName?: string; // Opcional: Nombre personalizado para ítems libres
    isVarios?: boolean; // Opcional: Flag de ítem comodín de servicio
    // discount?: number; // Opcional: Descuento por línea (Lo dejaremos para v3 si quieres simplificar ahora)
}

export interface CreateSalePaymentDto {
    paymentMethodId: number;
    amount: number;
    reference: string;
    exchangeRateId: number;
    paymentProofUrl?: string; // Comprobante de pago
    cashRegisterId?: number | null; // Opcional: Para ingresar a caja de turno en mostrador
}


export interface CreateSaleInterface {
    clientId: number;
    memberId?: number; // Vendedor seleccionado para asignar venta y comisión (Plan PREMIUM)
    sellerMemberId?: number; // Alias para compatibilidad
    exchangeRateId: number;
    type: SaleType; // RETAIL / WHOLESALE
    depotId: number;
    
    // --- FINANZAS ---
    discount?: Decimal; // Descuento global en MONTO (USD). Ej: 10.00
    
    // --- CONDICIONES ---
    condition: Conditions; // CASH / CREDIT
    installments?: CreateSaleInstallmentDto[]; // Obligatorio si es CREDIT

    items: CreateSaleItemDto[];
    payments: CreateSalePaymentDto[]; // Puede estar vacío si es Crédito total
    
    paymentDueDate?: Date | string; // Fecha límite general (para reportes rápidos)
    totalAmount?: Decimal; // Monto total final (para validación)
    subTotal?: Decimal; // Monto subtotal (para validación)
    taxAmount?: Decimal; // Monto total de impuestos (para validación)
    showTaxDetails?: boolean; // Modo sin IVA si está desactivado el desglose
    orderIds?: number[]; // IDs de pedidos de restaurante a marcar como pagados
    quotationId?: number; // ID de cotización a marcar como facturada/convertida
    offlineId?: string; // UUID único para idempotencia de ventas offline
    isOfflineSync?: boolean; // Indica que proviene del Sync Worker offline
}