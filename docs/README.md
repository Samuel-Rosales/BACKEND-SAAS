# Documentación API - BACKEND-SAAS

Documentación completa de la API REST del sistema SaaS.

## 📚 Índice

### Autenticación
- [Autenticación y Middleware](./authentication.md)

### Módulo AIM (Authentication, Identity & Management)
- [Autenticación (Auth)](./modules/aim/auth.md)
- [Usuarios (User)](./modules/aim/user.md)
- [Roles (Role)](./modules/aim/role.md)
- [Miembros de Negocio (Business Member)](./modules/aim/business-member.md)
- [Contactos de Usuario (Contact)](./modules/aim/contact.md)

### Módulo Platform
- [Negocios (Business)](./modules/platform/business.md)
- [Categorías de Negocio (Business Category)](./modules/platform/business-category.md)
- [Suscripciones (Subscription)](./modules/platform/subscription.md)
- [Pagos de Suscripción (Subscription Payment)](./modules/platform/subscription-payment.md)

### Módulo Inventory
- [Categorías de Productos (Category)](./modules/inventory/category.md)
- [Depósitos (Depot)](./modules/inventory/depot.md)
- [Productos (Product)](./modules/inventory/product.md)
- [Unidades de Medida (Measurement Unit)](./modules/inventory/measurement-unit.md)
- [Presentaciones de Producto (Product Presentation)](./modules/inventory/product-presentation.md)
- [Stock por Lotes (Stock Lot)](./modules/inventory/stock-lot.md)
- [Movimientos de Stock (Stock Movement)](./modules/inventory/stock-movement.md)

### Módulo Finance
- [Tasas de Cambio (Exchange Rate)](./modules/finance/exchange-rate.md)
- [Métodos de Pago (Payment Method)](./modules/finance/payment-method.md)
- [Impuestos (Tax)](./modules/finance/tax.md)
- [Caja Registradora (Cash Register)](./modules/finance/cash-register.md)
- [Conteo de Caja (Cash Count)](./modules/finance/cash-count.md)

### Módulo Procurement
- [Proveedores (Supplier)](./modules/procurement/supplier.md)
- [Compras (Purchase)](./modules/procurement/purchase.md)
- [Items de Compra (Purchase Item)](./modules/procurement/purchase-item.md)
- [Pagos de Compra (Purchase Payment)](./modules/procurement/purchase-payment.md)

### Módulo Sales
- [Clientes (Client)](./modules/sales/client.md)
- [Ventas (Sale)](./modules/sales/sale.md)
- [Notas de Crédito (Credit Note)](./modules/sales/credit-note.md)

### Módulo Reportes
- [Reporte de Movimientos (Movements Report)](./modules/report/movements.md)

### Módulo Inteligencia Artificial (Guardián AI)
- [Guardián AI: Streaming SSE, Memoria, Multimodalidad y Subagentes](./modules/ai/guardian-ai.md)

## 🔗 Base URL

```
http://localhost:3000/api/v1
```

## 🔐 Autenticación

La mayoría de los endpoints requieren autenticación mediante JWT. Incluye el token en el header:

```
Authorization: Bearer <tu_token_jwt>
```

## 📝 Convenciones

- **Métodos HTTP**: GET, POST, PATCH, DELETE
- **Formato de Respuesta**: JSON
- **Códigos de Estado**: HTTP estándar (200, 201, 400, 401, 403, 404, 500)

## 📦 Estructura de Respuestas

Todas las respuestas siguen este formato:

```json
{
  "message": "Mensaje descriptivo",
  "data": {} | [] | null,
  "status": 200
}
```

## 🚀 Inicio Rápido

1. **Autenticarse**: `POST /api/v1/aim/auth/login`
2. **Obtener token**: Guarda el token del response
3. **Usar token**: Inclúyelo en el header `Authorization` de las siguientes peticiones
