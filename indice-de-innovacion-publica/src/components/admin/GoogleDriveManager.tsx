import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Copy,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { coreService } from '../../services/coreService';

type DriveStatus = Awaited<ReturnType<typeof coreService.getDriveAdminStatus>>;

export const GoogleDriveManager: React.FC = () => {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [rootFolderName, setRootFolderName] = useState('IIP_2027_Soportes');
  const [rootFolderId, setRootFolderId] = useState('');
  const [allowedOrigins, setAllowedOrigins] = useState(window.location.origin);

  const [showManual, setShowManual] = useState(false);
  const [refreshToken, setRefreshToken] = useState('');
  const [jsonInput, setJsonInput] = useState('');

  const redirectUri = `${window.location.origin}/admin/google-drive`;

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await coreService.getDriveAdminStatus();
      setStatus(s);
      if (s.root_folder_name) setRootFolderName(s.root_folder_name);
      if (s.allowed_origins) setAllowedOrigins(s.allowed_origins);
    } catch (e: any) {
      setError(e?.message || 'No se pudo consultar el estado de Google Drive.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const oauthErr = params.get('error');

    if (oauthErr) {
      window.history.replaceState(null, '', window.location.pathname);
      setError(`Google rechazó la autorización: ${oauthErr}`);
      void loadStatus();
      return;
    }

    if (code && state) {
      window.history.replaceState(null, '', window.location.pathname);
      setBusy(true);
      setLoading(true);
      coreService
        .completeDriveAdminOAuth({ code, state })
        .then((s) => {
          setStatus(s);
          setNotice(
            `Google Drive conectado correctamente${s.connected_email ? ` (${s.connected_email})` : ''}. Credenciales cifradas en base de datos.`
          );
        })
        .catch((e: any) => setError(e?.message || 'No se pudo completar la autorización de Google Drive.'))
        .finally(() => {
          setBusy(false);
          setLoading(false);
        });
      return;
    }

    void loadStatus();
  }, [loadStatus]);

  const handleStartOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!clientId.trim() || !clientSecret.trim()) {
      setError('Ingresa el Client ID y Client Secret de Google OAuth2.');
      return;
    }
    setBusy(true);
    try {
      const { auth_url } = await coreService.startDriveAdminOAuth({
        client_id: clientId.trim(),
        client_secret: clientSecret.trim(),
        redirect_uri: redirectUri,
        root_folder_name: rootFolderName.trim() || 'IIP_2027_Soportes',
        root_folder_id: rootFolderId.trim() || null,
        allowed_origins: allowedOrigins.trim() || window.location.origin,
      });
      window.location.href = auth_url;
    } catch (e: any) {
      setError(e?.message || 'No se pudo iniciar el flujo OAuth2.');
      setBusy(false);
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!clientId.trim() || !clientSecret.trim() || !refreshToken.trim()) {
      setError('Completa Client ID, Client Secret y Refresh Token.');
      return;
    }
    setBusy(true);
    try {
      const s = await coreService.saveDriveAdminManualConfig({
        client_id: clientId.trim(),
        client_secret: clientSecret.trim(),
        refresh_token: refreshToken.trim(),
        root_folder_name: rootFolderName.trim() || 'IIP_2027_Soportes',
        root_folder_id: rootFolderId.trim() || null,
        allowed_origins: allowedOrigins.trim() || window.location.origin,
      });
      setStatus(s);
      setClientSecret('');
      setRefreshToken('');
      setJsonInput('');
      setNotice('Credenciales validadas, cifradas y guardadas en base de datos.');
    } catch (e: any) {
      setError(e?.message || 'No se pudieron guardar las credenciales.');
    } finally {
      setBusy(false);
    }
  };

  const handleParseJson = (raw: string) => {
    setJsonInput(raw);
    try {
      const parsed = JSON.parse(raw);
      if (parsed.client_id) setClientId(String(parsed.client_id));
      if (parsed.client_secret) setClientSecret(String(parsed.client_secret));
      if (parsed.refresh_token) setRefreshToken(String(parsed.refresh_token));
      if (parsed.root_folder_id) setRootFolderId(String(parsed.root_folder_id));
      if (parsed.root_folder_name) setRootFolderName(String(parsed.root_folder_name));
    } catch {
      // Ignorar mientras escribe JSON incompleto
    }
  };

  const handleTest = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await coreService.testDriveAdminConnection();
      setNotice(
        `Conexión OK${res.connected_email ? ` · Cuenta: ${res.connected_email}` : ''} · Carpeta: ${res.root_folder_name || res.root_folder_id}`
      );
    } catch (e: any) {
      setError(e?.message || 'Falló la prueba de conexión con Google Drive.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOrigins = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const s = await coreService.updateDriveAdminOrigins(allowedOrigins.trim() || null);
      setStatus(s);
      setNotice('Orígenes permitidos para subida directa a Drive actualizados.');
    } catch (e: any) {
      setError(e?.message || 'No se pudieron actualizar los orígenes.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (!window.confirm('¿Desvincular la cuenta actual de Google Drive? Podrás conectar otra cuenta enseguida.')) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await coreService.disconnectDriveAdmin();
      setNotice('Cuenta de Google Drive desvinculada. Ahora puedes conectar una nueva.');
      await loadStatus();
    } catch (e: any) {
      setError(e?.message || 'No se pudo desvincular la cuenta.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-black text-slate-900 flex items-center gap-2">
            <Cloud className="w-6 h-6 text-amber-500" />
            Integración Google Drive
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Las credenciales OAuth2 se cifran con Fernet y se guardan en la base de datos para poder cambiar de cuenta sin depender de archivos en el servidor.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {/* Estado actual */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                status?.configured ? 'bg-emerald-500' : 'bg-amber-400'
              }`}
            />
            <span className="text-sm font-bold text-slate-900">
              {loading
                ? 'Verificando estado…'
                : status?.configured
                  ? 'Google Drive conectado'
                  : 'Google Drive sin configurar'}
            </span>
            {status?.source && (
              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">
                Origen: {status.source === 'database' ? 'BD cifrada' : status.source}
              </span>
            )}
          </div>

          {status?.configured && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleTest}
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Probar conexión
              </button>
              {status.source === 'database' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDisconnect}
                  className="px-3 py-1.5 rounded-lg border border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-50 flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Desconectar cuenta
                </button>
              )}
            </div>
          )}
        </div>

        {status?.configured && (
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 text-xs">
            <div>
              <dt className="text-slate-400">Cuenta conectada</dt>
              <dd className="font-semibold text-slate-800">{status.connected_email || 'No disponible'}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Client ID</dt>
              <dd className="font-mono text-slate-700">{status.client_id_masked || '—'}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Carpeta raíz</dt>
              <dd className="font-semibold text-slate-800">{status.root_folder_name || 'IIP_2027_Soportes'}</dd>
            </div>
            <div>
              <dt className="text-slate-400">Folder ID</dt>
              <dd className="font-mono text-slate-700 break-all">{status.root_folder_id || '—'}</dd>
            </div>
          </dl>
        )}

        {status?.source === 'database' && (
          <div className="pt-3 border-t border-slate-100 space-y-2">
            <label className="block text-[11px] font-semibold text-slate-600">
              Orígenes permitidos para subida directa a Drive (CORS, separados por coma)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={allowedOrigins}
                onChange={(e) => setAllowedOrigins(e.target.value)}
                placeholder="https://localhost:4290, https://tu-dominio.gov.co"
                className="flex-1 min-w-[240px] rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveOrigins}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
              >
                Guardar orígenes
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Formulario OAuth2 */}
      <form onSubmit={handleStartOAuth} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <ShieldCheck className="w-4 h-4 text-amber-500" />
          {status?.configured ? 'Reemplazar o cambiar cuenta de Google Drive' : 'Conectar cuenta de Google Drive'}
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 space-y-1">
          <div className="font-semibold text-slate-800">URI de redirección autorizada (para Google Cloud Console):</div>
          <div className="flex items-center gap-2">
            <code className="flex-1 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 font-mono text-slate-800 select-all">
              {redirectUri}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(redirectUri);
                setNotice('URI copiada al portapapeles.');
              }}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-semibold flex items-center gap-1"
            >
              <Copy className="w-3.5 h-3.5" /> Copiar
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Google OAuth Client ID *</label>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="1234567890-xxxx.apps.googleusercontent.com"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Google OAuth Client Secret *</label>
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder="GOCSPX-..."
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Nombre carpeta raíz</label>
            <input
              type="text"
              value={rootFolderName}
              onChange={(e) => setRootFolderName(e.target.value)}
              placeholder="IIP_2027_Soportes"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">ID carpeta raíz (opcional)</label>
            <input
              type="text"
              value={rootFolderId}
              onChange={(e) => setRootFolderId(e.target.value)}
              placeholder="Vacío = buscar o crear automáticamente"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              Orígenes permitidos para subida directa a Drive (FRONTEND_ORIGIN / PUBLIC_ORIGINS, separados por coma)
            </label>
            <input
              type="text"
              value={allowedOrigins}
              onChange={(e) => setAllowedOrigins(e.target.value)}
              placeholder={window.location.origin}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900 flex items-center gap-1.5"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {showManual ? 'Ocultar ingreso manual / JSON' : 'O pegar credenciales / JSON manualmente'}
          </button>

          <button
            type="submit"
            disabled={busy}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold flex items-center gap-2 disabled:opacity-50"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Autorizar con Google Drive
          </button>
        </div>
      </form>

      {showManual && (
        <form onSubmit={handleSaveManual} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
          <div className="text-xs font-bold text-slate-800">Ingreso manual (si ya generaste el refresh_token con el script)</div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Pegar JSON (opcional, autocompleta los campos)</label>
            <textarea
              rows={3}
              value={jsonInput}
              onChange={(e) => handleParseJson(e.target.value)}
              placeholder='{"client_id": "...", "client_secret": "...", "refresh_token": "..."}'
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Refresh Token *</label>
            <input
              type="password"
              value={refreshToken}
              onChange={(e) => setRefreshToken(e.target.value)}
              placeholder="1//0..."
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Validar y guardar cifrado en BD
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
