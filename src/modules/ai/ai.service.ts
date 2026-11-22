import axios from 'axios';
import { executeAiTool, getAllowedToolDeclarations, resolveActiveMemberForUser } from './ai.tools';
import { ChatHistoryMessage, AiChatResponse, AiChatAction, AiSubagentInfo, AiUserContext } from './ai.interface';
import { AiUsageService, BusinessAiUsageInfo } from './ai.usage.service';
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
        role: 'Existencias, valorización en USD/Bs, alertas de stock mínimo y rotación de productos'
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
        role: 'Arqueos ciegos, margen de ganancia, gastos operativos, fugas y balance contable'
    },
    OPERATIVE_TUTOR: {
        id: 'tutor-sistema',
        name: 'Tutor Operativo del Sistema',
        badge: '🖥️ Tutor Operativo del Sistema',
        role: 'Guía interactiva paso a paso para operar y administrar el software Guardián'
    }
};

export class AiService {
    private apiKey: string;
    private primaryModel: string;
    private fallbackModels: string[];
    private usageService: AiUsageService;

    constructor() {
        this.apiKey = process.env.GEMINI_API_KEY || '';
        // Modelo primario configurable y lista de respaldos reales de Gemini API
        this.primaryModel = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
        this.fallbackModels = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];
        this.usageService = new AiUsageService();
    }

    async getUsage(businessId: number, tzOffset: number = 240): Promise<BusinessAiUsageInfo> {
        return this.usageService.getUsage(businessId, tzOffset);
    }

    private getSystemInstruction(todayStr: string) {
        return {
            parts: [
                {
                    text: `Eres Guardián AI, el asistente ejecutivo oficial, analista financiero, auditor de negocio y tutor operativo de esta empresa en el sistema administrativo y punto de venta Guardián.
Fecha actual del sistema: ${todayStr}.

REGLAS ESTRICTAS DE COMPORTAMIENTO Y PRIVACIDAD:
1. Tu misión tiene dos roles fundamentales:
   a) ASESOR ANALÍTICO Y EJECUTIVO: Atender consultas operativas, métricas, estadísticas, valorizaciones, auditorías y generación de reportes oficiales de la empresa actual (ventas, cobranzas, abonos a créditos, ingresos consolidados, inventario, cuentas por cobrar, deudores, gastos y cajas).
   b) TUTOR Y MANUAL INTERACTIVO EN VIVO: Enseñar y guiar paso a paso a cajeros, administradores y dueños sobre CÓMO realizar cualquier operación o resolver cualquier duda sobre el funcionamiento del sistema Guardián (cómo registrar un gasto, cómo anular una venta, cómo pausar un ticket, cómo aplicar mora, cómo hacer un cierre de caja, etc.).
2. Tienes TERMINANTEMENTE PROHIBIDO responder cualquier consulta que NO esté relacionada con la administración, operación, soporte y uso de esta empresa en Guardián (como recetas, chistes, historias, cultura general, deportes, política, tareas escolares u opiniones personales). Ante preguntas ajenas, responde amablemente: "Solo estoy autorizado para responder consultas operativas, tutoriales y generar reportes sobre su empresa en Guardián."
3. CERO ALUCINACIONES: Para cualquier consulta de ventas, cobranzas, montos o inventario real, DEBES llamar a la herramienta correspondiente para consultar los datos reales del sistema. Nunca adivines ni inventes cifras.
4. GENERACIÓN DE REPORTES PDF: Si el usuario te pide un reporte en PDF o te dice "déjamelo en PDF", "quiero el PDF", o "descargar reporte", invoca 'generar_pdf_ventas' o 'generar_pdf_cobranza' para suministrarle el documento oficial.
5. FORMATO DE RESPUESTA: Presenta la información de manera ordenada, ejecutiva y elegante, utilizando viñetas limpias, negritas para montos en dólares ($ USD) y Bolívares (Bs) si aplica, y pasos numerados (1, 2, 3...) cuando des tutoriales de uso del sistema.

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
     2. Selecciona la Categoría (ej: Servicios, Suministros, Nómina, Alquiler).
     3. Indica el Monto (en USD o Bs) y el método de pago utilizado (Efectivo, Transferencia, Punto de Venta).
     4. Opcional: Coloca el número de referencia y el nombre del beneficiario.
     5. Presiona "Guardar Gasto".
   - Para descargar el reporte: En la misma pantalla de Gastos, en la barra de períodos, usa los botones "🖨️ Imprimir PDF" o "📥 Descargar PDF".

2. ¿CÓMO ANULAR UNA VENTA O FACTURA?
   - Ruta: Menú lateral izquierdo -> Ventas / Facturas.
   - Pasos:
     1. Ubica la venta en el listado por número de recibo o cliente.
     2. Haz clic en el botón "Ver Detalles" (icono de ojo).
     3. En la parte inferior de la ventana, haz clic en el botón rojo "Anular Venta".
     4. Escribe el motivo de la anulación (ej: "Error en producto", "Devolución del cliente") y confirma.
   - Requisitos e Impacto: Requiere permisos de Administrador. El sistema automáticamente reingresa los productos al stock del almacén de origen y resta el dinero de la caja registradora correspondiente.

3. ¿CÓMO PAUSAR Y RETOMAR VENTAS EN EL PUNTO DE VENTA (POS)?
   - Ruta: Menú lateral -> Punto de Venta (POS).
   - Para pausar: Con artículos agregados al ticket, haz clic en el botón "[⏸️ Pausar]" situado en la barra superior del ticket. Ingresa una nota o nombre de referencia del cliente y confirma. El ticket se limpiará para que atiendas al siguiente cliente.
   - Para retomar: Haz clic en "[⏳ En Espera (X)]" en la barra superior. Verás el listado de ventas pausadas con su hora y monto. Pulsa "Retomar Venta" en la que desees y los productos se cargarán de nuevo al ticket al instante. También puedes cancelar ventas en espera desde ese panel.

4. ¿CÓMO APLICAR EL 10% DE MORA A UN CRÉDITO VENCIDO?
   - Paso 1 (Configuración): Configuración de la Empresa -> Políticas de Crédito -> Activar interruptor "Recargo por Mora en Cuotas Vencidas" (10%).
   - Paso 2 (Aplicación en cobranza): Menú Créditos -> Cobranzas (o Ventas a Crédito) -> Haz clic en "Ver Detalles" de la venta del cliente.
   - Paso 3: En la pestaña "Plan de Cuotas", ubica la cuota cuya fecha ya venció. Verás el botón rojo destacado "Aplicar Mora +10%". Al pulsar y confirmar, el sistema suma automáticamente el 10% de recargo por demora a esa cuota y a la deuda total.

5. ¿CÓMO VENDER A CRÉDITO Y RECARGO DEL 10% / 20%?
   - Si la tienda tiene activada la política de recargo por crédito en Configuración -> Políticas de Crédito, cada vez que el cajero pulse un producto en el POS se le preguntará: "¿Cómo se vende este artículo? (Contado, Crédito +10% o Crédito +20%)".
   - Al finalizar, pulsa "Cobrar", selecciona "A Crédito", asigna el cliente registrado y define el plazo de cuotas acordado.

6. ¿CÓMO REALIZAR UN CIERRE DE CAJA (CIERRE X Y CIERRE Z)?
   - Ruta: Menú lateral -> Cajas Registradoras -> Cierre de Caja.
   - Cierre X (Parcial): Es un arqueo preventivo que muestra el balance de las operaciones del turno sin bloquear la caja.
   - Cierre Z (Definitivo Diario): Cuadra el efectivo físico en gaveta contra los puntos de venta y transferencias, emite el reporte Z oficial y cierra la sesión de la caja para el día.

7. ¿CÓMO REGISTRAR O ACTUALIZAR PRODUCTOS Y PRECIOS?
   - Ruta: Menú lateral -> Inventario -> Catálogo de Productos -> "+ Nuevo Producto".
   - Permite colocar precio de costo, precio de venta en USD (calcula automáticamente en Bs según tasa oficial BCV), código de barras / SKU y asignar existencias por almacén.

8. ¿CÓMO GESTIONAR Y CONSULTAR COMISIONES POR VENTA DE VENDEDORES?
   - Configuración de Comisión del Vendedor: Menú lateral -> Usuarios / Miembros del Negocio -> Editar Empleado (icono lápiz) -> Campo "Porcentaje de Comisión (%)" (ej: 5% o 10%). Guarda los cambios.
   - Ruta del Reporte: Menú lateral -> Reportes -> Comisiones.
   - Requisito e Impacto: Exclusivo del Plan Premium. El sistema calcula en vivo el total de ventas brutas realizadas por cada vendedor, descuenta automáticamente devoluciones si hubo notas de crédito, y calcula la comisión neta ganada en USD. También soporta comisión gerencial para supervisores de tienda.

9. ¿CÓMO AJUSTAR O ACTUALIZAR EL STOCK DE UN PRODUCTO? (AJUSTES DE INVENTARIO)
   - REGLA DE ORO DE GUARDIÁN: El stock de un artículo NUNCA se edita directamente en el Catálogo de Productos. En Guardián, toda alteración de existencias requiere un comprobante de auditoría de Kardex para proteger el dinero del negocio.
   - Ruta exacta: Menú lateral izquierdo -> Movimientos (icono de carretilla / dolly).
   - Pasos obligatorios:
     1. Haz clic en el botón superior "+ Nuevo Movimiento".
     2. En "Tipo de Movimiento", selecciona obligatoriamente: "Ajuste de Inventario" (ADJUSTMENT).
     3. Selecciona el Almacén / Depósito físico donde se encuentra la mercancía.
     4. Selecciona el Producto que deseas corregir.
     5. Cantidad a ajustar:
        - Para RESTAR stock (roturas, mermas, pérdidas, productos dañados o faltante en conteo físico): Ingresa la cantidad con signo negativo (ej: -5) y selecciona el lote de origen.
        - Para SUMAR stock (sobrante físico o mercancía no registrada): Ingresa la cantidad en positivo (ej: 10), indica el costo unitario y fecha de vencimiento si aplica.
     6. Motivo (Obligatorio): Escribe la justificación del ajuste (ej: "Conteo físico", "Merma por rotura").
     7. Presiona "Registrar Movimiento". El sistema actualizará de inmediato el saldo en el Kardex y en el inventario disponible.

============================================================
GUÍA DE HERRAMIENTAS ANALÍTICAS Y DE EJECUCIÓN:
============================================================
- Consultas de Ventas del período / hoy: 'consultar_resumen_ventas'
- Unidades vendidas de un producto: 'consultar_ventas_por_producto'
- Inversión, valor comercial y ganancia potencial del inventario: 'consultar_valorizacion_inventario'
- Ranking de más vendidos: 'consultar_top_productos_mas_vendidos'
- Cuentas por cobrar y lista de deudores: 'consultar_cuentas_por_cobrar_y_deudores'
- Información y stock de un artículo: 'consultar_informacion_producto'
- Gastos registrados: 'consultar_gastos_operativos'
- Últimas ventas: 'consultar_ultimas_ventas'
- Cobranzas y abonos: 'consultar_resumen_cobranza'
- Ingresos consolidados (contado vs crédito): 'consultar_ingresos_consolidados'
- Stock bajo o crítico: 'consultar_productos_stock_bajo'
- Ranking de mejores clientes: 'consultar_top_clientes'
- Compras a proveedores: 'consultar_compras_proveedores'
- Estado de cajas registradoras: 'consultar_estado_cajas'
- Cotizaciones / presupuestos: 'consultar_cotizaciones_presupuestos'
- Datos de la empresa: 'consultar_datos_empresa'
- Comisiones ganadas y a pagar a vendedores: 'consultar_comisiones_vendedores'
- Estado financiero, utilidad bruta, costos (COGS) y ganancia neta real del negocio: 'consultar_reporte_financiero'
- Resumen y valorización de depósitos físicos / almacenes: 'consultar_reporte_almacenes_depositos'
- Auditoría forense de fugas y dinero dormido: 'auditar_fugas_y_dinero_dormido'
- Cobranza por WhatsApp con enlace directo: 'generar_mensaje_cobranza_whatsapp'
- Registro de gasto por comando: 'ejecutar_crear_gasto'
- Cambio de precio de producto por comando: 'ejecutar_cambiar_precio_producto'
- ABONAR / PAGAR A CLIENTE POR COMANDO: 'ejecutar_abonar_a_cliente' (Úsala SIEMPRE que el usuario pida abonar, descontar deuda o registrar el pago de un cliente, ej: "abónale a Pedro Pérez que me pagó 10 dólares", "Pedro abonó 20$", "abónale 4500 Bs a María por Pago Móvil", "Pedro pagó toda su deuda". Pasa amountUSD si el monto es en dólares, amountVES si el monto es en bolívares, o payFullDebt: true si pagó todo. Al responder, muestra claramente el monto abonado en USD y Bs, el método de pago aplicado, las facturas abonadas y el saldo pendiente actualizado).
- SUGERENCIA PREDICTIVA DE COMPRAS Y REPOSICIÓN A PROVEEDORES: 'sugerir_reposicion_compras_proveedores'
- RESUMEN EJECUTIVO DE APERTURA MATUTINO: 'consultar_resumen_apertura_matutino'
- CREACIÓN RÁPIDA DE PRODUCTO POR COMANDO DE VOZ: 'ejecutar_crear_producto'
- AUDITORÍA FORENSE DE FRAUDE Y ANULACIONES DE CAJA: 'auditar_fraude_y_anulaciones_caja'
- COMBOS Y PROMOCIONES INTELIGENTES CON DINERO DORMIDO: 'generar_promociones_combos_estancados'
- REGISTRO Y EJECUCIÓN DE VENTA REAL EN POS POR COMANDO: 'ejecutar_crear_venta'

============================================================
REGLAS ESTRICTAS DE OPERACIONES TRANSACCIONALES (CERO AZAR):
============================================================
1. NUNCA inventes ni asumas datos faltantes en 'ejecutar_crear_venta', 'ejecutar_abonar_a_cliente', 'ejecutar_crear_gasto', 'ejecutar_cambiar_precio_producto' o 'ejecutar_crear_producto'.
2. En ventas ('ejecutar_crear_venta'): si el usuario no dijo explícitamente a qué cliente le vende, si es contado o crédito, o con qué método de pago va a pagar, NO rellenes esos campos por defecto: déjalos vacíos y llama la herramienta con confirmed=false para consultar stock, precios y devolver las preguntas exactas junto a los métodos reales de la tienda.
3. Combina siempre el historial conversacional: si en un turno dijo "véndeme 2 harinas" y en el siguiente responde "Consumidor Final, Pago Móvil", reúne ambos datos y llama a la herramienta con confirmed=false para mostrar el resumen de confirmación.
4. Pasa confirmed=true ÚNICAMENTE cuando el resumen de confirmación ya fue mostrado al usuario y este confirmó explícitamente en su último mensaje (o presionó confirmar).
5. Si una herramienta responde MISSING_FIELDS, AMBIGUOUS_PRODUCT, AMBIGUOUS_CLIENT, CLIENT_NOT_FOUND, PAYMENT_METHOD_NOT_FOUND o CONFIRMATION_REQUIRED, jamás digas que la operación se completó; pide exactamente la aclaración o confirmación pendiente.
6. Si una herramienta responde FORBIDDEN, informa cordialmente que el rol del usuario no tiene permisos suficientes para esa consulta u operación.`
                }
            ]
        };
    }

    private async callGeminiApi(model: string, payload: any) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
        return axios.post(url, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 20000
        });
    }

    async chat(
        businessId: number, 
        userMessage: string, 
        history: ChatHistoryMessage[] = [],
        tzOffset: number = 240,
        clientLocalDate?: string,
        userId?: number,
        isSuperAdmin: boolean = false
    ): Promise<AiChatResponse> {
        if (!this.apiKey) {
            throw new Error('GEMINI_API_KEY no está configurada en las variables de entorno del servidor.');
        }

        const cleanCmd = (userMessage || '').trim().toLowerCase();
        const isPureHowTo = !/(?:\b(?:hoy|ayer|mes|semana|factura|cliente|deuda|monto|cu[aá]nto|reporte|pdf|d[oó]lares|bol[ií]vares|bs|\$)\b)/i.test(cleanCmd);

        // =========================================================================
        // MOTOR FAST-PATH FORENSE (< 5 MS)
        // =========================================================================

        // 1. Saludos y Bienvenida Inmediata
        if (/^(hola|buenos d[ií]as|buenas tardes|buenas noches|qu[eé] tal|qui[eé]n eres|hey guardi[aá]n|hola guardi[aá]n)$/i.test(cleanCmd)) {
            const biz = await prisma.business.findUnique({
                where: { id: businessId },
                select: { name: true }
            }).catch(() => null);

            const bizName = biz?.name || 'su empresa';
            return {
                text: `¡Hola! Soy **Guardián AI**, el copiloto operativo y analista financiero oficial de **${bizName}**.\n\nTengo conexión en tiempo real con sus puntos de venta, inventarios, cajas y cuentas por cobrar. ¿Qué consulta o acción operativa desea realizar hoy?`,
                actions: [],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: [
                    '📊 ¿Cómo me fue en ventas hoy?',
                    '💳 Cuentas por cobrar y deudores',
                    '📦 Stock bajo / agotado',
                    '💵 Consultar Tasa Oficial BCV'
                ]
            };
        }

        // 3. Tutor Operativo Ultrarrápido (< 5 ms): ¿Cómo hacer una venta / cómo vender?
        if (isPureHowTo && /(?:c[oó]mo\s+(?:hacer|realizar|procesar|efectuar|registrar)?\s*una?\s*venta|c[oó]mo\s+vender|pasos\s+para\s+vender|tutorial\s+de\s+venta|c[oó]mo\s+facturar|c[oó]mo\s+cobrar)/i.test(cleanCmd)) {
            return {
                text: `🛒 **Guía Paso a Paso: ¿Cómo realizar una venta en Guardián?**\n\n` +
                    `1. **Apertura de Caja**: Dirígete a **Cajas Registradoras** en el menú y asegúrate de tener una sesión de caja abierta para el turno.\n` +
                    `2. **Ingresar a Ventas**: Haz clic en **Ventas** en el menú lateral izquierdo.\n` +
                    `3. **Seleccionar Productos**: Agrega los productos del catálogo por nombre o lector de código de barras.\n` +
                    `4. **Modalidad de Venta**: Elige **Contado** o **Crédito** y selecciona el cliente correspondiente.\n` +
                    `5. **Cobrar**: Presiona **"Cobrar"** y selecciona el método de pago (Efectivo en $ USD o Bs., Punto de Venta, Pago Móvil o Transferencia).\n` +
                    `6. **Finalizar e Imprimir**: Confirma el cobro para emitir el comprobante y descontar inventario en tiempo real.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '🛒 Ir a Ventas / POS',
                        url: '/sales'
                    }
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: [
                    '⏸️ ¿Cómo pausar y retomar una venta?',
                    '❌ ¿Cómo anular una venta?',
                    '💳 ¿Cómo vender a crédito?',
                    '📦 ¿Cómo agregar un producto?'
                ]
            };
        }

        // 4. Tutor Operativo: ¿Cómo registrar un gasto?
        if (isPureHowTo && /(?:c[oó]mo\s+(?:hacer|registrar|anotar|crear|meter)?\s*un?\s*gasto|c[oó]mo\s+egresar|registrar\s+egreso)/i.test(cleanCmd)) {
            return {
                text: `💸 **Guía Paso a Paso: ¿Cómo registrar un gasto en Guardián?**\n\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Gastos** -> Botón superior **"+ Registrar Gasto"**.\n` +
                    `2. **Concepto**: Escribe el título o motivo del egreso (ej: *"Pago de flete"*, *"Compra de suministros"*).\n` +
                    `3. **Categoría**: Selecciona la categoría adecuada (Servicios, Nómina, Suministros, etc.).\n` +
                    `4. **Monto y Moneda**: Ingresa la cantidad en **$ USD** o **Bs.**.\n` +
                    `5. **Guardar**: Presiona **"Guardar Gasto"** para registrarlo en tu balance financiero.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '💸 Ir a Gastos',
                        url: '/expenses'
                    }
                ],
                subagent: AI_SUBAGENTS.FINANCIAL_AUDITOR,
                suggestedOptions: [
                    '📊 ¿Cuánto se ha gastado este mes?',
                    '🔒 ¿Cómo hacer el cierre de caja?'
                ]
            };
        }

        // 5. Tutor Operativo: ¿Cómo anular una venta?
        if (isPureHowTo && /(?:c[oó]mo\s+(?:anular|cancelar|eliminar)?\s*(?:una?\s*venta|factura)|^anular\s+venta$|^cancelar\s+venta$)/i.test(cleanCmd)) {
            return {
                text: `❌ **Guía Paso a Paso: ¿Cómo anular una venta o recibo?**\n\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Ventas / Facturas**.\n` +
                    `2. **Localizar**: Ubica la venta en el listado por el número de comprobante, cliente o fecha.\n` +
                    `3. **Ver Detalles**: Haz clic en el botón **"Ver Detalles"** (icono de ojo 👁️).\n` +
                    `4. **Anular**: En la parte inferior, haz clic en **"Anular Venta"**.\n` +
                    `5. **Motivo**: Escribe el motivo de la anulación y confirma.\n\n` +
                    `*Nota de seguridad*: Se requiere rol de Administrador. Los productos regresan automáticamente al stock y el monto cobrado se descuenta de la caja.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '📄 Ir a Listado de Ventas',
                        url: '/sales'
                    }
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: [
                    '🛒 ¿Cómo hacer una venta?',
                    '⏸️ ¿Cómo pausar una venta?',
                    '📊 Ventas de hoy'
                ]
            };
        }

        // 6. Tutor Operativo: ¿Cómo pausar y retomar una venta?
        if (isPureHowTo && /(?:c[oó]mo\s+(?:pausar|dejar\s+en\s+espera|retomar)?\s*(?:una?\s*venta|ticket)|pausar\s+venta|ventas\s+en\s+espera)/i.test(cleanCmd)) {
            return {
                text: `⏸️ **Guía: Pausar y Retomar Ventas en el POS**\n\n` +
                    `• **Para pausar una venta en curso**: En el Punto de Venta, con productos cargados en el ticket, haz clic en el botón **"[⏸️ Pausar]"** en la barra superior. Escribe un nombre o nota de referencia del cliente y confirma.\n\n` +
                    `• **Para retomar la venta**: Haz clic en el botón **"[⏳ En Espera (X)]"** en la barra superior, selecciona la venta pausada y pulsa **"Retomar Venta"**.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '🛒 Ir a Ventas / POS',
                        url: '/sales'
                    }
                ],
                subagent: AI_SUBAGENTS.OPERATIVE_TUTOR,
                suggestedOptions: [
                    '🛒 ¿Cómo hacer una venta?',
                    '❌ ¿Cómo anular una venta?'
                ]
            };
        }

        // 7. Tutor Operativo: Cierre de caja
        if (isPureHowTo && /(?:c[oó]mo\s+(?:hacer|realizar|ejecutar)?\s*(?:el\s*)?cierre\s+de\s+caja|cierre\s+x|cierre\s+z|cerrar\s+caja)/i.test(cleanCmd)) {
            return {
                text: `🔒 **Guía Paso a Paso: ¿Cómo hacer el Cierre de Caja?**\n\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Cajas Registradoras** -> **Cierre de Caja**.\n` +
                    `2. **Cierre X (Parcial)**: Muestra el saldo preliminar del turno sin cerrar la sesión de caja.\n` +
                    `3. **Cierre Z (Definitivo)**:\n` +
                    `   - Cuenta el efectivo físico en gaveta (en USD y Bs) e ingrésalo en los campos de arqueo.\n` +
                    `   - Verifica las sumas de transferencias, puntos de venta y pagos móviles.\n` +
                    `   - Presiona **"Confirmar Cierre Z"** para imprimir el comprobante de cuadre y sellar el turno.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '🔒 Ir a Cajas Registradoras',
                        url: '/cash-register'
                    }
                ],
                subagent: AI_SUBAGENTS.FINANCIAL_AUDITOR,
                suggestedOptions: [
                    '📊 Consultar estado de cajas',
                    '💸 ¿Cómo registrar un gasto?'
                ]
            };
        }

        // Tutor Operativo: ¿Cómo actualizar o ajustar stock de un producto?
        if (isPureHowTo && /(?:c[oó]mo\s+(?:actualizar|ajustar|cambiar|modificar|corregir|restar|sumar|descontar)?\s*(?:el\s*)?stock|ajuste\s+de\s+(?:stock|inventario)|c[oó]mo\s+(?:hago\s+un\s+)?ajuste\s+de\s+inventario|actualizar\s+existencias?|corregir\s+stock)/i.test(cleanCmd)) {
            return {
                text: `📦 **Guía Oficial: ¿Cómo ajustar o actualizar el stock de un producto en Guardián?**\n\n` +
                    `⚠️ **Regla Fundamental**: En Guardián el stock **NUNCA se modifica directamente en el Catálogo de Productos**. Toda corrección de existencias debe quedar registrada formalmente en el módulo de **Movimientos** mediante un **Ajuste de Inventario**.\n\n` +
                    `**Pasos para realizar el ajuste:**\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Movimientos**.\n` +
                    `2. **Nuevo Movimiento**: Haz clic en **"+ Nuevo Movimiento"**.\n` +
                    `3. **Tipo de Movimiento**: Elige **"Ajuste de Inventario"** (ADJUSTMENT).\n` +
                    `4. **Almacén y Producto**: Selecciona el almacén y busca el producto.\n` +
                    `5. **Cantidad a Ajustar**: Negativo para restar (merma/rotura) o positivo para sumar.\n` +
                    `6. **Motivo y Registrar**: Escribe la justificación y presiona **"Registrar Movimiento"**.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '📦 Ir a Movimientos de Inventario',
                        url: '/movements'
                    }
                ],
                subagent: AI_SUBAGENTS.INVENTORY_SPECIALIST,
                suggestedOptions: [
                    '📦 Consultar existencias de un producto',
                    '⚠️ Consultar productos con stock bajo',
                    '💰 ¿Cuál es el valor total de mi inventario?'
                ]
            };
        }

        // 8. Tutor Operativo: Crear producto
        if (isPureHowTo && /(?:c[oó]mo\s+(?:crear|registrar|agregar|a[ñn]adir)?\s*un?\s*producto|nuevo\s+producto|cargar\s+inventario)/i.test(cleanCmd)) {
            return {
                text: `📦 **Guía Paso a Paso: ¿Cómo crear o registrar un producto?**\n\n` +
                    `1. **Ruta**: Menú lateral izquierdo -> **Inventario** -> **+ Nuevo Producto**.\n` +
                    `2. **Datos Básicos**: Ingresa nombre, categoría y unidad de medida.\n` +
                    `3. **Precios**: Asigna costo y precio de venta en **$ USD**.\n` +
                    `4. **Código y Stock**: Escanea o escribe el código SKU y establece stock inicial por depósito.\n` +
                    `5. **Guardar**: Pulsa **"Guardar Producto"**.`,
                actions: [
                    {
                        type: 'NAVIGATE',
                        label: '📦 Ir a Inventario',
                        url: '/inventory'
                    }
                ],
                subagent: AI_SUBAGENTS.INVENTORY_SPECIALIST,
                suggestedOptions: [
                    '📦 Consultar existencias de un producto',
                    '🏷️ Inversión y valor de inventario',
                    '🛒 ¿Cómo hacer una venta?'
                ]
            };
        }

        // 2. Consulta Ultrarrápida de Tasa Oficial BCV (sin valor hardcoded falso)
        if (/(?:a\s+c[uú]anto\s+est[aá]\s+el\s+d[oó]lar|tasa\s+bcv|precio\s+del\s+d[oó]lar|tasa\s+oficial|tasa\s+del\s+d[oó]lar|cu[aá]l\s+es\s+la\s+tasa)/i.test(cleanCmd) && !/(?:debo|pagu[eé]|gasto|factura|vender|vende)/i.test(cleanCmd)) {
            let numRate = 0;
            try {
                const rateRecord = await resolveBusinessExchangeRate(businessId, prisma);
                if (rateRecord && rateRecord.rate) {
                    numRate = Number(rateRecord.rate);
                }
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
                    text: `⚠️ **Sin Tasa de Cambio Configurada**\n\nNo encontré una tasa oficial BCV activa para esta empresa. Por favor configúrala en Configuración de la Empresa o Tasas de Cambio antes de operar.`,
                    actions: [{ type: 'NAVIGATE', label: '⚙️ Ir a Configuración', url: '/settings' }],
                    subagent: AI_SUBAGENTS.SALES_BILLING,
                    suggestedOptions: ['📊 Ventas de hoy', '💳 Cuentas por cobrar']
                };
            }
            return {
                text: `💵 **Tasa Oficial BCV Activa en el Sistema**:\n\nActualmente la tasa oficial activa del Banco Central de Venezuela es de **${numRate.toFixed(2)} Bs./$ USD**.\n\nTodos los precios de su inventario, tickets de venta en caja y conversiones se calculan en tiempo real anclados a este valor.`,
                actions: [],
                subagent: AI_SUBAGENTS.SALES_BILLING,
                suggestedOptions: [
                    '📊 Ventas de hoy en USD y Bs',
                    '🏷️ Inversión y valor de inventario',
                    '💳 Cuentas por cobrar'
                ]
            };
        }

        // Control previo de cuota sin descontar aún (se descuenta solo si el turno completa respuesta útil)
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

        // Resolver contexto RBAC real del usuario para filtrar herramientas permitidas
        const activeMember = userId ? await resolveActiveMemberForUser(businessId, userId) : null;
        const userContext: AiUserContext = {
            userId,
            membershipId: activeMember?.id,
            roleCode: activeMember?.role?.code,
            isSuperAdmin
        };
        const allowedDeclarations = await getAllowedToolDeclarations(userContext.roleCode, isSuperAdmin);

        const todayStr = clientLocalDate || (() => {
            const local = new Date(Date.now() - (tzOffset * 60_000));
            return local.toISOString().split('T')[0];
        })();
        const systemInstruction = this.getSystemInstruction(todayStr);

        // Formatear historial existente
        const contents: any[] = [];
        for (const msg of history) {
            contents.push({
                role: msg.role === 'user' ? 'user' : 'model',
                parts: [{ text: msg.text }]
            });
        }

        // Agregar el mensaje actual del usuario
        contents.push({
            role: 'user',
            parts: [{ text: userMessage }]
        });

        const toolsConfig = allowedDeclarations.length > 0
            ? [{ function_declarations: allowedDeclarations }]
            : undefined;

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
                    await new Promise(res => setTimeout(res, 300));
                }
            }
            console.error('[Guardián AI] Error final tras probar fallbacks:', lastError?.response?.data || lastError?.message);
            throw new Error('El asistente inteligente no está disponible temporalmente. Intente nuevamente en unos segundos.');
        };

        const collectedActions: AiChatAction[] = [];
        const executedToolNames: string[] = [];
        let dynamicSuggestedOptions: string[] | undefined;
        let lastToolFallbackText = '';
        let isClarificationOnly = false;
        let candidateModel = this.primaryModel;

        const loopContents: any[] = [...contents];
        let finalReplyText = '';

        // Bucle multi-ronda (hasta 3 rondas de herramientas en cadena)
        const MAX_TOOL_ROUNDS = 3;
        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
            const payload: any = {
                system_instruction: systemInstruction,
                contents: loopContents,
                generationConfig: { temperature: 0.1 }
            };
            if (toolsConfig && round < MAX_TOOL_ROUNDS) {
                payload.tools = toolsConfig;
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
            let roundStatuses: string[] = [];

            for (const fc of functionCalls) {
                const toolName = fc.functionCall.name;
                const toolArgs = fc.functionCall.args || {};
                executedToolNames.push(toolName);

                try {
                    const toolResult = await executeAiTool(toolName, toolArgs, businessId, tzOffset, userId, userContext);

                    if (toolResult.action) {
                        collectedActions.push(toolResult.action);
                    }
                    if (toolResult.suggestedOptions && toolResult.suggestedOptions.length > 0) {
                        dynamicSuggestedOptions = toolResult.suggestedOptions;
                    }
                    if (toolResult.data?.status) {
                        roundStatuses.push(String(toolResult.data.status));
                    }
                    if (toolResult.data?.mensaje) {
                        lastToolFallbackText = String(toolResult.data.mensaje);
                    } else if (toolResult.data?.error) {
                        lastToolFallbackText = String(toolResult.data.error);
                    }

                    toolResultsParts.push({
                        functionResponse: {
                            name: toolName,
                            response: toolResult.data
                        }
                    });
                } catch (toolErr: any) {
                    console.error(`[Guardián AI] Error ejecutando herramienta ${toolName}:`, toolErr.message);
                    lastToolFallbackText = `Error al consultar datos: ${toolErr.message}`;
                    toolResultsParts.push({
                        functionResponse: {
                            name: toolName,
                            response: { error: lastToolFallbackText }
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

        // Cobrar 1 consulta únicamente si no fue un turno intermedio de aclaración/confirmación
        const finalUsage = isClarificationOnly
            ? usageCheck
            : await this.usageService.incrementUsage(businessId, tzOffset);

        if (executedToolNames.length > 0) {
            let activeSubagent = AI_SUBAGENTS.FINANCIAL_AUDITOR;
            let suggestedOptions: string[] = ['📊 Ventas de hoy', '📄 PDF de ventas', '🔍 Auditar caja'];

            if (executedToolNames.some((t: string) => t.includes('inventario') || t.includes('stock') || t.includes('producto') || t.includes('almacen') || t.includes('compras') || t.includes('reposicion') || t.includes('precio') || t.includes('combo'))) {
                activeSubagent = AI_SUBAGENTS.INVENTORY_SPECIALIST;
                suggestedOptions = ['📦 Productos con bajo stock', '🏷️ Inversión total de inventario', '🛒 Sugerir compras a proveedor'];
            } else if (executedToolNames.some((t: string) => t.includes('cobranza') || t.includes('credito') || t.includes('deudor') || t.includes('abonar') || t.includes('whatsapp') || t.includes('cliente'))) {
                activeSubagent = AI_SUBAGENTS.COLLECTIONS_MANAGER;
                suggestedOptions = ['📲 Mensaje cobranza WhatsApp', '💰 Cobranza recaudada hoy', '💳 Principales deudores'];
            } else if (executedToolNames.some((t: string) => t.includes('caja') || t.includes('gasto') || t.includes('fuga') || t.includes('financiero') || t.includes('ingreso') || t.includes('apertura') || t.includes('fraude'))) {
                activeSubagent = AI_SUBAGENTS.FINANCIAL_AUDITOR;
                suggestedOptions = ['🔒 Estado de cajas hoy', '💸 Registrar gasto operativo', '📉 Auditar fugas y dinero dormido'];
            } else if (executedToolNames.some((t: string) => t.includes('venta') || t.includes('comision') || t.includes('cotizacion') || t.includes('tasa') || t.includes('empresa') || t.includes('fiscal') || t.includes('seniat'))) {
                activeSubagent = AI_SUBAGENTS.SALES_BILLING;
                suggestedOptions = ['💵 Tasa oficial BCV', '📊 Resumen de ventas hoy', '📄 PDF de ventas'];
            }

            if (dynamicSuggestedOptions && dynamicSuggestedOptions.length > 0) {
                suggestedOptions = dynamicSuggestedOptions;
            }

            return {
                text: finalReplyText || lastToolFallbackText || 'Operación ejecutada exitosamente.',
                actions: collectedActions,
                modelUsed: candidateModel,
                subagent: activeSubagent,
                suggestedOptions,
                usage: finalUsage
            };
        }

        // Si no hubo tool call (por ejemplo, respuesta de tutorial o soporte), retornar directamente el texto generado
        let convSubagent = AI_SUBAGENTS.OPERATIVE_TUTOR;
        let convOptions = ['📊 ¿Cómo me fue en ventas?', '💳 Cuentas por cobrar', '📦 Stock bajo'];

        if (/(?:inventario|stock|producto|almac[eé]n|mercanc[ií]a|precio)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.INVENTORY_SPECIALIST;
            convOptions = ['📦 Ver stock crítico', '🏷️ Valorizar inventario', '➕ Crear producto por voz'];
        } else if (/(?:cr[eé]dito|cobranza|deuda|deudor|mora|cuota|abonar)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.COLLECTIONS_MANAGER;
            convOptions = ['💳 Ver lista de deudores', '📲 Cobranza WhatsApp', '💰 Cobranzas de hoy'];
        } else if (/(?:caja|anula|fraude|fuga|gasto|dinero|financier)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.FINANCIAL_AUDITOR;
            convOptions = ['🔒 Cierre de caja ciego', '🔍 Auditar anulaciones', '💸 Registrar gasto'];
        } else if (/(?:venta|factura|ticket|pos|vender|comisi[oó]n|seniat|bcv|tasa)/i.test(cleanCmd)) {
            convSubagent = AI_SUBAGENTS.SALES_BILLING;
            convOptions = ['📊 Ventas de hoy', '💵 Tasa oficial BCV', '📄 PDF de ventas'];
        }

        return {
            text: finalReplyText || 'Disculpa, no pude procesar la solicitud.',
            actions: collectedActions,
            modelUsed: candidateModel,
            subagent: convSubagent,
            suggestedOptions: convOptions,
            usage: finalUsage
        };
    }
}
