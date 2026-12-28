import axios from 'axios';
import { executeAiTool, getAllowedToolDeclarations, resolveActiveMemberForUser } from './ai.tools';
import {
    ChatHistoryMessage,
    AiChatResponse,
    AiChatAction,
    AiSubagentInfo,
    AiUserContext,
    AiAttachment
} from './ai.interface';
import { AiUsageService, BusinessAiUsageInfo } from './ai.usage.service';
import { routeAiIntent } from './ai.router';
import { AiMemoryService, PersistedAiMessage } from './ai.memory.service';
import { AiTtsService } from './ai.tts.service';
import {
    AI_TUTORIALS_CATALOG,
    TUTORIALS_SYSTEM_PROMPT_BLOCK,
    buildTutorialNavigateAction,
    getTutorialById,
    isTutorialOrHowToQuestion,
    matchTutorialVideos
} from './ai.tutorials';
import { resolveBusinessExchangeRate } from '@/utils';
import { prisma } from '@/configs';

export const AI_SUBAGENTS: Record<string, AiSubagentInfo> = {
    SALES_BILLING: {
        id: 'ventas-facturacion',
        name: 'Especialista en Ventas & POS',
        badge: '🛒 Especialista en Ventas & POS',
        role: 'Tickets de caja, facturación SENIAT, tasa oficial BCV, comisiones y metas comerciales'
    },
    INVENTORY_SPECIALIST: {
        id: 'perito-inventario',
        name: 'Perito de Inventario & Stock',
        badge: '📦 Perito de Inventario & Stock',
        role: 'Existencias, Kardex, movimientos, órdenes de compra y rotación de productos'
    },
    COLLECTIONS_MANAGER: {
        id: 'gestor-cobranzas',
        name: 'Gestor de Créditos & Cobranzas',
        badge: '💳 Gestor de Créditos & Cobranzas',
        role: 'Cuentas por cobrar, control de morosos, cobranza por WhatsApp y abonos en cascada'
    },
    FINANCIAL_AUDITOR: {
        id: 'auditor-financiero',
        name: 'Auditor Financiero & Cajas',
        badge: '📊 Auditor Financiero & Cajas',
        role: 'Arqueos ciegos, comparativas de períodos, margen de ganancia, gastos y fugas'
    },
    RESTAURANT_CHEF: {
        id: 'operador-restaurante',
        name: 'Coordinador de Restaurante & Mesas',
        badge: '🍽️ Coordinador de Restaurante & Mesas',
        role: 'Control de mesas activas, pedidos de cocina y cuentas abiertas del salón'
    },
    OPERATIVE_TUTOR: {
        id: 'tutor-sistema',
        name: 'Tutor Operativo del Sistema',
        badge: '🖥️ Tutor Operativo del Sistema',
        role: 'Guía interactiva paso a paso para operar y administrar el software Guardián'
    }
};

export interface AiStreamEvent {
    type: 'status' | 'delta' | 'done' | 'error';
    text?: string;
    response?: AiChatResponse;
    error?: string;
}

const TOOL_STATUS_LABELS: Record<string, string> = {
    consultar_resumen_ventas: 'Consultando ventas del período...',
    consultar_ventas_por_producto: 'Analizando ventas del producto...',
    consultar_top_productos_mas_vendidos: 'Calculando ranking de más vendidos...',
    consultar_ultimas_ventas: 'Buscando últimas facturas emitidas...',
    consultar_top_clientes: 'Consultando mejores clientes...',
    consultar_cotizaciones_presupuestos: 'Revisando cotizaciones activas...',
    consultar_comisiones_vendedores: 'Calculando comisiones de vendedores...',
    generar_pdf_ventas: 'Generando enlace PDF de ventas...',
    ejecutar_crear_venta: 'Validando datos de la venta en POS...',
    consultar_valorizacion_inventario: 'Valorizando inventario actual...',
    consultar_informacion_producto: 'Consultando ficha y existencias del producto...',
    consultar_productos_stock_bajo: 'Verificando alertas de stock bajo...',
    consultar_reporte_almacenes_depositos: 'Auditando depósitos y almacenes...',
    consultar_reporte_movimientos: 'Consultando reporte y Kardex de movimientos...',
    generar_exportacion_movimientos: 'Preparando exportación Excel/PDF de movimientos...',
    ejecutar_ajuste_movimiento_stock: 'Validando ajuste formal en Kardex...',
    consultar_ordenes_compra: 'Revisando órdenes de compra...',
    sugerir_reposicion_compras_proveedores: 'Calculando sugerencia predictiva de compras...',
    generar_promociones_combos_estancados: 'Detectando mercancía dormida y armando combos...',
    ejecutar_cambiar_precio_producto: 'Procesando actualización de precio...',
    ejecutar_crear_producto: 'Validando registro de producto...',
    consultar_cuentas_por_cobrar_y_deudores: 'Auditando cuentas por cobrar...',
    consultar_resumen_cobranza: 'Consultando abonos y cobranzas...',
    generar_pdf_cobranza: 'Generando PDF de cuentas por cobrar...',
    generar_mensaje_cobranza_whatsapp: 'Preparando recordatorio de cobranza por WhatsApp...',
    ejecutar_abonar_a_cliente: 'Validando abono de deuda del cliente...',
    consultar_gastos_operativos: 'Consultando gastos operativos...',
    consultar_ingresos_consolidados: 'Consolidando ingresos de contado y cobranzas...',
    consultar_compras_proveedores: 'Consultando facturas de compra a proveedores...',
    consultar_estado_cajas: 'Verificando sesiones de caja registradora...',
    consultar_datos_empresa: 'Consultando configuración y tasa de la empresa...',
    consultar_reporte_financiero: 'Calculando balance financiero y margen neto...',
    comparar_periodos_negocio: 'Comparando métricas entre períodos...',
    auditar_fugas_y_dinero_dormido: 'Ejecutando auditoría forense de fugas...',
    auditar_fraude_y_anulaciones_caja: 'Auditando anulaciones y descuentos en caja...',
    consultar_resumen_apertura_matutino: 'Compilando briefing ejecutivo de apertura...',
    ejecutar_crear_gasto: 'Validando registro de gasto operativo...',
    consultar_estado_restaurante: 'Consultando ocupación de mesas y pedidos...'
};

const OPERATIVE_MANUAL_SECTION = `
============================================================
MANUAL Y TUTOR OPERATIVO DEL SISTEMA GUARDIÁN (GUÍA PASO A PASO):
============================================================
Cuando el usuario pregunte "cómo hago para...", "dónde está la opción...", "cómo se registra...", "cómo anulo...", "cómo pauso...", "explícame cómo funciona...", o tenga dudas sobre el sistema, dale una respuesta didáctica, estructurada con:
  - Ruta exacta en el menú lateral de la interfaz.
  - Pasos numerados claros y directos.
  - Permisos o requisitos (ej: si requiere rol de Administrador o tener caja abierta).
  - Impacto en el negocio (qué sucede automáticamente tras la acción).

RUTAS Y PROCEDIMIENTOS CLAVE DEL SISTEMA:
1. ¿CÓMO REGISTRAR UN GASTO U OPERACIÓN DE EGRESO?
   - Ruta: Menú lateral izquierdo -> Gastos -> Botón superior "+ Registrar Gasto".
   - Pasos:
     1. Ingresa el Concepto / Título del gasto (ej: "Compra de bolsas", "Pago de internet").
     2. Selecciona la Categoría (Servicios, Suministros, Nómina, Alquiler).
     3. Indica el Monto (en USD o Bs) y el método de pago utilizado.
     4. Opcional: Coloca el número de referencia y beneficiario, luego "Guardar Gasto".
2. ¿CÓMO ANULAR UNA VENTA O FACTURA?
   - Ruta: Menú lateral izquierdo -> Ventas / Facturas -> "Ver Detalles" (ojo) -> Botón rojo "Anular Venta".
   - Requiere Administrador; reingresa stock y descuenta el monto de caja.
3. ¿CÓMO PAUSAR Y RETOMAR VENTAS EN EL POS?
   - En Ventas / POS, pulsa "[⏸️ Pausar]" para dejar el ticket en espera y "[⏳ En Espera (X)]" para retomarlo.
4. ¿CÓMO APLICAR EL 10% DE MORA A UN CRÉDITO VENCIDO?
   - Activar en Configuración -> Políticas de Crédito; luego en Créditos -> Cobranzas -> Ver Detalles -> Plan de Cuotas -> "Aplicar Mora +10%".
5. ¿CÓMO VENDER A CRÉDITO Y RECARGO DEL 10% / 20%?
   - Configurar en Políticas de Crédito y seleccionar "A Crédito" al cobrar en el POS.
6. ¿CÓMO REALIZAR UN CIERRE DE CAJA (CIERRE X Y CIERRE Z)?
   - Ruta: Cajas Registradoras -> Cierre de Caja (X para arqueo parcial, Z para definitivo diario).
7. ¿CÓMO REGISTRAR O ACTUALIZAR PRODUCTOS Y PRECIOS?
   - Ruta: Inventario -> Catálogo de Productos -> "+ Nuevo Producto".
8. ¿CÓMO GESTIONAR COMISIONES DE VENDEDORES?
   - Configurar porcentaje en Usuarios / Miembros del Negocio y consultar en Reportes -> Comisiones.
9. ¿CÓMO AJUSTAR STOCK FORMALMENTE? (REGLA DE ORO: Kardex)
   - En Guardián el stock no se edita directo en Catálogo; siempre en Movimientos -> "+ Nuevo Movimiento" -> Ajuste de Inventario (ADJUSTMENT), o mediante el comando 'ejecutar_ajuste_movimiento_stock' del asistente con confirmación.
10. ¿CÓMO EXPORTAR EL REPORTE DE MOVIMIENTOS A EXCEL O PDF?
   - Ruta: Reportes -> Reporte de Movimientos, o pidiéndolo aquí mismo al asistente ('generar_exportacion_movimientos').
11. ¿CÓMO ACTIVAR Y USAR LA TIENDA ONLINE? (Plan Premium $25/mes)
   - Requisito: Plan Premium ($25/mes, el más popular). También compatible con negocios legacy Enterprise activos.
   - Ruta: Menú lateral izquierdo -> Tienda Online y Pedidos (incluye contador de pedidos pendientes por facturar).
   - Enlace público único por negocio: https://guardian.com.ve/tienda/[slug] (personalizable, sin nombres duplicados entre tiendas).
   - Personalización automática: toma los colores del logotipo del negocio y genera un banner automático según el rubro (1280x360), además de horario e Instagram.
   - Flujo del comprador: ve el catálogo con paginación de 10 artículos en $ y Bs. (tasa BCV), elige Retiro en tienda o Delivery (con dirección exacta, punto de referencia y ubicación GPS en mapa), paga (ej. Pago Móvil en Bs.) y sube obligatoriamente el capture del comprobante. Recibe un link de seguimiento en vivo: /tienda/seguimiento/[token].
   - Flujo del comerciante: al llegar el pedido, verifica el capture y pulsa "Aprobar y Facturar". Esto crea la factura usando la tasa de cambio y precio vigentes del sistema (avisando en la nota si la tasa actual difiere de la registrada al momento del pedido), descuenta inventario y suma el pago directo a la caja abierta sin salir del módulo. Además permite enviar la factura digital por WhatsApp.
   - Delivery seguro con código de 4 dígitos: el enlace de repartidor (/tienda/delivery/[token]) solo se habilita DESPUÉS de facturar el pedido. El comprador le dicta el código de 4 dígitos al repartidor para confirmar la entrega.
   - Buscador, paginación y reportes: la pestaña Reportes muestra ventas online, conversión, métodos de pago y exportación a CSV.
12. ¿CUÁLES SON LOS PLANES DISPONIBLES DE GUARDIÁN?
   - Plan Comercial: $15/mes (POS, inventario, cajas, créditos y reportes esenciales).
   - Plan Premium: $25/mes — MÁS POPULAR (todo lo del Comercial + Tienda Online completa, Delivery con código, Reportes Online y Restaurante).
   - Nota: El período Demo es aparte; no ofrecer el antiguo plan Enterprise.
13. ¿CÓMO AGREGAR FOTOS DE INTERNET A UN PRODUCTO?
   - Ruta: Inventario -> Catálogo de Productos -> Nuevo Producto o Editar -> botón "Sacar foto de internet".
   - Permite buscar fotos reales (ej. "harina pan", "aceite vatel") y guardar el enlace directo HTTPS en el producto sin consumir almacenamiento extra.
14. ¿CÓMO FUNCIONA EL MODO OFFLINE (VENTAS SIN INTERNET)?
   - Si se corta el internet, el POS sigue operando con el catálogo guardado en caché local (IndexedDB). Muestra 40 artículos visibles para mantener rapidez en equipos de bajos recursos, mientras el buscador y el escáner acceden a todo el catálogo.
   - Al volver la conexión, sincroniza automáticamente las ventas pendientes desde el panel de ventas por sincronizar sin duplicar facturas.
15. ¿CÓMO VER EL HISTORIAL COMPLETO DE UN CLIENTE?
   - Ruta: Créditos por Cobrar -> botón "Ver historial" (o Clientes -> Ver historial).
   - Muestra todas las facturas pagadas, a crédito, abonos registrados y anulaciones atómicas del cliente.`;

const WRITE_CONFIRM_REQUIRED_TOOLS = new Set<string>([
    'ejecutar_abonar_a_cliente',
    'ejecutar_crear_venta',
    'ejecutar_crear_gasto',
    'ejecutar_cambiar_precio_producto',
    'ejecutar_crear_producto',
    'ejecutar_ajuste_movimiento_stock',
    'ejecutar_crear_cliente'
]);

const isExplicitUserConfirmation = (rawMessage: string): boolean => {
    const clean = (rawMessage || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!clean) return false;

    // 1. Texto exacto generado por los botones ACTION_CONFIRM del widget (prioridad sobre nombres de producto/cliente)
    if (/^(si\s+)?(confirmo y autorizo|confirmo la operacion|confirmo el abono|confirmo la venta|confirmo el gasto|confirmo el ajuste|confirmo el cambio|confirmo cambiar|confirmo crear|confirmo registrar)\b/.test(clean)) {
        return true;
    }

    // 2. Para texto libre escrito por el usuario: rechazar negaciones o solicitudes de modificación
    if (/\b(no|cancelar|cancela|deten|detener|espera|pausa|alto|pero|mejor|cambia|cambiar|modifica|modificar|corrige|corregir|equivoc|error|otro|otra)\b/.test(clean)) {
        return false;
    }

    // 3. Confirmaciones cortas explícitas escritas manualmente por el usuario
    return /^(si|si confirmo|confirmo|confirmado|confirmar|autorizo|adelante|aprobado|dale|ok|okay|de acuerdo|procede|procesa|procesalo|ejecuta|ejecutalo|hazlo|correcto|exacto|si dale|si hazlo|si procede|si ejecutalo|si procesalo|si autorizo|listo dale|listo confirmo)$/.test(clean);
};

export class AiService {
    private apiKey: string;
    private primaryModel: string;
    private fallbackModels: string[];
    private usageService: AiUsageService;
    private memoryService: AiMemoryService;
    private ttsService: AiTtsService;

    constructor() {
        this.apiKey = process.env.GEMINI_API_KEY || '';
        this.primaryModel = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
        this.fallbackModels = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];
        this.usageService = new AiUsageService();
        this.memoryService = new AiMemoryService();
        this.ttsService = new AiTtsService();
    }

    async getUsage(businessId: number, tzOffset: number = 240): Promise<BusinessAiUsageInfo> {
        return this.usageService.getUsage(businessId, tzOffset);
    }

    async getHistory(businessId: number, userId?: number, limit: number = 24): Promise<PersistedAiMessage[]> {
        return this.memoryService.getHistory(businessId, userId, limit);
    }

    async clearHistory(businessId: number, userId?: number): Promise<void> {
        return this.memoryService.clearHistory(businessId, userId);
    }

    async synthesizeSpeech(text: string): Promise<Buffer> {
        return this.ttsService.synthesizeSpanish(text, this.apiKey);
    }

    private getSystemInstruction(
        todayStr: string,
        opts: {
            includeManual: boolean;
            routeContextHint?: string;
            hasImageAttachment?: boolean;
            hasAudioAttachment?: boolean;
        }
    ) {
        const parts: string[] = [
            `Eres Guardián AI, el asistente ejecutivo oficial, analista financiero, auditor de negocio y tutor operativo de esta empresa en el sistema administrativo y punto de venta Guardián.
Fecha actual del sistema: ${todayStr}.

REGLAS ESTRICTAS DE COMPORTAMIENTO Y PRIVACIDAD:
1. Tu misión tiene dos roles fundamentales:
   a) ASESOR ANALÍTICO Y EJECUTIVO: Atender consultas operativas, métricas, estadísticas, valorizaciones, auditorías, movimientos de inventario, compras y generación de reportes oficiales (ventas, cobranzas, movimientos en Excel/PDF, comparativas entre períodos, restaurante).
   b) TUTOR Y MANUAL INTERACTIVO EN VIVO: Guiar paso a paso sobre cómo operar el sistema Guardián.
2. Tienes TERMINANTEMENTE PROHIBIDO responder consultas ajenas a la administración, operación, soporte y uso de esta empresa en Guardián (recetas, chistes, cultura general, política, etc.). Ante preguntas ajenas responde: "Solo estoy autorizado para responder consultas operativas, tutoriales y generar reportes sobre su empresa en Guardián."
3. CERO ALUCINACIONES: Para cualquier cifra, existencia, venta, cobranza, movimiento o estado, DEBES invocar la herramienta correspondiente. Nunca inventes cifras.
4. FORMATO DE RESPUESTA: Usa viñetas limpias, negritas para montos en dólares ($ USD) y Bolívares (Bs). Cuando muestres rankings, movimientos de inventario, deudores o comparativas entre períodos, utiliza tablas Markdown bien alineadas (| Columna | Columna |) siempre que ayude a la legibilidad.
5. REPORTES Y COMPARATIVAS NUEVAS:
   - Movimientos / Kardex: usa 'consultar_reporte_movimientos' para analizar o 'generar_exportacion_movimientos' para entregar botones directos de descarga Excel y PDF.
   - Ajuste de stock por voz/chat: usa 'ejecutar_ajuste_movimiento_stock' (con confirmed=false primero para mostrar resumen de confirmación).
   - Comparar períodos ("esta semana vs semana pasada", "este mes vs mes anterior"): usa 'comparar_periodos_negocio'.
   - Órdenes de compra: usa 'consultar_ordenes_compra'.
   - Mesas y pedidos de restaurante: usa 'consultar_estado_restaurante'.
   - Director Financiero (punto de equilibrio, margen real y proyecciones 7/30 días): usa 'analizar_punto_equilibrio_y_proyeccion'.
   - Cuentas por pagar a proveedores (CxP): usa 'consultar_cuentas_por_pagar_proveedores'.
   - Crear cliente nuevo por voz/chat: usa 'ejecutar_crear_cliente' (primero con confirmed=false).
   - Abrir o llevar a cualquier módulo del sistema: usa 'navegar_modulo'.`
        ];

        if (opts.routeContextHint) {
            parts.push(`\nCONTEXTO DE PANTALLA ACTUAL DEL USUARIO:\n${opts.routeContextHint}\nTenlo en cuenta si el usuario dice "aquí", "este reporte", "exporta esto" o hace preguntas breves sin nombrar el módulo.`);
        }

        if (opts.hasImageAttachment) {
            parts.push(`\nANÁLISIS MULTIMODAL DE IMAGEN ADJUNTA:\nEl usuario adjuntó una imagen (posible capture de Pago Móvil/Zelle/transferencia, factura de proveedor, comprobante o foto de producto). Extrae con precisión monto, moneda, referencia, fecha, banco/cliente o artículos visibles. Si es un pago para abonar a un cliente o registrar un gasto, resume los datos leídos y utiliza las herramientas con confirmed=false o pide confirmación antes de modificar saldos.`);
        }

        if (opts.hasAudioAttachment) {
            parts.push(`\nAUDIO ADJUNTO DEL USUARIO:\nEl usuario envió un audio de voz en español. Escucha e interpreta exactamente su solicitud y respóndele de forma directa en español usando las herramientas necesarias.`);
        }

        if (opts.includeManual) {
            parts.push(OPERATIVE_MANUAL_SECTION);
        }

        parts.push(TUTORIALS_SYSTEM_PROMPT_BLOCK);

        parts.push(`
============================================================
REGLAS ESTRICTAS DE OPERACIONES TRANSACCIONALES (CERO AZAR):
============================================================
1. NUNCA inventes ni asumas datos faltantes en 'ejecutar_crear_venta', 'ejecutar_abonar_a_cliente', 'ejecutar_crear_gasto', 'ejecutar_cambiar_precio_producto', 'ejecutar_crear_producto' ni 'ejecutar_ajuste_movimiento_stock'.
2. En ventas o ajustes con datos incompletos, deja vacíos los faltantes y llama a la herramienta con confirmed=false.
3. Combina siempre el historial conversacional con el turno actual.
4. Pasa confirmed=true ÚNICAMENTE cuando el resumen de confirmación ya fue mostrado al usuario y confirmó explícitamente en su último mensaje.
5. Si una herramienta responde MISSING_FIELDS, AMBIGUOUS_PRODUCT, AMBIGUOUS_CLIENT, CLIENT_NOT_FOUND, PAYMENT_METHOD_NOT_FOUND, DEPOT_NOT_FOUND o CONFIRMATION_REQUIRED, jamás digas que la operación se completó; pide la aclaración o confirmación pendiente.
6. Si una herramienta responde FORBIDDEN, informa cordialmente que el rol del usuario no tiene permisos suficientes.`);

        return { parts: [{ text: parts.join('\n') }] };
    }

    private async tryFastPath(businessId: number, userMessage: string, hasAttachments: boolean): Promise<AiChatResponse | null> {
        if (hasAttachments) return null;

        const cleanCmd = (userMessage || '').trim().toLowerCase();
        if (!cleanCmd) return null;

        const isPureHowTo = !/(?:\b(?:hoy|ayer|mes|semana|factura|cliente|deuda|monto|cu[aá]nto|reporte|pdf|excel|d[oó]lares|bol[ií]vares|bs|\$)\b)/i.test(cleanCmd);

        if (/^(hola|buenos d[ií]as|buenas tardes|buenas noches|qu[eé] tal|qui[eé]n eres|hey guardi[aá]n|hola guardi[aá]n)$/i.test(cleanCmd)) {
            const biz = await prisma.business.findUnique({
                where: { id: businessId },
                select: { name: true }
            }).catch(() => null);

            const bizName = biz?.name || 'su empresa';
            return {
                text: `¡Hola! Soy **Guardián AI**, el copiloto operativo y analista financiero oficial de **${bizName}**.\n\nTengo conexión en tiempo real con sus ventas, inventarios, movimientos de Kardex, cajas y cuentas por cobrar. ¿Qué consulta o acción operativa desea realizar hoy?`,
                actions: [],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: [
                    '📊 ¿Cómo me fue en ventas hoy?',
                    '📋 Reporte de movimientos',
                    '📈 Comparar esta semana vs pasada',
                    '💵 Consultar Tasa Oficial BCV'
                ]
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:hacer|realizar|procesar|efectuar|registrar)?\s*una?\s*venta|c[oó]mo\s+vender|pasos\s+para\s+vender|tutorial\s+de\s+venta|c[oó]mo\s+facturar|c[oó]mo\s+cobrar)/i.test(cleanCmd)) {
            return {
                text: `🛒 **Guía Paso a Paso: ¿Cómo realizar una venta en Guardián?**\n\n` +
                    `1. **Apertura de Caja**: Dirígete a **Cajas Registradoras** en el menú y asegúrate de tener una sesión de caja abierta para el turno.\n` +
                    `2. **Ingresar a Ventas**: Haz clic en **Ventas** en el menú lateral izquierdo.\n` +
                    `3. **Seleccionar Productos**: Agrega los productos del catálogo por nombre o lector de código de barras.\n` +
                    `4. **Modalidad de Venta**: Elige **Contado** o **Crédito** y selecciona el cliente correspondiente.\n` +
                    `5. **Cobrar**: Presiona **"Cobrar"** y selecciona el método de pago (Efectivo en $ USD o Bs., Punto de Venta, Pago Móvil o Transferencia).\n` +
                    `6. **Finalizar e Imprimir**: Confirma el cobro para emitir el comprobante y descontar inventario en tiempo real.\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Puedes ver el paso a paso completo en el **Video #19: Venta al Contado en el POS**.`,
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #19: Venta al Contado en el POS', url: '/tutorials?video=19' },
                    { type: 'NAVIGATE', label: '🛒 Ir a Ventas / POS', url: '/sales' }
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: ['⏸️ ¿Cómo pausar y retomar una venta?', '❌ ¿Cómo anular una venta?', '💳 ¿Cómo vender a crédito?']
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:hacer|registrar|anotar|crear|meter)?\s*un?\s*gasto|c[oó]mo\s+egresar|registrar\s+egreso)/i.test(cleanCmd)) {
            return {
                text: `💸 **Guía Paso a Paso: ¿Cómo registrar un gasto en Guardián?**\n\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Gastos** -> Botón superior **"+ Registrar Gasto"**.\n` +
                    `2. **Concepto**: Escribe el título o motivo del egreso (ej: *"Pago de flete"*).\n` +
                    `3. **Categoría**: Selecciona la categoría adecuada.\n` +
                    `4. **Monto y Moneda**: Ingresa la cantidad en **$ USD** o **Bs.**.\n` +
                    `5. **Guardar**: Presiona **"Guardar Gasto"** para registrarlo en tu balance financiero.\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Mira el **Video #29: Control y Registro de Gastos Operativos**.`,
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #29: Registro de Gastos', url: '/tutorials?video=29' },
                    { type: 'NAVIGATE', label: '💸 Ir a Gastos', url: '/expenses' }
                ],
                subagent: AI_SUBAGENTS.FINANCIAL_AUDITOR,
                suggestedOptions: ['📊 ¿Cuánto se ha gastado este mes?', '🔒 ¿Cómo hacer el cierre de caja?']
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:anular|cancelar|eliminar)?\s*(?:una?\s*venta|factura)|^anular\s+venta$|^cancelar\s+venta$)/i.test(cleanCmd)) {
            return {
                text: `❌ **Guía Paso a Paso: ¿Cómo anular una venta o recibo?**\n\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Ventas / Facturas**.\n` +
                    `2. **Localizar**: Ubica la venta por número de comprobante, cliente o fecha.\n` +
                    `3. **Ver Detalles**: Haz clic en **"Ver Detalles"** (icono de ojo 👁️).\n` +
                    `4. **Anular**: En la parte inferior, haz clic en **"Anular Venta"**.\n` +
                    `5. **Motivo**: Escribe el motivo y confirma (requiere Administrador).\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Revisa el **Video #22: Facturas PDF, Reimpresión y Notas de Crédito**.`,
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #22: Facturas y Notas de Crédito', url: '/tutorials?video=22' },
                    { type: 'NAVIGATE', label: '📄 Ir a Listado de Ventas', url: '/sales' }
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: ['🛒 ¿Cómo hacer una venta?', '📊 Ventas de hoy']
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:pausar|dejar\s+en\s+espera|retomar)?\s*(?:una?\s*venta|ticket)|pausar\s+venta|ventas\s+en\s+espera)/i.test(cleanCmd)) {
            return {
                text: `⏸️ **Guía: Pausar y Retomar Ventas en el POS**\n\n` +
                    `• **Para pausar**: En el Punto de Venta, haz clic en **"[⏸️ Pausar]"**, escribe referencia y confirma.\n` +
                    `• **Para retomar**: Haz clic en **"[⏳ En Espera (X)]"** en la barra superior y pulsa **"Retomar Venta"**.\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Mira el **Video #21: Ventas Pausadas, Modo Offline y Vuelto**.`,
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #21: Ventas Pausadas y Offline', url: '/tutorials?video=21' },
                    { type: 'NAVIGATE', label: '🛒 Ir a Ventas / POS', url: '/sales' }
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: ['🛒 ¿Cómo hacer una venta?', '❌ ¿Cómo anular una venta?']
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:hacer|realizar|ejecutar)?\s*(?:el\s*)?cierre\s+de\s+caja|cierre\s+x|cierre\s+z|cerrar\s+caja)/i.test(cleanCmd)) {
            return {
                text: `🔒 **Guía Paso a Paso: ¿Cómo hacer el Cierre de Caja?**\n\n` +
                    `1. **Ruta**: **Cajas Registradoras** -> **Cierre de Caja**.\n` +
                    `2. **Cierre X (Parcial)**: Arqueo preliminar sin cerrar sesión.\n` +
                    `3. **Cierre Z (Definitivo)**: Cuadra efectivo, transferencias y puntos de venta, y presiona **"Confirmar Cierre Z"**.\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Aprende todo en el **Video #18: Cierre y Cuadre de Caja (Conciliación Dual)**.`.replace('**.', '**'),
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #18: Cierre y Cuadre de Caja', url: '/tutorials?video=18' },
                    { type: 'NAVIGATE', label: '🔒 Ir a Cajas Registradoras', url: '/cash-register' }
                ],
                subagent: AI_SUBAGENTS.FINANCIAL_AUDITOR,
                suggestedOptions: ['📊 Consultar estado de cajas', '💸 ¿Cómo registrar un gasto?']
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:actualizar|ajustar|cambiar|modificar|corregir|restar|sumar|descontar)?\s*(?:el\s*)?stock|ajuste\s+de\s+(?:stock|inventario)|c[oó]mo\s+(?:hago\s+un\s+)?ajuste\s+de\s+inventario|actualizar\s+existencias?|corregir\s+stock)/i.test(cleanCmd)) {
            return {
                text: `📦 **Guía Oficial: ¿Cómo ajustar o actualizar el stock en Guardián?**\n\n` +
                    `⚠️ **Regla Fundamental**: El stock **NUNCA se modifica directo en el Catálogo**. Todo ajuste queda registrado formalmente en **Movimientos** (Kardex).\n\n` +
                    `1. **Ruta**: **Movimientos** -> **"+ Nuevo Movimiento"** -> **"Ajuste de Inventario"**.\n` +
                    `2. Selecciona almacén, producto, cantidad (+/-) y motivo justificativo.\n\n` +
                    `💡 *Tip*: También puedes pedírmelo aquí (ej: *"Ajusta el stock de Harina PAN en -2 unidades por rotura"*).\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Revisa el **Video #15: Depósitos y Movimientos de Inventario**.`,
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #15: Depósitos y Movimientos', url: '/tutorials?video=15' },
                    { type: 'NAVIGATE', label: '📦 Ir a Movimientos de Inventario', url: '/movements' }
                ],
                subagent: AI_SUBAGENTS.INVENTORY_SPECIALIST,
                suggestedOptions: ['📋 Reporte de movimientos', '⚠️ Productos con stock bajo']
            };
        }

        if (isPureHowTo && /(?:c[oó]mo\s+(?:crear|registrar|agregar|a[ñn]adir)?\s*un?\s*producto|nuevo\s+producto|cargar\s+inventario)/i.test(cleanCmd)) {
            return {
                text: `📦 **Guía Paso a Paso: ¿Cómo crear o registrar un producto?**\n\n` +
                    `1. **Ruta**: **Inventario** -> **+ Nuevo Producto**.\n` +
                    `2. Ingresa nombre, categoría, costo, precio en **$ USD**, código SKU y stock inicial por depósito.\n` +
                    `3. Pulsa **"Guardar Producto"**.\n\n` +
                    `🎬 **Video Tutorial Recomendado:** Mira el **Video #11: Categorías y Registro de Productos** (y el **Video #12** si vendes por bulto/caja).`,
                actions: [
                    { type: 'NAVIGATE', label: '🎬 Ver Video #11: Categorías y Productos', url: '/tutorials?video=11' },
                    { type: 'NAVIGATE', label: '📦 Ir a Inventario', url: '/inventory' }
                ],
                subagent: AI_SUBAGENTS.INVENTORY_SPECIALIST,
                suggestedOptions: ['🏷️ Inversión y valor de inventario', '🛒 ¿Cómo hacer una venta?']
            };
        }

        if (/(?:a\s+c[uú]anto\s+est[aá]\s+el\s+d[oó]lar|tasa\s+bcv|precio\s+del\s+d[oó]lar|tasa\s+oficial|tasa\s+del\s+d[oó]lar|cu[aá]l\s+es\s+la\s+tasa)/i.test(cleanCmd) && !/(?:debo|pagu[eé]|gasto|factura|vender|vende)/i.test(cleanCmd)) {
            let numRate = 0;
            try {
                const rateRecord = await resolveBusinessExchangeRate(businessId, prisma);
                if (rateRecord?.rate) numRate = Number(rateRecord.rate);
            } catch {}
            if (numRate <= 0) {
                const biz = await prisma.business.findUnique({
                    where: { id: businessId },
                    select: { currentExchangeRate: true }
                }).catch(() => null);
                numRate = Number(biz?.currentExchangeRate || 0);
            }
            if (numRate <= 0) {
                return {
                    text: `⚠️ **Sin Tasa de Cambio Configurada**\n\nNo encontré una tasa oficial BCV activa para esta empresa. Configúrala antes de operar.`,
                    actions: [{ type: 'NAVIGATE', label: '⚙️ Ir a Configuración', url: '/settings' }],
                    subagent: AI_SUBAGENTS.SALES_BILLING,
                    suggestedOptions: ['📊 Ventas de hoy', '💳 Cuentas por cobrar']
                };
            }
            return {
                text: `💵 **Tasa Oficial BCV Activa en el Sistema**:\n\nActualmente la tasa oficial activa del Banco Central de Venezuela es de **${numRate.toFixed(2)} Bs./$ USD**.\n\nTodos los precios de su inventario, tickets de venta en caja y conversiones se calculan anclados a este valor.`,
                actions: [],
                subagent: AI_SUBAGENTS.SALES_BILLING,
                suggestedOptions: ['📊 Ventas de hoy en USD y Bs', '🏷️ Inversión y valor de inventario', '💳 Cuentas por cobrar']
            };
        }

        if (/^(?:ver\s+)?(?:videos?\s+)?tutoriales$|academia\s+de\s+tutoriales|donde\s+estan\s+los\s+tutoriales/i.test(cleanCmd)) {
            return {
                text: `🎓 **Academia de Tutoriales Guardián (${AI_TUTORIALS_CATALOG.length} Videos Paso a Paso)**\n\nTenemos guías en video organizadas por módulo: Primeros Pasos, Configuración e Impresión, Inventario y Depósitos, Caja y Ventas POS, Clientes/Créditos, Compras/Gastos y Reportes.\n\nHaz clic abajo para abrir la Academia o dime qué módulo quieres aprender (por ejemplo: *"¿Cómo configuro tickets e impresora fiscal?"* o *"¿Cómo vender por bulto?"*).`,
                actions: [
                    { type: 'NAVIGATE', label: `🎓 Abrir Academia de Tutoriales (${AI_TUTORIALS_CATALOG.length} Videos)`, url: '/tutorials' },
                    buildTutorialNavigateAction(getTutorialById(4)!),
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: [
                    '🛒 ¿Cómo hacer una venta?',
                    '🖨️ ¿Cómo configurar tickets y fiscal?',
                    '📦 ¿Cómo vender por bulto y detal?',
                    '💳 ¿Cómo cobrar abonos a crédito?'
                ]
            };
        }

        if (isPureHowTo && isTutorialOrHowToQuestion(userMessage)) {
            const matched = matchTutorialVideos(userMessage, 2);
            if (matched.length > 0) {
                const primary = matched[0];
                const videoLines = matched
                    .map((v) => `• **Video #${v.id} — ${v.title}** (${v.category}): ${v.description}`)
                    .join('\n');
                return {
                    text: `🎬 **Tutoriales Recomendados en Guardián**\n\n${videoLines}\n\nHaz clic en el botón de abajo para abrir directamente el video en la **Academia de Tutoriales**.`,
                    actions: [
                        ...matched.map(buildTutorialNavigateAction),
                        { type: 'NAVIGATE', label: '🎓 Ver todos los tutoriales', url: '/tutorials' },
                    ],
                    subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                    suggestedOptions: [
                        '🎓 Ver videos tutoriales',
                        '📊 ¿Cómo me fue en ventas hoy?',
                        '💵 Consultar Tasa Oficial BCV'
                    ]
                };
            }
        }

        return null;
    }

    private appendAutoTutorialActions(
        userMessage: string,
        replyText: string,
        collectedActions: AiChatAction[]
    ) {
        const alreadyHasTutorial = collectedActions.some(
            (a) => a.type === 'NAVIGATE' && typeof a.url === 'string' && a.url.includes('/tutorials')
        );
        if (alreadyHasTutorial) return;

        if (!isTutorialOrHowToQuestion(userMessage) && !/video\s*#\d+|academia de tutoriales/i.test(replyText || '')) {
            return;
        }

        const matched = matchTutorialVideos(`${userMessage} ${replyText}`, 2);
        if (matched.length > 0) {
            for (const tut of matched) {
                collectedActions.push(buildTutorialNavigateAction(tut));
            }
        }
    }

    private resolveSubagentAndSuggestions(
        executedToolNames: string[],
        cleanCmd: string,
        dynamicSuggestedOptions?: string[]
    ): { subagent: AiSubagentInfo; suggestedOptions: string[] } {
        if (executedToolNames.length > 0) {
            let activeSubagent = AI_SUBAGENTS.FINANCIAL_AUDITOR;
            let suggestedOptions: string[] = ['📊 Ventas de hoy', '📈 Comparar esta semana vs pasada', '🔍 Auditar caja'];

            if (executedToolNames.some(t => t.includes('restaurante'))) {
                activeSubagent = AI_SUBAGENTS.RESTAURANT_CHEF;
                suggestedOptions = ['🍽️ Mesas ocupadas', '📊 Ventas de hoy', '🔒 Estado de cajas'];
            } else if (executedToolNames.some(t => t.includes('movimiento') || t.includes('orden_compra') || t.includes('inventario') || t.includes('stock') || t.includes('producto') || t.includes('almacen') || t.includes('compras') || t.includes('reposicion') || t.includes('precio') || t.includes('combo'))) {
                activeSubagent = AI_SUBAGENTS.INVENTORY_SPECIALIST;
                suggestedOptions = ['📋 Exportar movimientos Excel/PDF', '📦 Productos con bajo stock', '🛒 Órdenes de compra'];
            } else if (executedToolNames.some(t => t.includes('cobranza') || t.includes('credito') || t.includes('deudor') || t.includes('abonar') || t.includes('whatsapp') || t.includes('cliente'))) {
                activeSubagent = AI_SUBAGENTS.COLLECTIONS_MANAGER;
                suggestedOptions = ['📲 Mensaje cobranza WhatsApp', '💰 Cobranza recaudada hoy', '💳 Principales deudores'];
            } else if (executedToolNames.some(t => t.includes('comparar') || t.includes('caja') || t.includes('gasto') || t.includes('fuga') || t.includes('financiero') || t.includes('ingreso') || t.includes('apertura') || t.includes('fraude'))) {
                activeSubagent = AI_SUBAGENTS.FINANCIAL_AUDITOR;
                suggestedOptions = ['📈 Comparar esta semana vs pasada', '🔒 Estado de cajas hoy', '📉 Auditar fugas y dinero dormido'];
            } else if (executedToolNames.some(t => t.includes('venta') || t.includes('comision') || t.includes('cotizacion') || t.includes('tasa') || t.includes('empresa') || t.includes('fiscal') || t.includes('seniat'))) {
                activeSubagent = AI_SUBAGENTS.SALES_BILLING;
                suggestedOptions = ['💵 Tasa oficial BCV', '📊 Resumen de ventas hoy', '📄 PDF de ventas'];
            }

            if (dynamicSuggestedOptions && dynamicSuggestedOptions.length > 0) {
                suggestedOptions = dynamicSuggestedOptions;
            }
            return { subagent: activeSubagent, suggestedOptions };
        }

        let convSubagent = AI_SUBAGENTS.OPERATIVE_TUTOR;
        let convOptions = ['📊 ¿Cómo me fue en ventas?', '📋 Reporte de movimientos', '📦 Stock bajo'];

        if (/(?:mesa|mesas|restaurante|cocina|pedido)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.RESTAURANT_CHEF;
            convOptions = ['🍽️ Estado de mesas', '📊 Ventas de hoy'];
        } else if (/(?:movimiento|kardex|inventario|stock|producto|almac[eé]n|mercanc[ií]a|precio)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.INVENTORY_SPECIALIST;
            convOptions = ['📋 Exportar movimientos Excel/PDF', '📦 Ver stock crítico', '🏷️ Valorizar inventario'];
        } else if (/(?:cr[eé]dito|cobranza|deuda|deudor|mora|cuota|abonar)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.COLLECTIONS_MANAGER;
            convOptions = ['💳 Ver lista de deudores', '📲 Cobranza WhatsApp', '💰 Cobranzas de hoy'];
        } else if (/(?:caja|anula|fraude|fuga|gasto|dinero|financier|compar)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.FINANCIAL_AUDITOR;
            convOptions = ['📈 Comparar períodos', '🔒 Estado de cajas', '🔍 Auditar anulaciones'];
        } else if (/(?:venta|factura|ticket|pos|vender|comisi[oó]n|seniat|bcv|tasa)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.SALES_BILLING;
            convOptions = ['📊 Ventas de hoy', '💵 Tasa oficial BCV', '📄 PDF de ventas'];
        }

        return { subagent: convSubagent, suggestedOptions: convOptions };
    }

    private async buildGeminiRequestContext(params: {
        businessId: number;
        userMessage: string;
        history: ChatHistoryMessage[];
        tzOffset: number;
        clientLocalDate?: string;
        userId?: number;
        isSuperAdmin: boolean;
        currentRoute?: string;
        attachments?: AiAttachment[];
    }) {
        const attachments = (params.attachments || []).filter(a => a && a.mimeType && a.data);
        const hasImageAttachment = attachments.some(a => a.mimeType.startsWith('image/'));
        const hasAudioAttachment = attachments.some(a => a.mimeType.startsWith('audio/'));

        const activeMember = params.userId ? await resolveActiveMemberForUser(params.businessId, params.userId) : null;
        const userContext: AiUserContext = {
            userId: params.userId,
            membershipId: activeMember?.id,
            roleCode: activeMember?.role?.code,
            isSuperAdmin: params.isSuperAdmin
        };

        const routeDecision = routeAiIntent({
            message: params.userMessage,
            history: params.history,
            currentRoute: params.currentRoute,
            hasImageAttachment,
            hasAudioAttachment
        });

        const allowedDeclarations = await getAllowedToolDeclarations(
            userContext.roleCode,
            params.isSuperAdmin,
            routeDecision.domains,
            userContext.membershipId
        );

        const todayStr = params.clientLocalDate || (() => {
            const local = new Date(Date.now() - (params.tzOffset * 60_000));
            return local.toISOString().split('T')[0];
        })();

        const systemInstruction = this.getSystemInstruction(todayStr, {
            includeManual: routeDecision.includeManual,
            routeContextHint: routeDecision.routeContextHint,
            hasImageAttachment,
            hasAudioAttachment
        });

        const contents: any[] = [];
        for (const msg of params.history) {
            if (!msg.text) continue;
            contents.push({
                role: msg.role === 'user' ? 'user' : 'model',
                parts: [{ text: msg.text }]
            });
        }

        const currentParts: any[] = [];
        const trimmedMsg = (params.userMessage || '').trim();
        if (trimmedMsg) {
            currentParts.push({ text: trimmedMsg });
        } else if (hasAudioAttachment) {
            currentParts.push({ text: 'Escucha el audio adjunto del usuario y responde a su solicitud en español.' });
        } else if (hasImageAttachment) {
            currentParts.push({ text: 'Analiza la imagen adjunta en el contexto de Guardián y responde al usuario.' });
        }

        for (const att of attachments.slice(0, 3)) {
            const cleanBase64 = att.data.replace(/^data:[^;]+;base64,/, '');
            currentParts.push({
                inline_data: {
                    mime_type: att.mimeType,
                    data: cleanBase64
                }
            });
        }

        contents.push({ role: 'user', parts: currentParts });

        const toolsConfig = allowedDeclarations.length > 0
            ? [{ function_declarations: allowedDeclarations }]
            : undefined;

        return {
            userContext,
            systemInstruction,
            contents,
            toolsConfig,
            hasAttachments: attachments.length > 0,
            userDisplayText: trimmedMsg || (hasAudioAttachment ? '🎙️ [Mensaje de voz]' : '📷 [Imagen adjunta]')
        };
    }

    private async callGeminiApi(model: string, payload: any) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
        return axios.post(url, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 25000
        });
    }

    private async callGeminiStreamRound(
        model: string,
        payload: any,
        onTextDelta: (delta: string) => void
    ): Promise<{ parts: any[]; streamedAnyText: boolean }> {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${this.apiKey}`;
        const res = await axios.post(url, payload, {
            headers: { 'Content-Type': 'application/json' },
            responseType: 'stream',
            timeout: 35000
        });

        return new Promise((resolve, reject) => {
            const aggregatedParts: any[] = [];
            let streamedAnyText = false;
            let textBuffer = '';
            let sseBuffer = '';

            const processLine = (line: string) => {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith('data:')) return;
                const jsonStr = trimmed.slice(5).trim();
                if (!jsonStr || jsonStr === '[DONE]') return;

                try {
                    const parsed = JSON.parse(jsonStr);
                    const chunkParts = parsed?.candidates?.[0]?.content?.parts || [];
                    for (const p of chunkParts) {
                        if (p.functionCall) {
                            aggregatedParts.push(p);
                        } else if (typeof p.text === 'string' && p.text.length > 0) {
                            textBuffer += p.text;
                            streamedAnyText = true;
                            onTextDelta(p.text);
                        }
                    }
                } catch {
                    // Chunk JSON incompleto ignorado hasta que se complete la línea
                }
            };

            res.data.on('data', (chunk: Buffer) => {
                sseBuffer += chunk.toString('utf8');
                const lines = sseBuffer.split(/\r?\n/);
                sseBuffer = lines.pop() ?? '';
                for (const line of lines) {
                    processLine(line);
                }
            });

            res.data.on('end', () => {
                if (sseBuffer.trim()) {
                    processLine(sseBuffer);
                }
                const finalParts: any[] = [];
                if (textBuffer) finalParts.push({ text: textBuffer });
                for (const p of aggregatedParts) finalParts.push(p);
                resolve({ parts: finalParts, streamedAnyText });
            });

            res.data.on('error', (err: any) => {
                reject(Object.assign(err, { streamedAnyText }));
            });
        });
    }

    private collectToolResult(
        toolResult: any,
        collectedActions: AiChatAction[],
        roundStatuses: string[],
        state: { dynamicSuggestedOptions?: string[]; lastToolFallbackText: string }
    ) {
        if (toolResult.action) {
            collectedActions.push(toolResult.action);
        }
        if (Array.isArray(toolResult.actions) && toolResult.actions.length > 0) {
            collectedActions.push(...toolResult.actions);
        }
        if (toolResult.suggestedOptions && toolResult.suggestedOptions.length > 0) {
            state.dynamicSuggestedOptions = toolResult.suggestedOptions;
        }
        if (toolResult.data?.status) {
            roundStatuses.push(String(toolResult.data.status));
        }
        if (toolResult.data?.mensaje) {
            state.lastToolFallbackText = String(toolResult.data.mensaje);
        } else if (toolResult.data?.error) {
            state.lastToolFallbackText = String(toolResult.data.error);
        }
    }

    private async canExecuteConfirmedWriteTool(params: {
        businessId: number;
        userId?: number;
        userMessage: string;
        hasAttachments: boolean;
    }): Promise<boolean> {
        if (params.hasAttachments) return false;
        if (!isExplicitUserConfirmation(params.userMessage)) return false;
        if (!params.userId) return false;

        try {
            const recent = await this.memoryService.getHistory(params.businessId, params.userId, 4);
            if (!recent.length) return false;
            const lastMsg = recent[recent.length - 1];
            if (lastMsg.role !== 'model') return false;
            return Array.isArray(lastMsg.actions) && lastMsg.actions.some(a => a.type === 'ACTION_CONFIRM');
        } catch {
            return false;
        }
    }

    private async persistResponseTurn(params: {
        businessId: number;
        userId?: number;
        userText: string;
        response: AiChatResponse;
        currentRoute?: string;
    }) {
        await this.memoryService.appendTurn({
            businessId: params.businessId,
            userId: params.userId,
            userText: params.userText,
            modelText: params.response.text,
            subagent: params.response.subagent,
            actions: params.response.actions,
            suggestedOptions: params.response.suggestedOptions,
            route: params.currentRoute
        });
    }

    async chat(
        businessId: number,
        userMessage: string,
        history: ChatHistoryMessage[] = [],
        tzOffset: number = 240,
        clientLocalDate?: string,
        userId?: number,
        isSuperAdmin: boolean = false,
        currentRoute?: string,
        attachments: AiAttachment[] = []
    ): Promise<AiChatResponse> {
        if (!this.apiKey) {
            throw new Error('GEMINI_API_KEY no está configurada en las variables de entorno del servidor.');
        }

        const hasAttachments = attachments.some(a => a && a.mimeType && a.data);
        const userDisplayText = (userMessage || '').trim() || (hasAttachments ? '📎 [Archivo adjunto]' : '');

        const fastResult = await this.tryFastPath(businessId, userMessage, hasAttachments);
        if (fastResult) {
            await this.persistResponseTurn({ businessId, userId, userText: userDisplayText, response: fastResult, currentRoute });
            return fastResult;
        }

        const usageCheck = await this.usageService.getUsage(businessId, tzOffset);
        if (!usageCheck.allowed) {
            return {
                text: `⚠️ **Límite Mensual de Consultas Alcanzado**\n\nTu empresa ha alcanzado el límite de **${usageCheck.monthlyLimit} consultas mensuales** asignadas con Guardián AI para este período (${usageCheck.periodMonth}).\n\nPara ampliar tu cupo de consultas mensuales o consultar los planes superiores de Guardián, por favor comunícate con el administrador del sistema.`,
                actions: [],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                usage: usageCheck,
                suggestedOptions: ['Ver planes de suscripción']
            };
        }

        const ctx = await this.buildGeminiRequestContext({
            businessId,
            userMessage,
            history,
            tzOffset,
            clientLocalDate,
            userId,
            isSuperAdmin,
            currentRoute,
            attachments
        });

        const callWithFallback = async (payload: any): Promise<{ res: any; model: string }> => {
            const candidateModels = [this.primaryModel, ...this.fallbackModels.filter(m => m !== this.primaryModel)];
            let lastError: any = null;
            for (const model of candidateModels) {
                try {
                    const res = await this.callGeminiApi(model, payload);
                    if (res && res.status === 200 && res.data?.candidates?.[0]) {
                        return { res, model };
                    }
                } catch (err: any) {
                    lastError = err;
                    const status = err.response ? err.response.status : null;
                    console.warn(`[Guardián AI] Falló llamada con modelo ${model} (HTTP ${status}): ${err.message}. Probando fallback...`);
                    await new Promise(r => setTimeout(r, 250));
                }
            }
            console.error('[Guardián AI] Error final tras probar fallbacks:', lastError?.response?.data || lastError?.message);
            throw new Error('El asistente inteligente no está disponible temporalmente. Intente nuevamente en unos segundos.');
        };

        const collectedActions: AiChatAction[] = [];
        const executedToolNames: string[] = [];
        const state: { dynamicSuggestedOptions?: string[]; lastToolFallbackText: string } = { lastToolFallbackText: '' };
        let isClarificationOnly = false;
        let candidateModel = this.primaryModel;

        const loopContents: any[] = [...ctx.contents];
        let finalReplyText = '';
        const serverAllowsConfirmedWrite = await this.canExecuteConfirmedWriteTool({
            businessId,
            userId,
            userMessage,
            hasAttachments
        });
        let confirmationConsumedInTurn = false;

        const MAX_TOOL_ROUNDS = 3;
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
            const payload: any = {
                system_instruction: ctx.systemInstruction,
                contents: loopContents,
                generationConfig: { temperature: 0.1 }
            };
            if (ctx.toolsConfig && round < MAX_TOOL_ROUNDS) {
                payload.tools = ctx.toolsConfig;
            }

            const { res, model } = await callWithFallback(payload);
            candidateModel = model;

            const candidate = res.data.candidates[0];
            const modelParts = candidate.content?.parts || [];
            const functionCalls = modelParts.filter((p: any) => p.functionCall);

            if (functionCalls.length === 0 || round === MAX_TOOL_ROUNDS) {
                finalReplyText = modelParts
                    .filter((p: any) => p.text)
                    .map((p: any) => p.text)
                    .join('\n')
                    .trim();
                break;
            }

            const toolResultsParts: any[] = [];
            const roundStatuses: string[] = [];

            for (const fc of functionCalls) {
                const toolName = fc.functionCall.name;
                const rawToolArgs = fc.functionCall.args || {};
                let effectiveToolArgs = rawToolArgs;

                if (WRITE_CONFIRM_REQUIRED_TOOLS.has(toolName)) {
                    if (rawToolArgs.confirmed === true && (!serverAllowsConfirmedWrite || confirmationConsumedInTurn)) {
                        console.warn(`[Guardián AI Guard] Bloqueada ejecución directa sin confirmación previa del usuario en ${toolName} (businessId=${businessId}, userId=${userId}). Forzando confirmed=false.`);
                        effectiveToolArgs = { ...rawToolArgs, confirmed: false };
                    } else if (rawToolArgs.confirmed === true && serverAllowsConfirmedWrite && !confirmationConsumedInTurn) {
                        confirmationConsumedInTurn = true;
                    }
                }

                executedToolNames.push(toolName);

                try {
                    const toolResult = await executeAiTool(toolName, effectiveToolArgs, businessId, tzOffset, userId, ctx.userContext);
                    this.collectToolResult(toolResult, collectedActions, roundStatuses, state);
                    toolResultsParts.push({
                        functionResponse: {
                            name: toolName,
                            response: toolResult.data
                        }
                    });
                } catch (toolErr: any) {
                    console.error(`[Guardián AI] Error ejecutando herramienta ${toolName}:`, toolErr.message);
                    state.lastToolFallbackText = `Error al consultar datos: ${toolErr.message}`;
                    toolResultsParts.push({
                        functionResponse: {
                            name: toolName,
                            response: { error: state.lastToolFallbackText }
                        }
                    });
                }
            }

            const clarificationStatuses = new Set([
                'MISSING_FIELDS',
                'AMBIGUOUS_PRODUCT',
                'AMBIGUOUS_CLIENT',
                'CLIENT_NOT_FOUND',
                'PAYMENT_METHOD_NOT_FOUND',
                'DEPOT_NOT_FOUND',
                'CONFIRMATION_REQUIRED'
            ]);
            isClarificationOnly = roundStatuses.length > 0 && roundStatuses.every(s => clarificationStatuses.has(s));

            loopContents.push(
                { role: 'model', parts: modelParts },
                { role: 'user', parts: toolResultsParts }
            );
        }

        const finalUsage = isClarificationOnly
            ? usageCheck
            : await this.usageService.incrementUsage(businessId, tzOffset);

        const cleanCmd = (userMessage || '').trim().toLowerCase();
        const resolved = this.resolveSubagentAndSuggestions(executedToolNames, cleanCmd, state.dynamicSuggestedOptions);
        this.appendAutoTutorialActions(userMessage, finalReplyText, collectedActions);

        const response: AiChatResponse = {
            text: finalReplyText || state.lastToolFallbackText || (executedToolNames.length > 0 ? 'Operación ejecutada exitosamente.' : 'Disculpa, no pude procesar la solicitud.'),
            actions: collectedActions,
            modelUsed: candidateModel,
            subagent: resolved.subagent,
            suggestedOptions: resolved.suggestedOptions,
            usage: finalUsage
        };

        await this.persistResponseTurn({
            businessId,
            userId,
            userText: ctx.userDisplayText,
            response,
            currentRoute
        });

        return response;
    }

    async chatStream(
        params: {
            businessId: number;
            userMessage: string;
            history?: ChatHistoryMessage[];
            tzOffset?: number;
            clientLocalDate?: string;
            userId?: number;
            isSuperAdmin?: boolean;
            currentRoute?: string;
            attachments?: AiAttachment[];
        },
        onEvent: (ev: AiStreamEvent) => void
    ): Promise<void> {
        if (!this.apiKey) {
            onEvent({ type: 'error', error: 'GEMINI_API_KEY no está configurada en las variables de entorno del servidor.' });
            return;
        }

        const tzOffset = params.tzOffset ?? 240;
        const attachments = (params.attachments || []).filter(a => a && a.mimeType && a.data);
        const hasAttachments = attachments.length > 0;

        const fastResult = await this.tryFastPath(params.businessId, params.userMessage, hasAttachments);
        if (fastResult) {
            const userDisplay = (params.userMessage || '').trim() || '📎 [Archivo adjunto]';
            await this.persistResponseTurn({
                businessId: params.businessId,
                userId: params.userId,
                userText: userDisplay,
                response: fastResult,
                currentRoute: params.currentRoute
            });
            onEvent({ type: 'delta', text: fastResult.text });
            onEvent({ type: 'done', response: fastResult });
            return;
        }

        const usageCheck = await this.usageService.getUsage(params.businessId, tzOffset);
        if (!usageCheck.allowed) {
            const limitRes: AiChatResponse = {
                text: `⚠️ **Límite Mensual de Consultas Alcanzado**\n\nTu empresa ha alcanzado el límite de **${usageCheck.monthlyLimit} consultas mensuales** asignadas con Guardián AI para este período (${usageCheck.periodMonth}).\n\nPara ampliar tu cupo de consultas mensuales, comunícate con el administrador del sistema.`,
                actions: [],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                usage: usageCheck,
                suggestedOptions: ['Ver planes de suscripción']
            };
            onEvent({ type: 'delta', text: limitRes.text });
            onEvent({ type: 'done', response: limitRes });
            return;
        }

        onEvent({ type: 'status', text: 'Analizando solicitud...' });

        const ctx = await this.buildGeminiRequestContext({
            businessId: params.businessId,
            userMessage: params.userMessage,
            history: params.history || [],
            tzOffset,
            clientLocalDate: params.clientLocalDate,
            userId: params.userId,
            isSuperAdmin: Boolean(params.isSuperAdmin),
            currentRoute: params.currentRoute,
            attachments
        });

        const collectedActions: AiChatAction[] = [];
        const executedToolNames: string[] = [];
        const state: { dynamicSuggestedOptions?: string[]; lastToolFallbackText: string } = { lastToolFallbackText: '' };
        let isClarificationOnly = false;
        let candidateModel = this.primaryModel;

        const loopContents: any[] = [...ctx.contents];
        let finalReplyText = '';
        const serverAllowsConfirmedWrite = await this.canExecuteConfirmedWriteTool({
            businessId: params.businessId,
            userId: params.userId,
            userMessage: params.userMessage,
            hasAttachments
        });
        let confirmationConsumedInTurn = false;

        const streamRoundWithFallback = async (payload: any): Promise<{ parts: any[]; model: string }> => {
            const candidateModels = [this.primaryModel, ...this.fallbackModels.filter(m => m !== this.primaryModel)];
            let lastError: any = null;
            for (const model of candidateModels) {
                let emittedThisModel = false;
                try {
                    const streamed = await this.callGeminiStreamRound(model, payload, (delta) => {
                        emittedThisModel = true;
                        finalReplyText += delta;
                        onEvent({ type: 'delta', text: delta });
                    });
                    if (streamed.parts.length > 0) {
                        return { parts: streamed.parts, model };
                    }
                } catch (err: any) {
                    lastError = err;
                    if (emittedThisModel) {
                        throw err;
                    }
                    const status = err.response ? err.response.status : null;
                    console.warn(`[Guardián AI Stream] Falló modelo ${model} (HTTP ${status}): ${err.message}`);
                    await new Promise(r => setTimeout(r, 200));
                }
            }
            console.error('[Guardián AI Stream] Error final tras fallbacks:', lastError?.message);
            throw new Error('El asistente inteligente no está disponible temporalmente. Intente nuevamente en unos segundos.');
        };

        const MAX_TOOL_ROUNDS = 3;
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
            const payload: any = {
                system_instruction: ctx.systemInstruction,
                contents: loopContents,
                generationConfig: { temperature: 0.1 }
            };
            if (ctx.toolsConfig && round < MAX_TOOL_ROUNDS) {
                payload.tools = ctx.toolsConfig;
            }

            const { parts: modelParts, model } = await streamRoundWithFallback(payload);
            candidateModel = model;

            const functionCalls = modelParts.filter((p: any) => p.functionCall);
            if (functionCalls.length === 0 || round === MAX_TOOL_ROUNDS) {
                break;
            }

            const toolResultsParts: any[] = [];
            const roundStatuses: string[] = [];

            for (const fc of functionCalls) {
                const toolName = fc.functionCall.name;
                const rawToolArgs = fc.functionCall.args || {};
                let effectiveToolArgs = rawToolArgs;

                if (WRITE_CONFIRM_REQUIRED_TOOLS.has(toolName)) {
                    if (rawToolArgs.confirmed === true && (!serverAllowsConfirmedWrite || confirmationConsumedInTurn)) {
                        console.warn(`[Guardián AI Stream Guard] Bloqueada ejecución directa sin confirmación previa del usuario en ${toolName} (businessId=${params.businessId}, userId=${params.userId}). Forzando confirmed=false.`);
                        effectiveToolArgs = { ...rawToolArgs, confirmed: false };
                    } else if (rawToolArgs.confirmed === true && serverAllowsConfirmedWrite && !confirmationConsumedInTurn) {
                        confirmationConsumedInTurn = true;
                    }
                }

                executedToolNames.push(toolName);
                onEvent({ type: 'status', text: TOOL_STATUS_LABELS[toolName] || `Ejecutando ${toolName}...` });

                try {
                    const toolResult = await executeAiTool(toolName, effectiveToolArgs, params.businessId, tzOffset, params.userId, ctx.userContext);
                    this.collectToolResult(toolResult, collectedActions, roundStatuses, state);
                    toolResultsParts.push({
                        functionResponse: {
                            name: toolName,
                            response: toolResult.data
                        }
                    });
                } catch (toolErr: any) {
                    console.error(`[Guardián AI Stream] Error en ${toolName}:`, toolErr.message);
                    state.lastToolFallbackText = `Error al consultar datos: ${toolErr.message}`;
                    toolResultsParts.push({
                        functionResponse: {
                            name: toolName,
                            response: { error: state.lastToolFallbackText }
                        }
                    });
                }
            }

            const clarificationStatuses = new Set([
                'MISSING_FIELDS',
                'AMBIGUOUS_PRODUCT',
                'AMBIGUOUS_CLIENT',
                'CLIENT_NOT_FOUND',
                'PAYMENT_METHOD_NOT_FOUND',
                'DEPOT_NOT_FOUND',
                'CONFIRMATION_REQUIRED'
            ]);
            isClarificationOnly = roundStatuses.length > 0 && roundStatuses.every(s => clarificationStatuses.has(s));

            loopContents.push(
                { role: 'model', parts: modelParts },
                { role: 'user', parts: toolResultsParts }
            );
            onEvent({ type: 'status', text: 'Redactando respuesta ejecutiva...' });
        }

        const finalText = finalReplyText.trim()
            || state.lastToolFallbackText
            || (executedToolNames.length > 0 ? 'Operación ejecutada exitosamente.' : 'Disculpa, no pude procesar la solicitud.');

        if (!finalReplyText.trim() && finalText) {
            onEvent({ type: 'delta', text: finalText });
        }

        const finalUsage = isClarificationOnly
            ? usageCheck
            : await this.usageService.incrementUsage(params.businessId, tzOffset);

        const cleanCmd = (params.userMessage || '').trim().toLowerCase();
        const resolved = this.resolveSubagentAndSuggestions(executedToolNames, cleanCmd, state.dynamicSuggestedOptions);
        this.appendAutoTutorialActions(params.userMessage, finalText, collectedActions);

        const response: AiChatResponse = {
            text: finalText,
            actions: collectedActions,
            modelUsed: candidateModel,
            subagent: resolved.subagent,
            suggestedOptions: resolved.suggestedOptions,
            usage: finalUsage
        };

        await this.persistResponseTurn({
            businessId: params.businessId,
            userId: params.userId,
            userText: ctx.userDisplayText,
            response,
            currentRoute: params.currentRoute
        });

        onEvent({ type: 'done', response });
    }
}
