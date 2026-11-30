import React, { useRef, useState } from 'react';
import { AlertCircle, Download, Loader2, Paperclip, X } from 'lucide-react';
import { FileTypeInfo, FormField } from '../../../types';
import { coreService } from '../../../services/coreService';
import { unpackMultiChoice, unpackSingleChoice } from '../../../utils/formTree';

interface FieldInputProps {
  field: FormField;
  value: any;
  onChange: (value: any) => void;
  error?: string;
  /** Id único del campo en el DOM (un mismo campo se repite en cada ficha). */
  domId: string;
  /** Oculta la etiqueta cuando la pregunta ya la muestra como enunciado. */
  hideLabel?: boolean;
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
  label: string;
  onChange: () => void;
}> = ({ type, name, checked, label, onChange }) => (
  <label className={optionBase}>
    <input type={type} name={name} checked={checked} onChange={onChange} className="peer sr-only" />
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

/** Carga de un soporte: sube el archivo al instante y guarda `{ id, filename }` como valor del campo. */
const FileControl: React.FC<{
  field: FormField;
  domId: string;
  value: any;
  onChange: (v: any) => void;
  borderCls: string;
  a11y: Record<string, unknown>;
}> = ({ field, domId, value, onChange, borderCls, a11y }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [accept, setAccept] = useState<string | undefined>();
  const [types, setTypes] = useState<FileTypeInfo[]>([]);

  React.useEffect(() => {
    let alive = true;
    loadFileTypes().then((all) => {
      if (!alive) return;
      const mine = all.filter((t) => field.allowed_file_types?.includes(t.code));
      setTypes(mine);
      if (mine.length) setAccept(mine.map((t) => t.extension).join(','));
    });
    return () => { alive = false; };
  }, [field.allowed_file_types]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setLocalError(null);
    if (field.max_file_size && file.size > field.max_file_size) {
      setLocalError(`El archivo supera el tamaño máximo de ${formatBytes(field.max_file_size)}.`);
      return;
    }
    setBusy(true);
    try {
      const up = await coreService.uploadSupportFile(field.id, file);
      onChange({ id: up.id, filename: up.filename, size: up.size });
    } catch (e: any) {
      setLocalError(e?.message || 'No se pudo subir el archivo.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const download = async () => {
    try {
      const blob = await coreService.downloadSupportFile(value.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = value.filename || 'soporte';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setLocalError(e?.message || 'No se pudo descargar el archivo.');
    }
  };

  const formats = types.map((t) => t.extension).join(', ');
  return (
    <div className="space-y-2">
      <input ref={inputRef} id={domId} type="file" accept={accept} className="sr-only" onChange={(e) => pick(e.target.files?.[0])} {...a11y} />
      {value?.id ? (
        <div className={`flex flex-wrap items-center gap-2 rounded-xl border bg-white px-3.5 py-2.5 ${borderCls}`}>
          <Paperclip className="h-4 w-4 shrink-0 text-iip-navy-700" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-iip-ink">{value.filename}</span>
          <button type="button" onClick={download} className="iip-focus flex items-center gap-1 rounded-lg px-2 py-1 text-sm font-semibold text-iip-navy-700 hover:bg-iip-sky">
            <Download className="h-4 w-4" aria-hidden="true" /> Descargar
          </button>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className="iip-focus rounded-lg px-2 py-1 text-sm font-semibold text-iip-navy-700 hover:bg-iip-sky">
            {busy ? 'Subiendo…' : 'Reemplazar'}
          </button>
          <button type="button" onClick={() => onChange(undefined)} aria-label="Quitar soporte" className="iip-focus rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className={`iip-focus flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed bg-white px-4 py-4 text-[15px] font-semibold text-iip-navy-700 hover:bg-iip-sky ${borderCls}`}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Paperclip className="h-4 w-4" aria-hidden="true" />}
          {busy ? 'Subiendo…' : 'Adjuntar soporte'}
        </button>
      )}
      <p className="text-xs text-iip-muted">
        {formats ? `Formatos: ${formats}. ` : ''}
        {field.max_file_size ? `Tamaño máximo: ${formatBytes(field.max_file_size)}.` : ''}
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

export const FieldInput: React.FC<FieldInputProps> = ({ field, value, onChange, error, domId, hideLabel }) => {
  const errId = `${domId}-err`;
  const hasError = !!error;
  const a11y = {
    'aria-required': field.is_required || undefined,
    'aria-invalid': hasError || undefined,
    'aria-describedby': hasError ? errId : undefined,
  };
  const borderCls = hasError ? 'border-rose-400 bg-rose-50/50' : 'border-iip-line';
  const type = field.field_type_code;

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
                  <input
                    type="text"
                    value={otherText}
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
        {(field.choices ?? []).map((c) => {
          const on = selected.includes(c.id);
          return (
            <div key={c.id} className="space-y-1.5">
              <Option
                type="checkbox"
                name={`${domId}-${c.id}`}
                checked={on}
                label={c.label}
                onChange={() => {
                  const nextIds = on ? selected.filter((x) => x !== c.id) : [...selected, c.id];
                  emitMulti(nextIds, otherTexts);
                }}
              />
              {on && c.text_input && (
                <div className="pl-7">
                  <input
                    type="text"
                    value={otherTexts[c.id] ?? ''}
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
    control = <FileControl field={field} domId={domId} value={value} onChange={onChange} borderCls={borderCls} a11y={a11y} />;
  } else if (type === 'numeric') {
    control = (
      <div className="relative max-w-xs">
        <input
          id={domId}
          type="number"
          inputMode="decimal"
          min={field.min_value ?? 0}
          max={field.max_value}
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
        id={domId}
        rows={4}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder || 'Escriba su respuesta…'}
        className={`${inputBase} ${borderCls}`}
        {...a11y}
      />
    );
  }

  const isGroup = type === 'boolean' || type === 'singlechoice' || type === 'multichoice';

  return (
    <div>
      {isGroup ? label : label && <label htmlFor={domId}>{label}</label>}
      {field.help_text && <p className="mb-2 text-xs text-iip-muted">{field.help_text}</p>}
      {control}
      {hasError && (
        <p id={errId} role="alert" className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
};
