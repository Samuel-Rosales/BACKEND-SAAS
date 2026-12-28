import { AiChatAction } from './ai.interface';

export interface AiTutorialEntry {
    id: number;
    title: string;
    description: string;
    category: string;
    tags: string[];
}

export const AI_TUTORIALS_CATALOG: AiTutorialEntry[] = [
    {
        id: 1,
        title: 'Pago de Suscripción',
        description: 'Cómo reportar y activar tu suscripción mensual o anual en Guardián sin esperar aprobación manual.',
        category: 'Primeros Pasos',
        tags: ['suscripcion', 'pago', 'activar', 'plan', 'licencia', 'mensualidad'],
    },
    {
        id: 2,
        title: 'Mi Cuenta, Perfil y Temas Visuales',
        description: 'Edita tus datos personales, contraseña y cambia entre Modo Oscuro Industrial, Claro Luminoso, Cálido o Azul Ejecutivo.',
        category: 'Primeros Pasos',
        tags: ['perfil', 'tema', 'oscuro', 'claro', 'cuenta', 'clave', 'contrasena', 'password'],
    },
    {
        id: 3,
        title: 'Crear Negocio y Sucursales',
        description: 'Crea tu primera empresa o nuevas sucursales, configura RIF, dirección, logotipo y cambia de tienda.',
        category: 'Primeros Pasos',
        tags: ['negocio', 'empresa', 'sucursal', 'tienda', 'logo', 'rif'],
    },
    {
        id: 4,
        title: 'Panel Principal y Asistente Guardián AI',
        description: 'Interpreta las métricas del Dashboard general y conversa con Guardián AI por voz, texto o imágenes.',
        category: 'Primeros Pasos',
        tags: ['dashboard', 'inicio', 'ia', 'inteligencia artificial', 'asistente', 'metricas', 'panel'],
    },
    {
        id: 5,
        title: 'Configuración General y Tasa BCV',
        description: 'Ajusta la tasa de cambio del día (BCV o personalizada), redondeo y parámetros globales de tu negocio.',
        category: 'Configuración',
        tags: ['tasa', 'bcv', 'dolar', 'bolivares', 'configuracion', 'moneda', 'cambio'],
    },
    {
        id: 6,
        title: 'Métodos de Pago de la Tienda',
        description: 'Activa o desactiva Efectivo $, Bolívares, Pago Móvil, Punto de Venta, Zelle, Cashea y Biopago.',
        category: 'Configuración',
        tags: ['metodos de pago', 'pago movil', 'punto', 'zelle', 'efectivo', 'cashea', 'biopago'],
    },
    {
        id: 7,
        title: 'Políticas de Crédito (Sencillo vs Compuesto)',
        description: 'Configura cupo global, crédito sencillo o por cuotas, recargo por mora y recargo de precio a crédito (+10% / +20%).',
        category: 'Configuración',
        tags: ['credito', 'politicas', 'cuotas', 'mora', 'recargo', 'cupo'],
    },
    {
        id: 8,
        title: 'Empleados y Comisiones',
        description: 'Contrata empleados, asigna cargos (cajero, gerente, almacén), edita nombres, define porcentajes de comisión y desvincula.',
        category: 'Configuración',
        tags: ['empleados', 'personal', 'comision', 'gerente', 'cajero', 'usuario', 'contratar'],
    },
    {
        id: 9,
        title: 'Roles y Permisos',
        description: 'Conoce qué puede hacer cada rol del sistema y crea roles personalizados con permisos granulares por módulo.',
        category: 'Configuración',
        tags: ['roles', 'permisos', 'seguridad', 'dueno', 'cajero', 'gerente'],
    },
    {
        id: 10,
        title: 'Control de Impresiones, Tickets y Fiscales',
        description: 'Personaliza tickets de 58mm y 80mm, diseña etiquetas de código de barras, configura impresoras fiscales y facturas A4.',
        category: 'Configuración',
        tags: ['impresion', 'imprimir', 'ticket', '58mm', '80mm', 'fiscal', 'devtech', 'aclas', 'a4', 'tiquetera'],
    },
    {
        id: 11,
        title: 'Categorías y Registro de Productos',
        description: 'Crea categorías y registra productos físicos, compuestos o servicios, códigos de barras, stock mínimo, IVA y vencimiento.',
        category: 'Inventario y Depósitos',
        tags: ['categorias', 'productos', 'articulo', 'codigo de barras', 'iva', 'stock', 'crear producto'],
    },
    {
        id: 12,
        title: 'Venta por Bulto / Caja y Detal',
        description: 'Configura presentaciones por bulto, caja o paca con foto propia y vende mayorista o al detal desde el POS.',
        category: 'Inventario y Depósitos',
        tags: ['bulto', 'caja', 'detal', 'mayorista', 'presentacion', 'foto', 'paquete'],
    },
    {
        id: 13,
        title: 'Importación Masiva desde Excel',
        description: 'Descarga la plantilla Excel, carga cientos de productos con sus precios y existencias en segundos.',
        category: 'Inventario y Depósitos',
        tags: ['excel', 'importar', 'carga masiva', 'plantilla', 'inventario'],
    },
    {
        id: 14,
        title: 'Etiquetas y Escáner de Códigos de Barras',
        description: 'Imprime etiquetas con código de barras para tus estantes y escanea productos con lector USB o cámara del celular.',
        category: 'Inventario y Depósitos',
        tags: ['etiquetas', 'escaner', 'camara', 'codigo de barras', 'imprimir'],
    },
    {
        id: 15,
        title: 'Depósitos y Movimientos de Inventario',
        description: 'Crea almacenes o depósitos, registra entradas, salidas, ajustes y traslados internos de mercancía.',
        category: 'Inventario y Depósitos',
        tags: ['depositos', 'almacen', 'movimientos', 'traslado', 'ajuste', 'kardex', 'stock'],
    },
    {
        id: 16,
        title: 'Depósito Central y Despachos entre Sucursales',
        description: 'Envía mercancía desde el Depósito Central hacia tus sucursales y recibe despachos actualizando el stock automático.',
        category: 'Inventario y Depósitos',
        tags: ['deposito central', 'despacho', 'sucursales', 'transferencia'],
    },
    {
        id: 17,
        title: 'Abrir Caja Registradora',
        description: 'Inicia tu turno abriendo la caja registradora con el fondo inicial en dólares o bolívares.',
        category: 'Caja y Ventas POS',
        tags: ['abrir caja', 'turno', 'fondo inicial', 'caja'],
    },
    {
        id: 18,
        title: 'Cierre y Cuadre de Caja (Conciliación Dual)',
        description: 'Cierra el turno, audita la Conciliación Dual (Reporte Z Fiscal vs Notas de Entrega) y revisa el desglose por método de pago.',
        category: 'Caja y Ventas POS',
        tags: ['cierre de caja', 'cuadre', 'conciliacion dual', 'reporte z', 'reporte x', 'arqueo'],
    },
    {
        id: 19,
        title: 'Venta al Contado en el POS (Paso a Paso)',
        description: 'Busca por nombre o código de barras, agrega cantidades y descuentos, edita o quita artículos del ticket y cobra al contado.',
        category: 'Caja y Ventas POS',
        tags: ['venta', 'contado', 'pos', 'descuento', 'quitar', 'editar', 'cobrar', 'vender', 'facturar'],
    },
    {
        id: 20,
        title: 'Venta a Crédito en el POS',
        description: 'Factura a crédito sencillo o por cuotas (incluyendo Cashea), registra abonos iniciales y genera cronograma.',
        category: 'Caja y Ventas POS',
        tags: ['venta a credito', 'credito', 'cuotas', 'cashea', 'pos'],
    },
    {
        id: 21,
        title: 'Ventas Pausadas, Modo Offline y Vuelto',
        description: 'Pausa un ticket para atender otro cliente, vende sin internet con sincronización automática y registra entrega de vuelto.',
        category: 'Caja y Ventas POS',
        tags: ['pausar', 'espera', 'offline', 'sin internet', 'vuelto', 'cambio'],
    },
    {
        id: 22,
        title: 'Facturas PDF, Reimpresión y Notas de Crédito',
        description: 'Consulta el historial de ventas, reimprime tickets o facturas A4, y emite devoluciones con Notas de Crédito.',
        category: 'Caja y Ventas POS',
        tags: ['factura', 'pdf', 'nota de credito', 'devolucion', 'reimprimir', 'anular'],
    },
    {
        id: 23,
        title: 'Presupuestos y Cotizaciones',
        description: 'Crea cotizaciones, envíalas por WhatsApp o PDF, apruébalas y conviértelas en factura en un solo clic.',
        category: 'Caja y Ventas POS',
        tags: ['presupuesto', 'cotizacion', 'whatsapp', 'facturar'],
    },
    {
        id: 24,
        title: 'Gestión de Clientes',
        description: 'Registra clientes con cédula/RIF, teléfono y dirección, consulta su historial y gestiona su crédito.',
        category: 'Clientes y Créditos',
        tags: ['clientes', 'cedula', 'rif', 'directorio'],
    },
    {
        id: 25,
        title: 'Cobranzas y Abonos de Ventas a Crédito (CxC)',
        description: 'Revisa cuentas por cobrar, envía recordatorios por WhatsApp, registra abonos parciales o totales e imprime recibos.',
        category: 'Clientes y Créditos',
        tags: ['abono', 'cobranza', 'cxc', 'cuentas por cobrar', 'deuda', 'whatsapp'],
    },
    {
        id: 26,
        title: 'Cuentas por Pagar y Abonos a Proveedores (CxP)',
        description: 'Controla tus facturas de compra a crédito, registra pagos a proveedores y mantén al día tus saldos pendientes.',
        category: 'Clientes y Créditos',
        tags: ['cuentas por pagar', 'cxp', 'abono', 'proveedores'],
    },
    {
        id: 27,
        title: 'Proveedores y Órdenes de Compra',
        description: 'Administra tu directorio de proveedores y genera órdenes de compra antes de recibir mercancía.',
        category: 'Compras y Gastos',
        tags: ['proveedores', 'orden de compra', 'pedidos'],
    },
    {
        id: 28,
        title: 'Registrar Compra de Mercancía',
        description: 'Carga facturas de compra con costos, existencias actuales visibles, precios de venta y actualiza el inventario.',
        category: 'Compras y Gastos',
        tags: ['compra', 'mercancia', 'factura compra', 'costo', 'inventario'],
    },
    {
        id: 29,
        title: 'Control y Registro de Gastos Operativos',
        description: 'Registra gastos por categoría (nómina, alquiler, servicios) en $ o Bs. y descuéntalos de tu utilidad neta.',
        category: 'Compras y Gastos',
        tags: ['gastos', 'egresos', 'nomina', 'servicios', 'categoria'],
    },
    {
        id: 30,
        title: 'Historial de Compras y Pagos',
        description: 'Busca facturas de compra por proveedor o número, abre el detalle de artículos recibidos e imprime el respaldo.',
        category: 'Compras y Gastos',
        tags: ['historial compras', 'detalle compra', 'imprimir'],
    },
    {
        id: 31,
        title: 'Reporte Financiero y Rentabilidad',
        description: 'Analiza ingresos netos, costos, utilidad real, exporta a Excel/PDF y consulta en qué facturas se vendió cada artículo.',
        category: 'Reportes',
        tags: ['reporte financiero', 'rentabilidad', 'utilidad', 'ganancia', 'excel'],
    },
    {
        id: 32,
        title: 'Reporte de Ventas e Ingresos',
        description: 'Monitorea facturación total, ticket promedio, busca tickets por cliente o número y descarga el PDF.',
        category: 'Reportes',
        tags: ['reporte ventas', 'ingresos', 'tickets', 'pdf'],
    },
    {
        id: 33,
        title: 'Reporte de Comisiones',
        description: 'Filtra por período o empleado y valida las comisiones de gerentes (sobre total tienda) y cajeros (por facturas).',
        category: 'Reportes',
        tags: ['comisiones', 'gerente', 'cajero', 'liquidacion'],
    },
    {
        id: 34,
        title: 'Reportes de Cobranzas, Caja y Gastos',
        description: 'Domina los tres reportes de flujo de efectivo: cobranzas con WhatsApp, caja por empleados y gastos por período.',
        category: 'Reportes',
        tags: ['reporte cobranzas', 'reporte caja', 'reporte gastos', 'flujo'],
    },
    {
        id: 35,
        title: 'Reportes de Inventario, Depósitos y Movimientos',
        description: 'Exporta stock valorizado al costo/venta en PDF, audita traslados en Excel y revisa existencias por depósito.',
        category: 'Reportes',
        tags: ['reporte inventario', 'stock valorizado', 'depositos', 'movimientos'],
    },
    {
        id: 36,
        title: 'Reportes de Compras y Presupuestos',
        description: 'Evalúa indicadores de compras a proveedores, cuentas por pagar y embudo de cotizaciones aprobadas y facturadas.',
        category: 'Reportes',
        tags: ['reporte compras', 'reporte presupuestos', 'cotizaciones'],
    },
    {
        id: 37,
        title: 'Tienda Online y Pedidos',
        description: 'Activa y personaliza tu tienda online, recibe pedidos con Pago Móvil y capture, aprueba y factura directo a caja, envía delivery con código de 4 dígitos, comparte el link de seguimiento y exporta reportes.',
        category: 'Caja y Ventas POS',
        tags: ['tienda online', 'tienda', 'pedidos', 'delivery', 'delivery gps', 'gps', 'pago movil', 'capture', 'seguimiento', 'link de seguimiento', 'codigo de 4 digitos', 'banner', 'reporte tienda'],
    },
];

const normalizeText = (text: string): string =>
    (text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

export function getTutorialById(id: number): AiTutorialEntry | undefined {
    return AI_TUTORIALS_CATALOG.find((t) => t.id === id);
}

export function buildTutorialNavigateAction(tutorial: AiTutorialEntry): AiChatAction {
    return {
        type: 'NAVIGATE',
        label: `🎬 Ver Video #${tutorial.id}: ${tutorial.title}`,
        url: `/tutorials?video=${tutorial.id}`,
    };
}

export function isTutorialOrHowToQuestion(text: string): boolean {
    const norm = normalizeText(text);
    if (!norm) return false;
    // Evitar falsos positivos en temas nuevos sin video propio o consultas operativas con imagen adjunta
    if (/\b(plan premium|plan comercial|planes de|sacar foto|foto de internet)\b/.test(norm)) {
        return false;
    }
    return /\b(como|donde|tutorial|tutoriales|video|videos|academia|guia|paso a paso|explica|explicame|ensename|ayuda|configurar|crear|registrar|abrir|cerrar|imprimir|anular|pausar|importar|etiqueta|escaner|fiscal|cashea|comision|deposito|traslado|ajuste|suscripcion|permiso|rol)\b/.test(
        norm,
    );
}

export function matchTutorialVideos(query: string, limit: number = 2): AiTutorialEntry[] {
    const normQuery = normalizeText(query);
    if (!normQuery) return [];
    const tokens = normQuery.split(' ').filter((w) => w.length >= 3);

    const scored = AI_TUTORIALS_CATALOG.map((tut) => {
        const titleNorm = normalizeText(tut.title);
        const descNorm = normalizeText(tut.description);
        const tagsNorm = tut.tags.map(normalizeText);
        let score = 0;

        for (const tag of tagsNorm) {
            if (normQuery.includes(tag)) {
                score += tag.includes(' ') ? 12 : 7;
            }
        }

        if (normQuery.includes(titleNorm)) {
            score += 15;
        }

        for (const tok of tokens) {
            if (tagsNorm.some((tag) => tag === tok)) score += 6;
            else if (tagsNorm.some((tag) => tag.includes(tok))) score += 3;
            if (titleNorm.includes(tok)) score += 4;
            if (descNorm.includes(tok)) score += 2;
        }

        return { tut, score };
    })
        .filter((item) => item.score >= 6)
        .sort((a, b) => b.score - a.score);

    return scored.slice(0, limit).map((s) => s.tut);
}

export const TUTORIALS_SYSTEM_PROMPT_BLOCK = `
CATÁLOGO OFICIAL DE VIDEOS TUTORIALES DE GUARDIÁN (ACADEMIA DE TUTORIALES - ${AI_TUTORIALS_CATALOG.length} VIDEOS):
Siempre que el usuario pregunte "cómo se hace", "dónde está", "cómo configuro", "cómo funciona" o pida un tutorial/ayuda operativa sobre un módulo QUE TENGA un video exacto en esta lista, DEBES invocar la herramienta 'recomendar_video_tutorial' (pasando el videoId exacto) y mencionar el número y título del video recomendado.
IMPORTANTE: NO invoques 'recomendar_video_tutorial' ni fuerces videos ajenos para funciones que aún NO tienen video en el catálogo (ej. Planes Comercial $15 / Premium $25 o Sacar foto de internet); en esos casos responde directamente usando el manual operativo.
${AI_TUTORIALS_CATALOG.map((t) => `- Video #${t.id}: ${t.title} — ${t.description}`).join('\n')}`;
