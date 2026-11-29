# Módulo Reportes - Reporte de Movimientos de Inventario

## ✅ Endpoints actuales (v5.6.0)

Base URL: `/api/v1/report/movements`

**Autenticación:** ✅ Requerida (`Authorization: Bearer <token>`)
**Header Multi-tenant:** `x-business-id: <businessIdHash>`
**Permisos requeridos:** `REPORTS_INVENTORY_VIEW` o `STOCK_MOVEMENTS_READ`

---

## 📍 Endpoints

- `GET /overview` — KPIs y totales del período y filtros aplicados
- `GET /` — Listado paginado de movimientos para tabla en pantalla
- `GET /export` — Datos completos (hasta 10.000 registros) para exportación a Excel
- `GET /pdf` — Stream `application/pdf` con el reporte oficial en formato A4 horizontal

---

### Parámetros de Consulta (Query Params)

| Parámetro | Tipo | Descripción |
| :--- | :--- | :--- |
| `fromDate` | `string` (`YYYY-MM-DD`) | Fecha de inicio del período (por defecto inicio del mes actual) |
| `toDate` | `string` (`YYYY-MM-DD`) | Fecha fin del período (por defecto fin del mes actual) |
| `tzOffset` | `number` | Desfase horario del cliente en minutos (`Date.getTimezoneOffset()`) |
| `search` | `string` | Búsqueda por producto, SKU, motivo, depósito, responsable o lote |
| `type` | `MovementType` | `IN`, `OUT`, `TRANSFER`, `ADJUSTMENT`, `RETURN`, `REVALUATION` |
| `depotId` | `number` | Filtra movimientos por depósito específico |
| `productId` | `number` | Filtra movimientos por producto específico |
| `page` | `number` | Página actual (solo `GET /`, default `1`) |
| `limit` | `number` | Registros por página (solo `GET /`, máx. `100`, default `20`) |

---

### Ejemplo de Respuesta `GET /api/v1/report/movements/overview`

```json
{
  "message": "Overview de movimientos calculado exitosamente",
  "data": {
    "totalMovements": 42,
    "entriesCount": 15,
    "entriesUnits": 320,
    "entriesValue": 1450.5,
    "exitsCount": 20,
    "exitsUnits": 185,
    "exitsValue": 910.25,
    "transfersCount": 4,
    "transfersUnits": 40,
    "adjustmentsCount": 2,
    "returnsCount": 1,
    "revaluationsCount": 0,
    "netUnits": 135,
    "totalMovedValue": 2360.75
  }
}
```
