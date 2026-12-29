import React from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, Clock, Loader2, RefreshCw, Save } from 'lucide-react';
import { formatShortSavedAt } from '../../../utils/formTree';
import { IipProgress } from './ProgressBar';

interface Props {
  position: number;
  total: number;
  progress: number;
  isFirst: boolean;
  isLast: boolean;
  isPreview?: boolean;
  isSaving: boolean;
  hasUnsavedChanges: boolean;
  savedAt: Date | null;
  saveError: string | null;
  saveConflict?: boolean;
  onPrev: () => void;
  onNext: () => void;
  onSave: () => void;
  onReloadCurrent?: () => void;
}

const time = (d: Date) => formatShortSavedAt(d) ?? '';

export const WizardFooter: React.FC<Props> = ({
  position,
  total,
  progress,
  isFirst,
  isLast,
  isPreview = false,
  isSaving,
  hasUnsavedChanges,
  savedAt,
  saveError,
  saveConflict = false,
  onPrev,
  onNext,
  onSave,
  onReloadCurrent,
}) => {
  const statusText = isPreview
    ? ''
    : saveError
      ? saveError
      : isSaving
        ? 'Guardando borrador…'
        : hasUnsavedChanges
          ? savedAt
            ? `Cambios sin guardar · Último guardado a las ${time(savedAt)}`
            : 'Cambios sin guardar'
          : savedAt
            ? `Borrador guardado a las ${time(savedAt)}`
            : '';

  return (
  <footer className="sticky bottom-0 z-20 border-t border-iip-line bg-white/95 backdrop-blur">
    <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-1.5 sm:px-6">
      <button
        type="button"
        onClick={onPrev}
        disabled={isFirst}
        className="iip-focus flex items-center gap-2 rounded-xl border-2 border-iip-line bg-white px-3.5 py-1.5 text-sm font-bold text-iip-ink hover:bg-iip-bg disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Anterior
      </button>

      <div className="order-last w-full min-w-0 flex-1 basis-full md:order-none md:basis-auto">
        <p className="text-sm font-semibold text-iip-ink">Indicador {position} de {total} · Avance de respuestas</p>
        <div className="flex items-center gap-3" aria-label="Porcentaje de preguntas obligatorias respondidas">
          <IipProgress value={progress} label="Preguntas obligatorias respondidas" />
          <span className="w-12 text-right text-sm font-bold text-iip-ink">{progress}%</span>
        </div>
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-2.5 sm:gap-3">
        {!isPreview && (
          <>
            <div className="flex items-center gap-2 text-xs" role="status" aria-live="polite">
              {saveError ? (
                <>
                  <span className="flex items-center gap-1 font-semibold text-rose-700">
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="hidden sm:inline">{saveError}</span>
                    <span className="sm:hidden">Error al guardar</span>
                  </span>
                  <button
                    type="button"
                    onClick={onSave}
                    disabled={isSaving}
                    className="iip-focus inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2 py-1 font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-60"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Reintentar
                  </button>
                  {saveConflict && onReloadCurrent && (
                    <button
                      type="button"
                      onClick={onReloadCurrent}
                      disabled={isSaving}
                      className="iip-focus inline-flex items-center gap-1 rounded-lg border border-iip-navy/30 bg-iip-sky px-2 py-1 font-bold text-iip-navy hover:bg-iip-sky/70 disabled:opacity-60"
                    >
                      Recargar versión actual
                    </button>
                  )}
                </>
              ) : isSaving ? (
                <span className="flex items-center gap-1 font-semibold text-iip-navy">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Guardando…
                </span>
              ) : hasUnsavedChanges ? (
                <span
                  className="flex items-center gap-1 font-semibold text-amber-700"
                  title={savedAt ? `Cambios sin guardar · Último guardado: ${time(savedAt)}` : 'Cambios sin guardar'}
                >
                  <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Sin guardar{savedAt ? ` (${time(savedAt)})` : ''}</span>
                </span>
              ) : savedAt ? (
                <span className="flex items-center gap-1 font-semibold text-iip-green">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> Guardado {time(savedAt)}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onSave}
              disabled={isSaving}
              className="iip-focus flex items-center gap-2 rounded-xl border-2 border-iip-line bg-white px-3.5 py-1.5 text-sm font-bold text-iip-ink hover:bg-iip-bg disabled:opacity-60"
            >
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {isSaving ? 'Guardando…' : 'Guardar borrador'}
            </button>
          </>
        )}
        <button
          type="button"
          onClick={onNext}
          className="iip-focus flex items-center gap-2 rounded-xl bg-iip-yellow px-4 py-1.5 text-sm font-extrabold text-iip-ink shadow-sm hover:bg-iip-yellow-600"
        >
          {isLast ? 'Ir a revisión' : 'Siguiente'} <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
    <p className="sr-only" role="status" aria-live="polite">{statusText}</p>
  </footer>
  );
};
