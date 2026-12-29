import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDropzone, type Accept, type FileRejection } from 'react-dropzone';
import { AlertCircle, Loader2, Paperclip, UploadCloud, X } from 'lucide-react';
import { FileTypeInfo, FormField } from '../../../types';
import { coreService } from '../../../services/coreService';
import { computeFileSha256 } from '../../../services/driveUpload';
import { useFormSubmission } from '../../../context/FormSubmissionContext';
import { unpackMultiChoice, unpackSingleChoice } from '../../../utils/formTree';
import { numericRuleError, numericStep } from '../../../utils/guidedForm';
import { FileAccessActions } from '../../common/FileAccessActions';

interface FieldInputProps {
  field: FormField;
  value: any;
  onChange: (value: any) => void;
  error?: string;
  /** Id único del campo en el DOM (un mismo campo se repite en cada ficha). */
  domId: string;
  /** Oculta la etiqueta cuando la pregunta ya la muestra como enunciado. */
  hideLabel?: boolean;
  /** Nombre de la ficha si el campo pertenece a una pregunta bucle. */
  loopName?: string;
}

const inputBase =
  'iip-focus w-full rounded-xl border bg-white px-3.5 py-2.5 text-[15px] text-iip-ink placeholder:text-slate-400';

const optionBase =
  'flex cursor-pointer items-center gap-3 rounded-xl border bg-white px-4 py-3 text-[15px] text-iip-ink transition-colors ' +
  'border-iip-line hover:border-iip-navy-700/50 has-[input:checked]:border-iip-navy-700 has-[input:checked]:bg-iip-sky ' +
  'has-[input:focus-visible]:outline-3 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-iip-navy-700';

/** Opción de radio/checkbox con el input nativo (teclado y lector de pantalla) y un indicador visual propio. */
const Option: React.FC<{
  type: 'radio' | 'checkbox';
  name: string;
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: () => void;
}> = ({ type, name, checked, disabled, label, onChange }) => (
  <label className={`${optionBase} ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}>
    <input type={type} name={name} checked={checked} disabled={disabled} onChange={onChange} className="peer sr-only" />
    <span
      aria-hidden="true"
      className={`flex h-5 w-5 shrink-0 items-center justify-center border-2 ${type === 'radio' ? 'rounded-full' : 'rounded-md'} ${
        checked ? 'border-iip-navy-700 bg-iip-navy-700' : 'border-slate-400 bg-white'
      }`}
    >
      {checked && <span className={`bg-white ${type === 'radio' ? 'h-2 w-2 rounded-full' : 'h-2.5 w-2.5 rounded-[2px]'}`} />}
    </span>
    <span>{label}</span>
  </label>
);

let fileTypesPromise: Promise<FileTypeInfo[]> | null = null;
const loadFileTypes = () => (fileTypesPromise ??= coreService.getFileTypes().catch(() => { fileTypesPromise = null; return []; }));

const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

interface UploadedFileRef {
  id: string;
  filename: string;
  size?: number;
  mime_type?: string;
  filehash?: string;
}

const toFileList = (v: any): UploadedFileRef[] => {
  const arr = Array.isArray(v) ? v : v != null ? [v] : [];
  return arr
    .filter((item) => typeof item === 'object' && item !== null && Boolean(item.id))
    .map((item) => ({
      id: String(item.id),
      filename: String(item.filename || 'Soporte adjunto'),
      size: item.size,
      mime_type: item.mime_type ? String(item.mime_type) : undefined,
      filehash: item.filehash ? String(item.filehash) : undefined,
    }));
};

/** Carga de uno o varios soportes directo a Google Drive mediante react-dropzone + progreso resumible. */
const FileControl: React.FC<{
  field: FormField;
  domId: string;
  value: any;
  onChange: (v: any) => void;
  borderCls: string;
  a11y: Record<string, unknown>;
  loopName?: string;
}> = ({ field, domId, value, onChange, borderCls, a11y, loopName }) => {
  const { isPreview, isSavingDraft, hasUnsavedChanges, lastDraftSavedAt } = useFormSubmission();
  const abortRef = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [types, setTypes] = useState<FileTypeInfo[]>([]);

  const maxFiles = Math.max(1, field.max_files ?? 1);
  const files = useMemo(() => toFileList(value), [value]);
  const filesRef = useRef<UploadedFileRef[]>(files);
  filesRef.current = files;

  useEffect(() => {
    let alive = true;
    loadFileTypes().then((all) => {
      if (!alive) return;
      const missing = field.allowed_file_types?.some((c) => !all.some((t) => t.code === c));
      if (missing) {
        fileTypesPromise = null;
        void loadFileTypes().then((fresh) => {
          if (!alive) return;
          setTypes(fresh.filter((t) => field.allowed_file_types?.includes(t.code)));
        });
        return;
      }
      const mine = all.filter((t) => field.allowed_file_types?.includes(t.code));
      setTypes(mine);
    });
    return () => {
      alive = false;
    };
  }, [field.allowed_file_types]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const formats = useMemo(
    () => types.map((t) => t.extension.replace(/^\./, '').toUpperCase()).join(', '),
    [types]
  );

  const accept = useMemo<Accept | undefined>(() => {
    if (!types.length) return undefined;
    const map: Record<string, string[]> = {};
    for (const t of types) {
      const mime = t.mime_type || 'application/octet-stream';
      const exts = map[mime] ?? [];
      const ext = t.extension.toLowerCase();
      if (!exts.includes(ext)) exts.push(ext);
      if (ext === '.jpg' && !exts.includes('.jpeg')) exts.push('.jpeg');
      map[mime] = exts;
    }
    return map;
  }, [types]);

  const startUploads = useCallback(
    async (incoming: File[]) => {
      setLocalError(null);
      const batch = maxFiles === 1 ? incoming.slice(0, 1) : incoming.slice(0, Math.max(0, maxFiles - filesRef.current.length));
      if (batch.length === 0) {
        setLocalError(`Máximo ${maxFiles} archivo(s) permitidos en este campo.`);
        return;
      }
      const prepared: Array<{ file: File; hash: string | null }> = [];
      const existingHashes = new Set(
        filesRef.current.map((f) => f.filehash?.toLowerCase()).filter(Boolean) as string[]
      );
      const batchHashes = new Set<string>();

      for (const file of batch) {
        if (file.size <= 0) {
          setLocalError(`El archivo «${file.name}» está vacío.`);
          return;
        }
        if (field.max_file_size && file.size > field.max_file_size) {
          setLocalError(`«${file.name}» supera el tamaño máximo de ${formatBytes(field.max_file_size)}.`);
          return;
        }
        const hash = await computeFileSha256(file);
        if (maxFiles > 1 && hash) {
          if (existingHashes.has(hash) || batchHashes.has(hash)) {
            setLocalError(`«${file.name}» ya fue adjuntado en este campo (contenido duplicado).`);
            return;
          }
          batchHashes.add(hash);
        }
        prepared.push({ file, hash });
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      setProgress(0);

      try {
        let current = [...filesRef.current];
        for (const { file, hash } of prepared) {
          setProgress(0);
          if (isPreview) {
            const ref: UploadedFileRef = {
              id: `preview-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              filename: file.name,
              size: file.size,
              mime_type: file.type || 'application/octet-stream',
              filehash: hash ?? undefined,
            };
            current = maxFiles === 1 ? [ref] : [...current, ref];
            filesRef.current = current;
            onChange(maxFiles === 1 ? current[0] : current);
            continue;
          }
          const up = await coreService.uploadSupportFile(field.id, file, {
            onProgress: setProgress,
            signal: controller.signal,
            replaceFileId: maxFiles === 1 && current[0]?.id ? current[0].id : undefined,
            loopName,
            filehash: hash,
            existingFileIds: maxFiles > 1 ? current.map((f) => f.id) : undefined,
          });
          const ref: UploadedFileRef = {
            id: up.id,
            filename: up.filename,
            size: up.size,
            mime_type: up.mime_type || file.type || 'application/octet-stream',
            filehash: up.filehash ?? hash ?? undefined,
          };
          current = maxFiles === 1 ? [ref] : [...current, ref];
          filesRef.current = current;
          onChange(maxFiles === 1 ? current[0] : current);
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') {
          setLocalError('Carga cancelada.');
        } else {
          setLocalError(e?.message || 'No se pudo subir el archivo.');
        }
      } finally {
        abortRef.current = null;
        setBusy(false);
        setProgress(0);
      }
    },
    [field.id, field.max_file_size, isPreview, loopName, maxFiles, onChange]
  );

  const onDrop = useCallback(
    (acceptedFiles: File[], fileRejections: FileRejection[]) => {
      if (fileRejections.length > 0) {
        const err = fileRejections[0].errors[0];
        if (err?.code === 'file-too-large' && field.max_file_size) {
          setLocalError(`El archivo supera el tamaño máximo de ${formatBytes(field.max_file_size)}.`);
        } else if (err?.code === 'file-invalid-type') {
          setLocalError(
            formats
              ? `Formato de archivo no permitido. Formatos aceptados: ${formats}.`
              : 'Formato de archivo no permitido.'
          );
        } else if (err?.code === 'too-many-files') {
          setLocalError(
            maxFiles === 1
              ? 'Solo puedes adjuntar un archivo por campo.'
              : `Puedes adjuntar máximo ${maxFiles} archivo(s) en este campo.`
          );
        } else {
          setLocalError(err?.message || 'Archivo no válido.');
        }
        return;
      }
      if (acceptedFiles.length > 0) {
        void startUploads(acceptedFiles);
      }
    },
    [field.max_file_size, formats, maxFiles, startUploads]
  );

  const remainingSlots = maxFiles === 1 ? 1 : Math.max(0, maxFiles - files.length);

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop,
    accept,
    maxSize: field.max_file_size || undefined,
    multiple: maxFiles > 1,
    maxFiles: maxFiles > 1 ? remainingSlots : 1,
    disabled: busy || (maxFiles > 1 && files.length >= maxFiles),
    noClick: (maxFiles === 1 && files.length > 0) || busy,
    noKeyboard: (maxFiles === 1 && files.length > 0) || busy,
    onDragEnter: undefined,
    onDragOver: undefined,
    onDragLeave: undefined,
  });

  const cancelUpload = () => {
    abortRef.current?.abort();
  };

  const removeAt = (idx: number) => {
    const next = files.filter((_, i) => i !== idx);
    onChange(next.length === 0 ? undefined : maxFiles === 1 ? next[0] : next);
  };

  return (
    <div {...getRootProps()} className="space-y-2">
      <input {...getInputProps({ id: domId, ...a11y })} />
      {files.length > 0 && (
        <div className="space-y-1.5">
          {files.map((item, idx) => (
            <div
              key={`${item.id}-${idx}`}
              className={`flex flex-wrap items-center gap-2 rounded-xl border bg-white px-3.5 py-2.5 transition-colors ${
                isDragActive ? 'border-iip-navy-700 bg-iip-sky/50' : borderCls
              }`}
            >
              <Paperclip className="h-4 w-4 shrink-0 text-iip-navy-700" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-iip-ink">
                {item.filename}
              </span>
              <span className="text-xs font-medium text-iip-muted">
                {item.mime_type || 'Tipo no disponible'}{item.size != null ? ` · ${formatBytes(item.size)}` : ''}
              </span>
              {item.id.startsWith('preview-') ? (
                <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                  Simulado (modo prueba)
                </span>
              ) : (
                <FileAccessActions
                  fileId={item.id}
                  filename={item.filename}
                  onError={(msg) => setLocalError(msg || null)}
                />
              )}
              {maxFiles === 1 && (
                <button
                  type="button"
                  onClick={open}
                  disabled={busy}
                  className="iip-focus rounded-lg px-2 py-1 text-sm font-semibold text-iip-navy-700 hover:bg-iip-sky disabled:opacity-50"
                >
                  {busy ? 'Subiendo…' : 'Reemplazar'}
                </button>
              )}
              <button
                type="button"
                onClick={() => removeAt(idx)}
                disabled={busy}
                aria-label="Quitar soporte"
                className="iip-focus rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {(files.length === 0 || (maxFiles > 1 && files.length < maxFiles)) && (
        <button
          type="button"
          onClick={open}
          disabled={busy}
          aria-describedby={`${domId}-hint`}
          className={`iip-focus flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-4 text-[15px] font-semibold text-iip-navy-700 transition-colors ${
            isDragActive
              ? 'border-iip-navy-700 bg-iip-sky'
              : `bg-white hover:bg-iip-sky ${borderCls}`
          }`}
        >
          <span className="flex items-center gap-2">
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <UploadCloud className="h-4 w-4" aria-hidden="true" />
            )}
            {busy
              ? `Subiendo a Drive… ${progress}%`
              : isDragActive
                ? 'Suelta aquí…'
                : maxFiles > 1
                  ? `Arrastra soportes aquí o haz clic para adjuntar (${files.length}/${maxFiles})`
                  : 'Arrastra un soporte aquí o haz clic para adjuntar'}
          </span>
        </button>
      )}

      {busy && (
        <div className="space-y-1.5 rounded-xl border border-iip-line bg-iip-sky/40 p-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-iip-navy-700">
            <span>Subiendo directo a Google Drive… {progress}%</span>
            <button
              type="button"
              onClick={cancelUpload}
              className="rounded px-2 py-0.5 text-rose-700 hover:bg-rose-100"
            >
              Cancelar
            </button>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full bg-iip-navy-700 transition-all duration-150"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {files.length > 0 && !isPreview && (
        <p role="status" aria-live="polite" className="text-xs font-semibold text-iip-navy-700">
          {isSavingDraft
            ? 'Soporte cargado. Guardando la respuesta en el borrador…'
            : hasUnsavedChanges
              ? 'Soporte cargado. Guarde el borrador para conservar la respuesta.'
              : lastDraftSavedAt
                ? `Respuesta y soporte guardados en el borrador a las ${lastDraftSavedAt.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}.`
                : 'Soporte cargado. La respuesta aún no está confirmada en el borrador.'}
        </p>
      )}

      <p id={`${domId}-hint`} className="text-xs text-iip-muted">
        {[
          formats ? `Formatos: ${formats}` : '',
          field.max_file_size ? `Máx. ${formatBytes(field.max_file_size)}` : '',
          maxFiles > 1 ? `Hasta ${maxFiles} archivos` : '',
        ]
          .filter(Boolean)
          .join(' · ')}
        {(formats || field.max_file_size || maxFiles > 1) ? '. ' : ''}
        {isPreview
          ? 'Modo de prueba: este archivo es solo de simulación y no se sube al servidor.'
          : 'La carga del archivo y el guardado de la respuesta son pasos distintos; confirme el estado del borrador antes de salir.'}
      </p>
      {localError && (
        <p role="alert" className="flex items-center gap-1.5 text-sm font-semibold text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {localError}
        </p>
      )}
    </div>
  );
};

export const FieldInput: React.FC<FieldInputProps> = ({ field, value, onChange, error, domId, hideLabel, loopName }) => {
  const errId = `${domId}-err`;
  const type = field.field_type_code;
  const shownError = error ?? (type === 'numeric' ? numericRuleError(field, value) ?? undefined : undefined);
  const hasError = !!shownError;
  const a11y = {
    'aria-required': field.is_required || undefined,
    'aria-invalid': hasError || undefined,
    'aria-describedby': [type === 'numeric' ? `${domId}-numeric-hint` : undefined, hasError ? errId : undefined].filter(Boolean).join(' ') || undefined,
    ...(hideLabel && field.label ? { 'aria-label': field.label } : {}),
  };
  const borderCls = hasError ? 'border-rose-400 bg-rose-50/50' : 'border-iip-line';
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight + 2, 108)}px`;
  }, []);

  useEffect(() => {
    syncTextareaHeight();
  }, [value, type, syncTextareaHeight]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => requestAnimationFrame(syncTextareaHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [type, syncTextareaHeight]);

  const label = !hideLabel && field.label && (
    <span className="mb-1.5 block text-sm font-bold text-iip-ink">
      {field.label}
      {field.is_required && <span className="ml-1 text-rose-600" aria-hidden="true">*</span>}
    </span>
  );

  let control: React.ReactNode = null;

  if (type === 'boolean') {
    control = (
      <div role="radiogroup" aria-label={field.label} className="space-y-2" {...a11y}>
        <Option type="radio" name={domId} checked={value === true} label="Sí" onChange={() => onChange(true)} />
        <Option type="radio" name={domId} checked={value === false} label="No" onChange={() => onChange(false)} />
      </div>
    );
  } else if (type === 'singlechoice') {
    const { choiceId, otherText } = unpackSingleChoice(value);
    control = (
      <div role="radiogroup" aria-label={field.label} className="space-y-2" {...a11y}>
        {(field.choices ?? []).map((c) => {
          const checked = choiceId === c.id || choiceId === c.code;
          return (
            <div key={c.id} className="space-y-1.5">
              <Option
                type="radio"
                name={domId}
                checked={checked}
                label={c.label}
                onChange={() =>
                  onChange(c.text_input ? { choice_id: c.id, other_text: checked ? otherText : '' } : c.id)
                }
              />
              {checked && c.text_input && (
                <div className="pl-7">
                  <label htmlFor={`${domId}-${c.id}-other-text`} className="mb-1 block text-xs font-semibold text-iip-ink">
                    Especifique {c.label.toLowerCase().startsWith('otra') ? 'otra respuesta' : `para «${c.label}»`}
                    {c.text_input.is_required && <span className="ml-1 text-rose-600" aria-hidden="true">*</span>}
                  </label>
                  <input
                    type="text"
                    id={`${domId}-${c.id}-other-text`}
                    value={otherText}
                    aria-label={c.text_input.placeholder || `Especifique para ${c.label}`}
                    maxLength={c.text_input.max_length ?? undefined}
                    placeholder={c.text_input.placeholder || 'Especifique…'}
                    onChange={(e) => onChange({ choice_id: c.id, other_text: e.target.value })}
                    className={`${inputBase} ${borderCls}`}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  } else if (type === 'multichoice') {
    const { choiceIds: selected, otherTexts } = unpackMultiChoice(value);
    const maxChoices = field.max_choices ?? null;
    const emitMulti = (nextIds: string[], nextTexts: Record<string, string>) => {
      if (nextIds.length === 0) {
        onChange([]);
        return;
      }
      const cleaned: Record<string, string> = {};
      nextIds.forEach((id) => {
        if (nextTexts[id]) cleaned[id] = nextTexts[id];
      });
      onChange(Object.keys(cleaned).length > 0 ? { choice_ids: nextIds, other_texts: cleaned } : nextIds);
    };
    control = (
      <div role="group" aria-label={field.label} className="space-y-2" {...a11y}>
        {maxChoices != null && (
          <div className="flex items-center justify-between text-xs text-iip-muted">
            <span>Seleccione máximo {maxChoices} opciones</span>
            <span className="font-mono font-semibold">{selected.length} / {maxChoices}</span>
          </div>
        )}
        {(field.choices ?? []).map((c) => {
          const on = selected.includes(c.id);
          const atLimit = !on && !c.is_exclusive && maxChoices != null && selected.length >= maxChoices;
          return (
            <div key={c.id} className="space-y-1.5">
              <Option
                type="checkbox"
                name={`${domId}-${c.id}`}
                checked={on}
                disabled={atLimit}
                label={c.label}
                onChange={() => {
                  if (!on && !c.is_exclusive && maxChoices != null && selected.length >= maxChoices) return;
                  let nextIds: string[];
                  if (on) nextIds = selected.filter((x) => x !== c.id);
                  else if (c.is_exclusive) nextIds = [c.id];
                  else nextIds = [...selected.filter((x) => !(field.choices ?? []).find((o) => o.id === x)?.is_exclusive), c.id];
                  const kept: Record<string, string> = {};
                  nextIds.forEach((id) => {
                    if (otherTexts[id]) kept[id] = otherTexts[id];
                  });
                  emitMulti(nextIds, kept);
                }}
              />
              {on && c.text_input && (
                <div className="pl-7">
                  <label htmlFor={`${domId}-${c.id}-other-text`} className="mb-1 block text-xs font-semibold text-iip-ink">
                    Especifique {c.label.toLowerCase().startsWith('otra') ? 'otra respuesta' : `para «${c.label}»`}
                    {c.text_input.is_required && <span className="ml-1 text-rose-600" aria-hidden="true">*</span>}
                  </label>
                  <input
                    type="text"
                    id={`${domId}-${c.id}-other-text`}
                    value={otherTexts[c.id] ?? ''}
                    aria-label={c.text_input.placeholder || `Especifique para ${c.label}`}
                    maxLength={c.text_input.max_length ?? undefined}
                    placeholder={c.text_input.placeholder || 'Especifique…'}
                    onChange={(e) => emitMulti(selected, { ...otherTexts, [c.id]: e.target.value })}
                    className={`${inputBase} ${borderCls}`}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  } else if (type === 'file') {
    control = <FileControl field={field} domId={domId} value={value} onChange={onChange} borderCls={borderCls} a11y={a11y} loopName={loopName} />;
  } else if (type === 'numeric') {
    control = (
      <div className="relative max-w-xs">
        <input
          id={domId}
          type="number"
          inputMode={field.numeric_kind === 'integer' ? 'numeric' : 'decimal'}
          min={field.min_value ?? 0}
          max={field.max_value}
          step={numericStep(field)}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
          placeholder={field.placeholder || '0'}
          className={`${inputBase} ${borderCls} ${field.unit ? 'pr-16' : ''}`}
          {...a11y}
        />
        {field.unit && <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-sm text-iip-muted">{field.unit}</span>}
      </div>
    );
  } else if (type === 'date') {
    control = <input id={domId} type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={`${inputBase} ${borderCls} max-w-xs`} {...a11y} />;
  } else {
    control = (
      <textarea
        ref={textareaRef}
        id={domId}
        rows={4}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        onInput={syncTextareaHeight}
        placeholder={field.placeholder || 'Escriba su respuesta…'}
        className={`${inputBase} ${borderCls} resize-none overflow-hidden`}
        {...a11y}
      />
    );
  }

  const isGroup = type === 'boolean' || type === 'singlechoice' || type === 'multichoice';

  return (
    <div id={`${domId}-wrap`} className="scroll-mt-24 scroll-mb-28">
      {isGroup ? label : label && <label htmlFor={domId}>{label}</label>}
      {field.help_text && <p className="mb-2 text-xs text-iip-muted">{field.help_text}</p>}
      {type === 'numeric' && (
        <p id={`${domId}-numeric-hint`} className="mb-2 text-xs font-medium text-iip-muted">
          Mínimo: {(field.min_value ?? 0).toLocaleString('es-CO')}{field.unit ? ` ${field.unit}` : ''}
          {field.max_value != null && <> · Máximo: {field.max_value.toLocaleString('es-CO')}{field.unit ? ` ${field.unit}` : ''}</>}
          {field.numeric_kind === 'integer' ? ' · Solo números enteros' : field.decimals != null ? ` · Hasta ${field.decimals} decimales` : ''}
        </p>
      )}
      {control}
      {hasError && (
        <p id={errId} role="alert" className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {shownError}
        </p>
      )}
    </div>
  );
};
