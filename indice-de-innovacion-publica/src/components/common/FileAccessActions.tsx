import React, { useState } from 'react';
import { Download, ExternalLink, Loader2 } from 'lucide-react';
import { coreService } from '../../services/coreService';

interface FileAccessActionsProps {
  fileId: string;
  filename?: string;
  compact?: boolean;
  onError?: (message: string) => void;
}

/**
 * Botones bajo clic ("Ver" / "Descargar") que solicitan a Core un permiso
 * temporal `anyone:reader` en Google Drive justo al abrir el soporte.
 */
export const FileAccessActions: React.FC<FileAccessActionsProps> = ({
  fileId,
  filename,
  compact = false,
  onError,
}) => {
  const [loadingMode, setLoadingMode] = useState<'view' | 'download' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const trigger = async (mode: 'view' | 'download') => {
    setLocalError(null);
    onError?.('');
    setLoadingMode(mode);
    try {
      await coreService.openSupportFile(fileId, filename, mode);
    } catch (err: any) {
      const msg = err?.message || 'No se pudo habilitar el acceso al soporte.';
      if (onError) onError(msg);
      else setLocalError(msg);
    } finally {
      setLoadingMode(null);
    }
  };

  const btnCls = compact
    ? 'iip-focus inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-iip-navy-700 hover:bg-iip-sky disabled:opacity-50'
    : 'iip-focus inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm font-semibold text-iip-navy-700 hover:bg-iip-sky disabled:opacity-50';

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <button
        type="button"
        onClick={() => trigger('view')}
        disabled={loadingMode !== null}
        className={btnCls}
      >
        {loadingMode === 'view' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        Ver
      </button>
      <button
        type="button"
        onClick={() => trigger('download')}
        disabled={loadingMode !== null}
        className={btnCls}
      >
        {loadingMode === 'download' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        Descargar
      </button>
      {localError && !onError && (
        <span className="text-xs font-semibold text-rose-700">{localError}</span>
      )}
    </span>
  );
};
