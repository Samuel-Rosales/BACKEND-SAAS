import https from 'https';
import { URLSearchParams } from 'url';

export interface TesoroValidationResult {
  success: boolean;
  approved: boolean;
  message: string;
}

export interface TesoroValidateParams {
  amountBs: number;
  originBank?: string | null;
  originPhone?: string | null;
  reference: string;
}

export const normalizeVesReference = (reference: string): string | null => {
  const digits = String(reference || '').replace(/[^\d]/g, '');
  if (digits.length < 6) return null;
  return digits.slice(-6);
};

export class TesoroPagosService {
  private static instance: TesoroPagosService;

  private readonly baseUrl = 'tesoropagos.bt.com.ve';
  private readonly defaultSucursal = '01597001';

  // Cola serial para evitar inicios de sesión simultáneos contra la misma caja bancaria
  private validationQueue: Promise<unknown> = Promise.resolve();

  public static getInstance(): TesoroPagosService {
    if (!TesoroPagosService.instance) {
      TesoroPagosService.instance = new TesoroPagosService();
    }
    return TesoroPagosService.instance;
  }

  private cleanBankCode(bank?: string | null): string {
    if (!bank) return '0102'; // Default Venezuela
    const match = String(bank).match(/\b(\d{4})\b/);
    if (match) return match[1];
    return '0102';
  }

  private cleanPhone(phone?: string | null): string {
    if (!phone) return '04120000000';
    let clean = String(phone).replace(/[^\d]/g, '');
    if (clean.length === 10 && clean.startsWith('4')) clean = '0' + clean;
    if (clean.length > 11) clean = clean.slice(-11);
    if (clean.length < 11) clean = clean.padStart(11, '0');
    return clean;
  }

  private cleanReference(reference: string): string {
    const normalized = normalizeVesReference(reference);
    if (normalized) return normalized;
    const digits = String(reference || '').replace(/[^\d]/g, '');
    return digits.padStart(6, '0');
  }

  private formatAmount(amount: number): string {
    // Formato requerido por Tesoro Pagos: "800,00" o "1.500,00"
    const fixed = Number(amount).toFixed(2);
    const [intPart, decPart] = fixed.split('.');
    const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${formattedInt},${decPart}`;
  }

  private mergeCookies(cookieJar: string[], newCookies?: string[]): string[] {
    if (!newCookies || newCookies.length === 0) return cookieJar;
    const cookieMap = new Map<string, string>();

    // Cargar existentes preservando el '=' en valores base64
    for (const c of cookieJar) {
      const eqIdx = c.indexOf('=');
      if (eqIdx !== -1) {
        cookieMap.set(c.slice(0, eqIdx).trim(), c.slice(eqIdx + 1).trim());
      }
    }

    // Agregar o sobreescribir nuevas respetando '=' en valores base64
    for (const c of newCookies) {
      const [nameVal] = c.split(';');
      const eqIdx = nameVal.indexOf('=');
      if (eqIdx !== -1) {
        cookieMap.set(nameVal.slice(0, eqIdx).trim(), nameVal.slice(eqIdx + 1).trim());
      }
    }

    return Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`);
  }

  private async request(
    cookieJar: string[],
    options: {
      path: string;
      method: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
    }
  ): Promise<{ statusCode: number; headers: Record<string, any>; body: string; cookies: string[] }> {
    return new Promise((resolve, reject) => {
      let p = options.path;
      if (p.startsWith(`https://${this.baseUrl}`)) {
        p = p.replace(`https://${this.baseUrl}`, '');
      }

      const reqHeaders = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-ES,es;q=0.9',
        Cookie: cookieJar.join('; '),
        ...(options.headers || {}),
      };

      const req = https.request(
        {
          hostname: this.baseUrl,
          path: p,
          method: options.method,
          headers: reqHeaders,
          timeout: 25000,
        },
        (res) => {
          let data = '';
          const updatedCookies = this.mergeCookies(cookieJar, res.headers['set-cookie']);
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode || 0,
              headers: res.headers,
              body: data,
              cookies: updatedCookies,
            })
          );
        }
      );

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Timeout de conexión con Banco del Tesoro'));
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });
  }

  private extractAlertText(html: string): string | null {
    const match = html.match(/role="alert"[^>]*>([\s\S]*?)<\/div>/i);
    if (!match) return null;
    const text = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return text || null;
  }

  private extractLogoutToken(html: string): string | null {
    const logoutMatch = html.match(/id="logout-form"[^>]*>[\s\S]*?name="_token"\s+value="([^"]+)"/i);
    if (logoutMatch) return logoutMatch[1];
    const anyToken = html.match(/name="_token"\s+value="([^"]+)"/);
    return anyToken ? anyToken[1] : null;
  }

  private async loginSession(
    sucursal: string,
    caja: string,
    password: string
  ): Promise<{ ok: boolean; cookies: string[]; errorAlert?: string | null }> {
    let cookies: string[] = [];

    console.log(`[TesoroPagos] Iniciando sesión en Banco del Tesoro (Sucursal ${sucursal}, Caja ${caja})...`);
    const getRes = await this.request(cookies, { path: '/login', method: 'GET' });
    cookies = getRes.cookies;

    const tokenMatch = getRes.body.match(/name="_token"\s+value="([^"]+)"/);
    if (!tokenMatch) {
      console.warn('[TesoroPagos] No se encontró CSRF token en /login');
      return { ok: false, cookies, errorAlert: null };
    }

    const postBody = new URLSearchParams({
      _token: tokenMatch[1],
      security_code: sucursal,
      box_number: caja,
      password,
    }).toString();

    const postRes = await this.request(cookies, {
      path: '/login',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(Buffer.byteLength(postBody)),
        Referer: `https://${this.baseUrl}/login`,
        Origin: `https://${this.baseUrl}`,
      },
      body: postBody,
    });
    cookies = postRes.cookies;

    const location = postRes.headers.location || '';
    if (location.includes('dashboard') || location.includes('pago-movil')) {
      console.log(`[TesoroPagos] ¡Sesión iniciada con éxito en Caja ${caja}!`);
      return { ok: true, cookies };
    }

    let alertText: string | null = null;
    if (location) {
      const followRes = await this.request(cookies, { path: location, method: 'GET' });
      cookies = followRes.cookies;
      alertText = this.extractAlertText(followRes.body);
    } else {
      alertText = this.extractAlertText(postRes.body);
    }

    console.warn(
      `[TesoroPagos] Caja ${caja} rechazó login (Status ${postRes.statusCode}, Location: ${location}, Alerta: ${alertText || 'sin detalle'})`
    );
    return { ok: false, cookies, errorAlert: alertText };
  }

  private async logoutSession(cookies: string[], caja: string, knownToken?: string | null): Promise<void> {
    try {
      let jar = cookies;
      let token = knownToken || null;

      if (!token) {
        const pmCheck = await this.request(jar, { path: '/pago-movil', method: 'GET' });
        jar = pmCheck.cookies;
        token = this.extractLogoutToken(pmCheck.body);
      }

      if (!token) {
        console.warn(`[TesoroPagos] No se encontró CSRF token para cerrar sesión en Caja ${caja}`);
        return;
      }

      const logoutBody = new URLSearchParams({ _token: token }).toString();
      const logoutRes = await this.request(jar, {
        path: '/logout',
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': String(Buffer.byteLength(logoutBody)),
          Referer: `https://${this.baseUrl}/pago-movil`,
          Origin: `https://${this.baseUrl}`,
        },
        body: logoutBody,
      });
      console.log(`[TesoroPagos] Sesión cerrada automáticamente en Caja ${caja} (HTTP ${logoutRes.statusCode}).`);
    } catch (logoutErr) {
      console.error(`[TesoroPagos] Error cerrando sesión en Caja ${caja}:`, logoutErr);
    }
  }

  public async validatePayment(params: TesoroValidateParams): Promise<TesoroValidationResult> {
    const run = () => this.executeValidation(params);
    const task = this.validationQueue.then(run, run);
    this.validationQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  private async executeValidation(params: TesoroValidateParams): Promise<TesoroValidationResult> {
    const sucursal = (process.env.TESORO_SUCURSAL || this.defaultSucursal).trim();
    const caja = (process.env.TESORO_CAJA || '').trim();
    const password = (process.env.TESORO_PASSWORD || '').trim();

    if (!caja || !password) {
      console.warn('[TesoroPagos] Variables TESORO_CAJA / TESORO_PASSWORD no configuradas en el servidor.');
      return {
        success: false,
        approved: false,
        message: 'La verificación automática con Banco del Tesoro no está configurada en el servidor.',
      };
    }

    let cookies: string[] = [];
    let loggedIn = false;
    let logoutToken: string | null = null;

    try {
      const auth = await this.loginSession(sucursal, caja, password);
      cookies = auth.cookies;

      if (!auth.ok) {
        const alertUpper = (auth.errorAlert || '').toUpperCase();
        if (alertUpper.includes('SESION ABIERTA')) {
          return {
            success: false,
            approved: false,
            message: `La Caja ${caja} de Banco del Tesoro reporta una sesión abierta. Cierra la sesión activa o registra el comprobante para revisión.`,
          };
        }
        return {
          success: false,
          approved: false,
          message: auth.errorAlert
            ? `Banco del Tesoro respondió: ${auth.errorAlert}`
            : 'No se pudo establecer conexión segura con el Banco del Tesoro.',
        };
      }

      loggedIn = true;

      const cleanBank = this.cleanBankCode(params.originBank);
      const cleanPhone = this.cleanPhone(params.originPhone);
      const cleanRef = this.cleanReference(params.reference);
      const cleanAmount = this.formatAmount(params.amountBs);

      console.log(
        `[TesoroPagos] Validando pago (Caja ${caja}): Monto=${cleanAmount} Bs, Banco=${cleanBank}, Teléfono=${cleanPhone}, Ref=${cleanRef}`
      );

      // 1. Obtener CSRF token fresco de /pago-movil
      const pmPage = await this.request(cookies, { path: '/pago-movil', method: 'GET' });
      cookies = pmPage.cookies;
      logoutToken = this.extractLogoutToken(pmPage.body);

      const formTokenMatch = pmPage.body.match(/id="form-confirmacion-pago"[^>]*>.*?name="_token"\s+value="([^"]+)"/s);
      let formToken = formTokenMatch ? formTokenMatch[1] : '';

      if (!formToken) {
        const metaMatch = pmPage.body.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
        if (metaMatch) formToken = metaMatch[1];
      }

      if (!formToken || pmPage.statusCode === 302 || pmPage.headers.location?.includes('login')) {
        console.warn('[TesoroPagos] No se pudo obtener token de formulario en /pago-movil');
        return {
          success: false,
          approved: false,
          message: 'Error obteniendo el token de seguridad del banco.',
        };
      }

      // 2. Enviar validación a /pago-movil
      const postData = new URLSearchParams({
        _token: formToken,
        monto: cleanAmount,
        banco: cleanBank,
        telefono: cleanPhone,
        referencia: cleanRef,
      }).toString();

      const valRes = await this.request(cookies, {
        path: '/pago-movil',
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': String(Buffer.byteLength(postData)),
          Referer: `https://${this.baseUrl}/pago-movil`,
          Origin: `https://${this.baseUrl}`,
        },
        body: postData,
      });
      cookies = valRes.cookies;

      let body = valRes.body;
      if ([301, 302, 303, 307].includes(valRes.statusCode)) {
        const nextLoc = valRes.headers.location || '/pago-movil';
        console.log(`[TesoroPagos] Siguiendo redirección de validación a ${nextLoc}...`);
        const redirectedRes = await this.request(cookies, {
          path: nextLoc,
          method: 'GET',
          headers: {
            Referer: `https://${this.baseUrl}/pago-movil`,
          },
        });
        cookies = redirectedRes.cookies;
        body = redirectedRes.body;
      }

      logoutToken = this.extractLogoutToken(body) || logoutToken;
      console.log(`[TesoroPagos] Respuesta HTTP: ${valRes.statusCode}, longitud procesada ${body.length}`);

      // 3. Analizar respuesta bancaria
      if (
        body.toLowerCase().includes('pago movil no encontrado') ||
        body.toLowerCase().includes('no encontrado') ||
        body.toLowerCase().includes('pago no encontrado')
      ) {
        console.log('[TesoroPagos] Resultado: Pago NO encontrado en el banco');
        return {
          success: true,
          approved: false,
          message:
            'Pago no encontrado en Banco del Tesoro. Verifica el monto exacto en Bs, el banco emisor y la referencia.',
        };
      }

      if (
        body.toLowerCase().includes('confirmado') ||
        body.toLowerCase().includes('aprobado') ||
        body.toLowerCase().includes('exitoso') ||
        body.toLowerCase().includes('pago movil confirmado') ||
        (body.includes('border-green') && !body.includes('border-red'))
      ) {
        console.log('[TesoroPagos] ¡PAGO CONFIRMADO EXITOSAMENTE!');
        return {
          success: true,
          approved: true,
          message: '¡Pago móvil confirmado y verificado con éxito en Banco del Tesoro!',
        };
      }

      if (body.toLowerCase().includes('sesión expirada') || valRes.headers.location?.includes('login')) {
        console.warn('[TesoroPagos] Sesión expiró durante la consulta');
        return {
          success: false,
          approved: false,
          message: 'La sesión bancaria se renovó. Por favor intenta de nuevo en unos segundos.',
        };
      }

      return {
        success: false,
        approved: false,
        message: 'El banco no devolvió un estado concluyente inmediato. Tu pago quedó registrado para revisión.',
      };
    } catch (error: any) {
      console.error('[TesoroPagos] Excepción en validatePayment:', error);
      return {
        success: false,
        approved: false,
        message: `Error de conexión con el banco: ${error?.message || error}`,
      };
    } finally {
      if (loggedIn) {
        await this.logoutSession(cookies, caja, logoutToken);
      }
    }
  }
}

export const tesoroPagosService = TesoroPagosService.getInstance();
