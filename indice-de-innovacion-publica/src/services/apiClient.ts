import { ApiConfig, HttpLog } from '../types';

// Default configuration based on prompt specifications
export const DEFAULT_CONFIG: ApiConfig = {
  // Same-origin paths: the frontend's nginx (and Vite in dev) proxies them to
  // the Auth and Core services, so the browser never talks to them directly.
  authBaseUrl: '/api/auth',
  coreBaseUrl: '/api/core',
  platform: 'web', // Browsers must use 'web' (refresh token in httpOnly cookie); the backend rejects 'mobile' requests carrying an Origin header
  saveTokensInStorage: true,
};

const SENSITIVE_KEYS = new Set([
  'password',
  'upload_url',
  'refresh_token',
  'access_token',
]);
const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'x-refresh-token',
  'cookie',
]);

function redactObject(value: unknown, depth = 0): unknown {
  if (value == null || depth > 6) return value;
  if (Array.isArray(value)) return value.map((item) => redactObject(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redactObject(v, depth + 1);
    }
    return out;
  }
  return value;
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SENSITIVE_HEADER_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : v;
  }
  return out;
}

class ApiClient {
  private config: ApiConfig;
  private logs: HttpLog[] = [];
  private logListeners: Array<(logs: HttpLog[]) => void> = [];
  private accessToken: string | null = null;
  private refreshToken: string | null = null;

  constructor() {
    const saved = localStorage.getItem('iip_api_config');
    if (saved) {
      try {
        this.config = { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
      } catch (e) {
        this.config = { ...DEFAULT_CONFIG };
      }
    } else {
      this.config = { ...DEFAULT_CONFIG };
    }

    // Drop stale absolute URLs saved by older versions (direct https://localhost:428x).
    if (/^https?:\/\/(localhost|127\.0\.0\.1):428[89]/.test(this.config.authBaseUrl)) this.config.authBaseUrl = DEFAULT_CONFIG.authBaseUrl;
    if (/^https?:\/\/(localhost|127\.0\.0\.1):428[89]/.test(this.config.coreBaseUrl)) this.config.coreBaseUrl = DEFAULT_CONFIG.coreBaseUrl;

    // A saved 'mobile' config from older versions is always rejected by the backend in browsers.
    this.config.platform = 'web';

    if (this.config.saveTokensInStorage) {
      this.accessToken = sessionStorage.getItem('iip_access_token');
      this.refreshToken = sessionStorage.getItem('iip_refresh_token');
    }
  }

  public getConfig(): ApiConfig {
    return { ...this.config };
  }

  public updateConfig(newConfig: Partial<ApiConfig>) {
    this.config = { ...this.config, ...newConfig };
    localStorage.setItem('iip_api_config', JSON.stringify(this.config));
  }

  public setTokens(accessToken: string | null, refreshToken: string | null) {
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
    if (this.config.saveTokensInStorage) {
      if (accessToken) sessionStorage.setItem('iip_access_token', accessToken);
      else sessionStorage.removeItem('iip_access_token');

      if (refreshToken) sessionStorage.setItem('iip_refresh_token', refreshToken);
      else sessionStorage.removeItem('iip_refresh_token');
    }
  }

  public getTokens() {
    return {
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
    };
  }

  public clearTokens() {
    this.accessToken = null;
    this.refreshToken = null;
    sessionStorage.removeItem('iip_access_token');
    sessionStorage.removeItem('iip_refresh_token');
  }

  public subscribeLogs(listener: (logs: HttpLog[]) => void) {
    this.logListeners.push(listener);
    listener(this.logs);
    return () => {
      this.logListeners = this.logListeners.filter((l) => l !== listener);
    };
  }

  private addLog(log: HttpLog) {
    this.logs = [log, ...this.logs.slice(0, 49)]; // keep latest 50
    this.logListeners.forEach((l) => l(this.logs));
  }

  public getLogs(): HttpLog[] {
    return [...this.logs];
  }

  public clearLogs() {
    this.logs = [];
    this.logListeners.forEach((l) => l(this.logs));
  }

  private refreshing: Promise<boolean> | null = null;

  /** POST /public/auth/reauth (cookie en web, X-Refresh-Token en mobile). Un solo intento a la vez. */
  private refreshSession(): Promise<boolean> {
    if (!this.refreshing) {
      this.refreshing = (async () => {
        try {
          const headers: Record<string, string> = { 'X-Platform': this.config.platform };
          if (this.config.platform === 'mobile' && this.refreshToken) headers['X-Refresh-Token'] = this.refreshToken;
          const res = await fetch(`${this.config.authBaseUrl}/public/auth/reauth`, {
            method: 'POST',
            headers,
            credentials: this.config.platform === 'web' ? 'include' : 'omit',
          });
          if (!res.ok) return false;
          const data = await res.json();
          this.setTokens(data.access_token, data.refresh_token ?? this.refreshToken);
          return true;
        } catch {
          return false;
        } finally {
          this.refreshing = null;
        }
      })();
    }
    return this.refreshing;
  }

  /**
   * Request dispatcher
   */
  public async request<T = any>(
    service: 'auth' | 'core',
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
      body?: any;
      headers?: Record<string, string>;
      requiresAuth?: boolean;
      isAuthAction?: 'login' | 'reauth' | 'logout' | 'register' | null;
      /** Cuerpo multipart (carga de archivos): no se fuerza Content-Type JSON. */
      formData?: FormData;
      /** La respuesta es un archivo: se devuelve como Blob. */
      asBlob?: boolean;
      /** interno: ya se reintentó tras renovar el token */
      _retried?: boolean;
    } = {}
  ): Promise<{ data: T; status: number; headers: Headers }> {
    const method = options.method || 'GET';
    const baseUrl = service === 'auth' ? this.config.authBaseUrl : this.config.coreBaseUrl;
    // ensure leading slash
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = `${baseUrl}${cleanPath}`;
    const startTime = Date.now();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Platform': this.config.platform,
      ...(options.headers || {}),
    };

    if (options.formData) delete headers['Content-Type'];

    // Attach Authorization Bearer token if required or available
    if (options.requiresAuth && this.accessToken) {
      headers['Authorization'] = `Bearer ${this.accessToken}`;
    }

    // Attach X-Refresh-Token if in mobile mode for reauth/logout
    if (
      this.config.platform === 'mobile' &&
      (options.isAuthAction === 'reauth' || options.isAuthAction === 'logout') &&
      this.refreshToken
    ) {
      headers['X-Refresh-Token'] = this.refreshToken;
    }

    try {
      const fetchOptions: RequestInit = {
        method,
        headers,
      };

      if (options.formData) {
        fetchOptions.body = options.formData;
      } else if (options.body && method !== 'GET') {
        fetchOptions.body = JSON.stringify(options.body);
      }

      // In web mode, include credentials for cookies
      if (this.config.platform === 'web') {
        fetchOptions.credentials = 'include';
      }

      const res = await fetch(url, fetchOptions);
      const durationMs = Date.now() - startTime;

      let responseData: any = null;
      const contentType = res.headers.get('content-type');
      if (options.asBlob && res.ok) {
        responseData = await res.blob();
      } else if (contentType && contentType.includes('application/json')) {
        try {
          responseData = await res.json();
        } catch {
          responseData = await res.text();
        }
      } else {
        responseData = await res.text();
      }

      const log: HttpLog = {
        id: `req-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        timestamp: new Date().toISOString(),
        method,
        url,
        headers: redactHeaders(headers),
        body: redactObject(options.body),
        status: res.status,
        response: responseData instanceof Blob ? `[archivo ${responseData.size} bytes]` : redactObject(responseData),
        durationMs,
      };
      this.addLog(log);

      // Handle documented backend gap: 500 error on invalid/expired tokens treated as unauthenticated
      if (res.status === 500 && (typeof responseData === 'string' && responseData.toLowerCase().includes('token'))) {
        throw {
          status: 401,
          isTokenError: true,
          message: 'Sesión expirada o token inválido (Servidor devolvió 500 según especificación).',
          data: responseData,
        };
      }

      if (!res.ok) {
        throw {
          status: res.status,
          message:
            responseData?.message ||
            (typeof responseData?.detail === 'string' ? responseData.detail : null) ||
            `Error ${res.status}: ${res.statusText}`,
          data: responseData,
        };
      }

      return {
        data: responseData,
        status: res.status,
        headers: res.headers,
      };
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      const errorLog: HttpLog = {
        id: `err-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        timestamp: new Date().toISOString(),
        method,
        url,
        headers: redactHeaders(headers),
        body: redactObject(options.body),
        status: err.status || 0,
        response: redactObject(err.data || { error: err.message || 'Error de conexión con el backend' }),
        durationMs,
      };
      this.addLog(errorLog);

      // Access token vencido (dura 30 min): renovarlo con el refresh token y reintentar una vez.
      if (err.status === 401 && options.requiresAuth && !options.isAuthAction && !options._retried) {
        if (await this.refreshSession()) {
          return this.request<T>(service, path, { ...options, _retried: true });
        }
      }
      throw err;
    }
  }
}

export const apiClient = new ApiClient();
