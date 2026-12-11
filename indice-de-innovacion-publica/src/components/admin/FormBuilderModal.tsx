import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  IIPForm,
  FormLoopReference,
  FormSection,
  FormQuestion,
  FormField,
  FieldDependency,
  QuestionDependency,
  QuestionKind,
  FileTypeInfo,
} from '../../types';
import { coreService } from '../../services/coreService';
import {
  X,
  Loader2,
  Plus,
  Trash2,
  Pencil,
  AlertCircle,
  ChevronUp,
  ChevronDown,
  FileText,
  Check,
  CornerDownRight,
  Repeat,
  Link2,
} from 'lucide-react';
import { FORM_ICONS, FormIcon } from '../common/formIcons';
import {
  DEFAULT_MAX_FILE_SIZE,
  DEFAULT_MAX_FILES,
  LOOP_FIELD_KINDS,
  QUESTION_KINDS,
  TARGET_WEIGHT,
  allQuestions,
  distributeWeightsEvenly,
  formWeight,
  formatWeight,
  getIndicators,
  getVariables,
  isChoiceType,
  parseExtensionsInput,
  kindOf,
  questionDeps,
  questionLoopRefs,
  newChoice,
  newField,
  newComponent,
  newIndicator,
  newQuestion,
  newVariable,
  normalizeCodes,
  numberQuestions,
  questionFields,
  findFormIssue,
  scaleWeightsTo100,
  sourceCandidates,
  type SourceCandidate,
  sectionWeight,
  weightIsComplete,
} from '../../utils/formTree';

interface FormBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (form: IIPForm) => Promise<IIPForm>;
  initialForm?: IIPForm | null;
}

const FileTypesCtx = createContext<FileTypeInfo[]>([]);

const MB = 1024 * 1024;
const formatSize = (bytes: number) => (bytes >= MB ? `${+(bytes / MB).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);
const formatDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'long', timeStyle: 'short' }) : null;

/** Componente (c), y opcionalmente su variable (v) e indicador (i). */
type Selection = { c: number; v: number | null; i: number | null };

const inputCls =
  'w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-900 placeholder-slate-400 focus:outline-hidden focus:border-amber-500 focus:ring-1 focus:ring-amber-500';
const labelCls = 'block text-[11px] font-semibold text-slate-600 mb-1';

const emptyDraft = () => ({
  label: '',
  code: `IIP_${new Date().getFullYear()}_V1`,
  description: '',
  year: new Date().getFullYear(),
  version: '1.0',
  isActive: true,
  sections: [newComponent(1)] as FormSection[],
});

/* ------------------------------------------------------------------ */
/* Pequeños componentes de edición                                     */
/* ------------------------------------------------------------------ */

const IconPicker: React.FC<{ value?: string; onChange: (v: string) => void }> = ({ value, onChange }) => (
  <div className="flex flex-wrap gap-1.5">
    {Object.entries(FORM_ICONS).map(([name, { label, Icon }]) => (
      <button
        key={name}
        type="button"
        title={label}
        onClick={() => onChange(name)}
        className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors ${
          value === name
            ? 'bg-slate-900 border-slate-900 text-amber-400'
            : 'bg-white border-slate-200 text-slate-500 hover:border-slate-400'
        }`}
      >
        <Icon className="w-4 h-4" />
      </button>
    ))}
  </div>
);

/** Nombre, descripción, ayuda e ícono: lo que comparten Componentes, Variables e Indicadores. */
const SectionMeta: React.FC<{
  kindLabel: string;
  section: FormSection;
  onChange: (updates: Partial<FormSection>) => void;
}> = ({ kindLabel, section, onChange }) => (
  <div className="space-y-3">
    <div>
      <label className={labelCls}>Nombre {kindLabel === 'Componente' ? 'del' : 'de la'} {kindLabel.toLowerCase()} *</label>
      <input
        className={inputCls}
        value={section.label}
        maxLength={255}
        onChange={(e) => onChange({ label: e.target.value })}
        placeholder={
          kindLabel === 'Componente'
            ? 'Ej. Gestión de la innovación'
            : kindLabel === 'Variable'
              ? 'Ej. Capacidades institucionales'
              : 'Ej. Marco normativo de innovación'
        }
      />
    </div>
    <div>
      <label className={labelCls}>Descripción</label>
      <textarea
        className={`${inputCls} min-h-[60px]`}
        value={section.description ?? ''}
        onChange={(e) => onChange({ description: e.target.value })}
      />
    </div>
    <div>
      <label className={labelCls}>Texto de ayuda</label>
      <textarea
        className={`${inputCls} min-h-[48px]`}
        value={section.help_text ?? ''}
        onChange={(e) => onChange({ help_text: e.target.value })}
        placeholder="Orientación que verá quien diligencie el formulario"
      />
    </div>
    <div>
      <label className={labelCls}>Ícono</label>
      <IconPicker value={section.icon_name} onChange={(icon_name) => onChange({ icon_name })} />
    </div>
  </div>
);

const ChoicesEditor: React.FC<{
  field: FormField;
  onChange: (updates: Partial<FormField>) => void;
}> = ({ field, onChange }) => {
  const choices = field.choices ?? [];
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-semibold text-slate-600">
        Opciones ({field.field_type_code === 'multichoice' ? 'se puede marcar más de una' : 'se elige una'})
      </div>
      {choices.map((c, idx) => {
        const updateChoice = (patch: Partial<typeof c>) =>
          onChange({ choices: choices.map((x) => (x.id === c.id ? { ...x, ...patch } : x)) });
        const hasText = Boolean(c.text_input);
        return (
          <div key={c.id} className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-slate-400 w-4 text-right">{idx + 1}.</span>
              <input
                className={inputCls}
                value={c.label}
                placeholder={`Opción ${idx + 1}`}
                onChange={(e) => updateChoice({ label: e.target.value })}
              />
              <label
                className="flex items-center gap-1 text-[11px] text-slate-600 shrink-0 cursor-pointer select-none px-1.5 py-1 rounded-lg hover:bg-slate-100"
                title="Permite al usuario escribir texto libre al elegir esta opción"
              >
                <input
                  type="checkbox"
                  checked={hasText}
                  onChange={(e) =>
                    updateChoice({
                      text_input: e.target.checked
                        ? { is_required: false, placeholder: '¿Cuál?' }
                        : null,
                    })
                  }
                  className="accent-amber-500"
                />
                Añadir texto
              </label>
              <button
                type="button"
                disabled={choices.length <= 2}
                onClick={() => onChange({ choices: choices.filter((x) => x.id !== c.id) })}
                className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                title="Quitar opción"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            {hasText && c.text_input && (
              <div className="ml-5.5 p-2 rounded-lg border border-amber-200/80 bg-amber-50/40 flex flex-wrap items-center gap-2">
                <input
                  className={`${inputCls} flex-1 min-w-[160px]`}
                  value={c.text_input.placeholder ?? ''}
                  placeholder="Placeholder (ej. ¿Cuál?)"
                  onChange={(e) =>
                    updateChoice({
                      text_input: { ...c.text_input!, placeholder: e.target.value },
                    })
                  }
                />
                <label className="flex items-center gap-1 text-[11px] font-medium text-slate-700 shrink-0 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(c.text_input.is_required)}
                    onChange={(e) =>
                      updateChoice({
                        text_input: { ...c.text_input!, is_required: e.target.checked },
                      })
                    }
                    className="accent-amber-500"
                  />
                  Obligatorio
                </label>
              </div>
            )}
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => onChange({ choices: [...choices, newChoice(choices.length + 1)] })}
        className="text-[11px] font-semibold text-amber-700 hover:text-amber-900 flex items-center gap-1"
      >
        <Plus className="w-3 h-3" /> Agregar opción
      </button>
    </div>
  );
};

/** Campo `file`: tipos de archivo permitidos, extensiones adicionales, tamaño máximo y cantidad. */
const FileExtras: React.FC<{
  field: FormField;
  onChange: (updates: Partial<FormField>) => void;
}> = ({ field, onChange }) => {
  const fileTypes = useContext(FileTypesCtx);
  const selected = field.allowed_file_types ?? [];
  const [customText, setCustomText] = useState((field.custom_file_extensions ?? []).join(', '));

  useEffect(() => {
    setCustomText((field.custom_file_extensions ?? []).join(', '));
  }, [field.id]);

  const categories = [...new Set(fileTypes.map((t) => t.category))];

  const toggle = (code: string) => {
    const next = selected.includes(code) ? selected.filter((c) => c !== code) : [...selected, code];
    onChange({
      allowed_file_types: next,
    });
  };

  return (
    <div className="space-y-2">
      <div className="text-[11px] font-semibold text-slate-600">Tipos de archivo permitidos *</div>
      {fileTypes.length === 0 && <p className="text-[11px] text-slate-500">Cargando tipos de archivo…</p>}
      {categories.map((cat) => (
        <div key={cat} className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] uppercase tracking-wider text-slate-400 w-24 shrink-0 truncate">{cat}</span>
          {fileTypes
            .filter((t) => t.category === cat)
            .map((t) => (
              <label
                key={t.code}
                title={`${t.mime_type} · máx. ${formatSize(t.max_size)}`}
                className={`px-2 py-1 rounded-lg border text-[11px] cursor-pointer select-none ${
                  selected.includes(t.code)
                    ? 'bg-slate-900 border-slate-900 text-amber-300'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-400'
                }`}
              >
                <input type="checkbox" className="hidden" checked={selected.includes(t.code)} onChange={() => toggle(t.code)} />
                {t.extension}
              </label>
            ))}
        </div>
      ))}
      <div>
        <label className={labelCls}>Otras extensiones (separadas por coma, indicando el .xxx)</label>
        <input
          type="text"
          placeholder="Ej: .csv, .sav, .geojson"
          className={inputCls}
          value={customText}
          onChange={(e) => {
            const raw = e.target.value;
            setCustomText(raw);
            onChange({ custom_file_extensions: parseExtensionsInput(raw) });
          }}
          onBlur={() => {
            const parsed = parseExtensionsInput(customText);
            setCustomText(parsed.join(', '));
            onChange({ custom_file_extensions: parsed });
          }}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={labelCls}>Tamaño máximo (MB) *</label>
          <input
            type="number"
            min={0.1}
            step={0.5}
            className={`${inputCls} !w-32`}
            value={field.max_file_size ? +(field.max_file_size / MB).toFixed(2) : ''}
            onChange={(e) => {
              const bytes = Math.round(Number(e.target.value) * MB);
              onChange({ max_file_size: bytes > 0 ? bytes : 0 });
            }}
          />
        </div>
        <div>
          <label className={labelCls}>Cantidad máx. archivos *</label>
          <input
            type="number"
            min={1}
            max={50}
            step={1}
            className={`${inputCls} !w-32`}
            value={field.max_files ?? DEFAULT_MAX_FILES}
            onChange={(e) => {
              const raw = Math.floor(Number(e.target.value));
              onChange({ max_files: Number.isFinite(raw) ? Math.min(50, Math.max(1, raw)) : 1 });
            }}
          />
        </div>
      </div>
    </div>
  );
};

const isLocalDepCandidate = (f: FormField) =>
  f.field_type_code === 'boolean' || f.field_type_code === 'singlechoice' || f.field_type_code === 'multichoice';

const wouldCreateLocalFieldCycle = (targetId: string, candidateParentId: string, allFields: FormField[]): boolean => {
  if (targetId === candidateParentId) return true;
  const byId = new Map(allFields.map((x) => [x.id, x]));
  const seen = new Set<string>();
  const stack = [candidateParentId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === targetId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const node = byId.get(cur);
    for (const d of node?.dependencies ?? []) {
      stack.push(d.field_id);
    }
  }
  return false;
};

/** Dependencias de visibilidad locales entre subcampos de una misma pregunta bucle. */
const LoopFieldDependencies: React.FC<{
  field: FormField;
  siblingFields: FormField[];
  onChange: (updates: Partial<FormField>) => void;
  pickerOpen: boolean;
  onClosePicker: () => void;
  onOpenNewPicker: () => void;
}> = ({ field, siblingFields, onChange, pickerOpen, onClosePicker, onOpenNewPicker }) => {
  const deps = field.dependencies ?? [];
  const depMode = field.dependency_mode ?? 'AND';
  const eligibleParents = siblingFields.filter(
    (other) =>
      other.id !== field.id &&
      isLocalDepCandidate(other) &&
      !wouldCreateLocalFieldCycle(field.id, other.id, siblingFields)
  );

  const [picker, setPicker] = useState<{
    editIdx: number | null;
    parentId: string;
    value: boolean | string;
    err: string | null;
  } | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    if (picker) return;
    const first = eligibleParents[0];
    if (!first) {
      onClosePicker();
      return;
    }
    setPicker({
      editIdx: null,
      parentId: first.id,
      value: first.field_type_code === 'boolean' ? true : (first.choices?.[0]?.code ?? ''),
      err: null,
    });
  }, [pickerOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  if (deps.length === 0 && !picker) return null;

  const parentById = new Map(siblingFields.map((x) => [x.id, x]));

  const openPicker = (editIdx: number | null) => {
    if (editIdx !== null && deps[editIdx]) {
      const existing = deps[editIdx];
      const val = Array.isArray(existing.value) ? (existing.value[0] ?? '') : existing.value;
      setPicker({ editIdx, parentId: existing.field_id, value: val, err: null });
      return;
    }
    onOpenNewPicker();
    const first = eligibleParents[0];
    if (!first) return;
    setPicker({
      editIdx: null,
      parentId: first.id,
      value: first.field_type_code === 'boolean' ? true : (first.choices?.[0]?.code ?? ''),
      err: null,
    });
  };

  const closePicker = () => {
    setPicker(null);
    onClosePicker();
  };

  const commitPicker = () => {
    if (!picker) return;
    const pf = parentById.get(picker.parentId);
    if (!pf) return;
    const others = deps.filter((_, idx) => idx !== picker.editIdx);
    const valKey = String(picker.value);
    if (others.some((d) => d.field_id === pf.id && String(d.value) === valKey)) {
      setPicker({ ...picker, err: 'Ya existe una regla idéntica para ese campo y valor.' });
      return;
    }
    if (
      (pf.field_type_code === 'boolean' || (pf.field_type_code === 'singlechoice' && depMode === 'AND')) &&
      others.some((d) => d.field_id === pf.id)
    ) {
      setPicker({
        ...picker,
        err: `En modo ${depMode}, no puedes agregar dos condiciones distintas sobre el mismo campo ${pf.field_type_code === 'boolean' ? 'Sí/No' : 'de selección única'}.`,
      });
      return;
    }
    const nextDep: FieldDependency = {
      field_id: pf.id,
      operator_code: pf.field_type_code === 'multichoice' ? 'any_in' : 'eq',
      value: picker.value,
    };
    const nextDeps = [...deps];
    if (picker.editIdx !== null) nextDeps[picker.editIdx] = nextDep;
    else nextDeps.push(nextDep);
    onChange({ dependencies: nextDeps, dependency_mode: depMode });
    closePicker();
  };

  const removeAt = (idx: number) => {
    onChange({ dependencies: deps.filter((_, i) => i !== idx) });
  };

  return (
    <div className="p-2.5 rounded-xl bg-white border border-amber-200 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] font-bold text-amber-800">
          <CornerDownRight className="w-3.5 h-3.5" /> Condiciones de visibilidad
          {deps.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 font-mono text-[10px]">
              {deps.length} regla(s)
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {deps.length >= 2 && (
            <select
              className={`${inputCls} !w-auto !py-1 text-[11px] font-semibold`}
              value={depMode}
              onChange={(e) => onChange({ dependency_mode: e.target.value as 'AND' | 'OR' })}
            >
              <option value="AND">Cumplir todas (AND)</option>
              <option value="OR">Cumplir cualquiera (OR)</option>
            </select>
          )}
          {eligibleParents.length > 0 && !picker && (
            <button
              type="button"
              onClick={() => openPicker(null)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 text-[11px] font-bold"
            >
              <Plus className="w-3.5 h-3.5" /> Añadir dependencia
            </button>
          )}
        </div>
      </div>

      {deps.length > 0 && (
        <div className="space-y-1.5">
          {deps.map((d, di) => {
            const pf = parentById.get(d.field_id);
            const valLabel =
              pf?.field_type_code === 'boolean'
                ? d.value
                  ? 'Sí'
                  : 'No'
                : (pf?.choices?.find((c) => c.code === String(d.value) || c.id === String(d.value))?.label ??
                  String(d.value));
            return (
              <div
                key={`${d.field_id}-${di}`}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-[11px]"
              >
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  {di > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-mono font-bold text-[10px]">
                      {depMode}
                    </span>
                  )}
                  <span className="font-semibold text-slate-800 truncate max-w-[14rem]">
                    {pf?.label || pf?.code || 'Campo'}
                  </span>
                  <span className="text-slate-500">es</span>
                  <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-semibold text-slate-800">
                    {valLabel}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openPicker(di)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 font-semibold"
                  >
                    <Pencil className="w-3 h-3" /> Editar
                  </button>
                  <button
                    type="button"
                    onClick={() => removeAt(di)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 font-semibold"
                  >
                    <Trash2 className="w-3 h-3" /> Quitar
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {picker && (() => {
        const selPf = parentById.get(picker.parentId) ?? eligibleParents[0];
        const choices = selPf?.choices ?? [];
        return (
          <div className="p-2.5 rounded-lg border border-dashed border-amber-400 bg-amber-50/40 space-y-2 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800">
                {picker.editIdx !== null ? 'Editar dependencia' : 'Nueva regla de dependencia'}
              </span>
              <button type="button" onClick={closePicker} className="text-slate-500 hover:underline">
                Cancelar
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>1. Campo del bucle</label>
                <select
                  className={inputCls}
                  value={selPf?.id ?? ''}
                  onChange={(e) => {
                    const nextPf = parentById.get(e.target.value);
                    if (!nextPf) return;
                    setPicker({
                      ...picker,
                      parentId: nextPf.id,
                      value: nextPf.field_type_code === 'boolean' ? true : (nextPf.choices?.[0]?.code ?? ''),
                      err: null,
                    });
                  }}
                >
                  {eligibleParents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label || p.code}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>2. Respuesta esperada</label>
                {selPf?.field_type_code === 'boolean' ? (
                  <select
                    className={inputCls}
                    value={picker.value ? 'true' : 'false'}
                    onChange={(e) => setPicker({ ...picker, value: e.target.value === 'true', err: null })}
                  >
                    <option value="true">Sí</option>
                    <option value="false">No</option>
                  </select>
                ) : (
                  <select
                    className={inputCls}
                    value={String(picker.value)}
                    onChange={(e) => setPicker({ ...picker, value: e.target.value, err: null })}
                  >
                    {choices.map((c) => (
                      <option key={c.id} value={c.code}>
                        {c.label || c.code}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            {picker.err && <p className="text-[11px] font-semibold text-rose-700">{picker.err}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closePicker}
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={commitPicker}
                className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold hover:bg-amber-400"
              >
                {picker.editIdx !== null ? 'Guardar cambios' : 'Agregar regla'}
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

/** Opciones, unidad y rango propios del tipo de campo. */
const FieldTypeExtras: React.FC<{
  field: FormField;
  onChange: (updates: Partial<FormField>) => void;
}> = ({ field, onChange }) => {
  if (field.field_type_code === 'file') return <FileExtras field={field} onChange={onChange} />;
  if (isChoiceType(field.field_type_code))
    return (
      <div className="space-y-2">
        {field.field_type_code === 'multichoice' && (
          <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <label className="text-[11px] font-semibold text-slate-700">
              Máx. opciones seleccionables (opcional):
            </label>
            <input
              type="number"
              min={1}
              max={100}
              className={`${inputCls} !w-24`}
              placeholder="Sin límite"
              value={field.max_choices ?? ''}
              onChange={(e) => {
                const raw = e.target.value;
                onChange({ max_choices: raw === '' ? null : Math.max(1, Math.floor(Number(raw))) });
              }}
            />
          </div>
        )}
        <ChoicesEditor field={field} onChange={onChange} />
      </div>
    );
  if (field.field_type_code === 'numeric')
    return (
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className={labelCls}>Unidad *</label>
          <input
            className={inputCls}
            value={field.unit ?? ''}
            onChange={(e) => onChange({ unit: e.target.value || undefined })}
            placeholder="Ej. personas"
          />
        </div>
        <div>
          <label className={labelCls}>Mínimo</label>
          <input
            type="number"
            className={inputCls}
            value={field.min_value ?? ''}
            onChange={(e) => onChange({ min_value: e.target.value === '' ? undefined : Number(e.target.value) })}
          />
        </div>
        <div>
          <label className={labelCls}>Máximo</label>
          <input
            type="number"
            className={inputCls}
            value={field.max_value ?? ''}
            onChange={(e) => onChange({ max_value: e.target.value === '' ? undefined : Number(e.target.value) })}
          />
        </div>
      </div>
    );
  return null;
};

/* ------------------------------------------------------------------ */
/* Editor de una pregunta                                              */
/* ------------------------------------------------------------------ */

const QuestionEditor: React.FC<{
  highlighted?: boolean;
  form: IIPForm;
  question: FormQuestion;
  number: string;
  siblings: FormQuestion[];
  index: number;
  total: number;
  sources: SourceCandidate[];
  onChange: (q: FormQuestion) => void;
  onMove: (dir: 'up' | 'down') => void;
  onRemove: () => void;
}> = ({ highlighted, form, question, number, siblings, index, total, sources, onChange, onMove, onRemove }) => {
  const kind = kindOf(question);
  const fields = questionFields(question);
  const isLoop = kind === 'loop';

  // Preguntas Sí/No anteriores: candidatas a "padre" por defecto al crear un bucle.
  const parents = siblings.slice(0, index).filter((p) => kindOf(p) === 'boolean');
  const formQuestions = useMemo(() => allQuestions(form), [form]);
  const questionById = useMemo(() => new Map(formQuestions.map((x) => [x.id, x])), [formQuestions]);
  const questionPath = useMemo(() => {
    const map = new Map<string, string>();
    form.sections.forEach((c, ci) =>
      getVariables(c).forEach((v, vi) =>
        getIndicators(v).forEach((ind, ii) =>
          (ind.questions ?? []).forEach((item) => {
            map.set(item.id, `C${ci + 1} › V${vi + 1} › I${ii + 1}`);
          })
        )
      )
    );
    return map;
  }, [form]);

  const deps = questionDeps(question);
  const depMode = question.dependency_mode ?? 'AND';
  const [depPicker, setDepPicker] = useState<{
    editIdx: number | null;
    compIdx: number;
    varIdx: number;
    indIdx: number;
    qId: string;
    value: boolean | string;
  } | null>(null);

  const [depError, setDepError] = useState<string | null>(null);

  const depDependsOnQuestion = (startId: string, visiting = new Set<string>()): boolean => {
    if (startId === question.id) return true;
    if (visiting.has(startId)) return false;
    visiting.add(startId);
    const node = questionById.get(startId);
    if (!node) return false;
    for (const d of questionDeps(node)) {
      if (depDependsOnQuestion(d.question_id, visiting)) return true;
    }
    return false;
  };

  const isDepCandidate = (item: FormQuestion) => {
    if (item.id === question.id) return false;
    const k = kindOf(item);
    if (k !== 'boolean' && k !== 'single_choice' && k !== 'multi_choice') return false;
    return !depDependsOnQuestion(item.id);
  };

  const validateDepCandidate = (
    rule: { question_id: string; value: boolean | string },
    mode: 'AND' | 'OR',
    editIdx: number | null
  ): string | null => {
    if (depDependsOnQuestion(rule.question_id)) {
      return 'Esta dependencia formaría un ciclo (la pregunta origen ya depende de esta).';
    }
    const pq = questionById.get(rule.question_id);
    const pk = pq ? kindOf(pq) : 'boolean';
    const others = deps.filter((_, idx) => idx !== editIdx);
    const sameQ = others.filter((d) => d.question_id === rule.question_id);
    if (pk === 'boolean' && sameQ.length > 0) {
      return 'Una pregunta Sí/No solo puede usarse una vez en las dependencias de esta pregunta.';
    }
    if (pk === 'single_choice' && mode === 'AND' && sameQ.length > 0) {
      return 'En modo AND no puede exigir dos opciones distintas de la misma pregunta de selección única (use OR si desea cualquiera de ellas).';
    }
    if (sameQ.some((d) => String(d.value) === String(rule.value))) {
      return 'Ya existe una regla idéntica para esa pregunta y valor.';
    }
    return null;
  };

  const hasMoreValidDeps = useMemo(() => {
    return formQuestions.some((item) => {
      if (!isDepCandidate(item)) return false;
      const pk = kindOf(item);
      if (pk === 'boolean') return !deps.some((d) => d.question_id === item.id);
      const choices = questionFields(item)[0]?.choices ?? [];
      if (pk === 'single_choice' && depMode === 'AND' && deps.some((d) => d.question_id === item.id)) {
        return false;
      }
      return choices.some((ch) => !deps.some((d) => d.question_id === item.id && String(d.value) === ch.code));
    });
  }, [formQuestions, deps, depMode, question.id]);

  const openDepPicker = (editIdx: number | null) => {
    if (editIdx !== null && deps[editIdx]) {
      const targetDep = deps[editIdx];
      let cIdx = 0;
      let vIdx = 0;
      let iIdx = 0;
      form.sections.forEach((c, ci) =>
        getVariables(c).forEach((v, vi) =>
          getIndicators(v).forEach((ind, ii) => {
            if ((ind.questions ?? []).some((x) => x.id === targetDep.question_id)) {
              cIdx = ci;
              vIdx = vi;
              iIdx = ii;
            }
          })
        )
      );
      setDepPicker({
        editIdx,
        compIdx: cIdx,
        varIdx: vIdx,
        indIdx: iIdx,
        qId: targetDep.question_id,
        value: Array.isArray(targetDep.value) ? (targetDep.value[0] ?? '') : targetDep.value,
      });
      return;
    }
    const firstValid = formQuestions.find(isDepCandidate);
    if (!firstValid) return;
    let cIdx = 0;
    let vIdx = 0;
    let iIdx = 0;
    form.sections.forEach((c, ci) =>
      getVariables(c).forEach((v, vi) =>
        getIndicators(v).forEach((ind, ii) => {
          if ((ind.questions ?? []).some((x) => x.id === firstValid.id)) {
            cIdx = ci;
            vIdx = vi;
            iIdx = ii;
          }
        })
      )
    );
    const fk = kindOf(firstValid);
    const f0 = questionFields(firstValid)[0];
    const defaultVal: boolean | string =
      fk === 'boolean' ? true : (f0?.choices?.[0]?.code ?? '');
    setDepError(null);
    setDepPicker({ editIdx: null, compIdx: cIdx, varIdx: vIdx, indIdx: iIdx, qId: firstValid.id, value: defaultVal });
  };

  const saveDepPicker = () => {
    if (!depPicker || !depPicker.qId) return;
    const err = validateDepCandidate({ question_id: depPicker.qId, value: depPicker.value }, depMode, depPicker.editIdx);
    if (err) {
      setDepError(err);
      return;
    }
    setDepError(null);
    const parentQ = questionById.get(depPicker.qId);
    const pField = parentQ ? questionFields(parentQ)[0] : undefined;
    const nextRule: QuestionDependency = {
      question_id: depPicker.qId,
      field_id: pField?.id ?? null,
      operator_code: 'eq',
      value: depPicker.value,
    };
    const nextDeps = [...deps];
    if (depPicker.editIdx !== null) nextDeps[depPicker.editIdx] = nextRule;
    else nextDeps.push(nextRule);
    onChange({
      ...question,
      dependencies: nextDeps,
      depends_on: nextDeps[0] ?? null,
    });
    setDepPicker(null);
  };

  const removeDep = (idx: number) => {
    const nextDeps = deps.filter((_, i) => i !== idx);
    onChange({
      ...question,
      dependencies: nextDeps,
      depends_on: nextDeps[0] ?? null,
    });
  };

  const loopRefs = questionLoopRefs(question);
  const [openFieldDepId, setOpenFieldDepId] = useState<string | null>(null);
  const [loopPicker, setLoopPicker] = useState<{
    editIdx: number | null;
    sourceId: string;
    condFieldId: string;
    condChoiceId: string;
    condValue: string;
  } | null>(null);

  const openLoopPicker = (editIdx: number | null) => {
    const takenIds = new Set(
      loopRefs.filter((_, idx) => idx !== editIdx).map((r) => r.source_question_id)
    );
    const avail = sources.filter((s) => !takenIds.has(s.id));
    if (editIdx !== null && loopRefs[editIdx]) {
      const r = loopRefs[editIdx];
      setLoopPicker({
        editIdx,
        sourceId: r.source_question_id,
        condFieldId: r.condition_field_id ?? '',
        condChoiceId: r.condition_choice_id ?? '',
        condValue: r.condition_value ?? '',
      });
      return;
    }
    if (avail.length === 0) return;
    setLoopPicker({
      editIdx: null,
      sourceId: avail[0].id,
      condFieldId: '',
      condChoiceId: '',
      condValue: '',
    });
  };

  const saveLoopPicker = () => {
    if (!loopPicker || !loopPicker.sourceId) return;
    if (!sources.some((s) => s.id === loopPicker.sourceId)) {
      setLoopPicker(null);
      return;
    }
    const srcQ = questionById.get(loopPicker.sourceId);
    const condField = srcQ
      ? questionFields(srcQ).find((f) => f.id === loopPicker.condFieldId)
      : undefined;
    const condChoice = condField?.choices?.find((c) => c.id === loopPicker.condChoiceId);
    const nextRef: FormLoopReference = {
      source_question_id: loopPicker.sourceId,
      display_order: loopPicker.editIdx ?? loopRefs.length,
      condition_field_id: condField?.id ?? null,
      condition_choice_id: condChoice?.id ?? null,
      condition_value: condField
        ? condChoice?.code ?? (loopPicker.condValue || (condField.field_type_code === 'boolean' ? 'true' : null))
        : null,
    };
    const nextRefs = [...loopRefs];
    if (loopPicker.editIdx !== null) nextRefs[loopPicker.editIdx] = nextRef;
    else nextRefs.push(nextRef);
    onChange({
      ...question,
      loop_references: nextRefs,
      source_question_id: nextRefs[0]?.source_question_id ?? null,
    });
    setLoopPicker(null);
  };

  const removeLoopRef = (idx: number) => {
    const nextRefs = loopRefs.filter((_, i) => i !== idx).map((r, i) => ({ ...r, display_order: i }));
    onChange({
      ...question,
      loop_references: nextRefs,
      source_question_id: nextRefs[0]?.source_question_id ?? null,
    });
  };

  const setFields = (next: FormField[]) =>
    onChange({
      ...question,
      card_template: {
        ...question.card_template,
        field_groups: [{ ...question.card_template.field_groups[0], fields: next }],
      },
    });

  const updateField = (fid: string, updates: Partial<FormField>) =>
    setFields(fields.map((f) => (f.id === fid ? { ...f, ...updates } : f)));

  const changeKind = (next: QuestionKind) => {
    if (next === kind) return;
    const fresh = newQuestion(next, index + 1);
    onChange({
      ...fresh,
      id: question.id,
      code: question.code,
      label: question.label,
      help_text: question.help_text,
      weight: question.weight,
      grading_guide: question.grading_guide,
      is_required: question.is_required,
      depends_on: question.depends_on ?? null,
      dependencies: question.dependencies ?? [],
      dependency_mode: question.dependency_mode ?? 'AND',
      source_question_id: next === 'loop' ? (question.source_question_id ?? null) : null,
      loop_references: next === 'loop' ? (question.loop_references ?? []) : [],
    });
  };

  // Para una pregunta simple, el enunciado es también el texto del campo.
  const setLabel = (label: string) => {
    if (isLoop) return onChange({ ...question, label });
    onChange({
      ...question,
      label,
      card_template: {
        ...question.card_template,
        field_groups: [
          {
            ...question.card_template.field_groups[0],
            fields: fields.map((f, i) => (i === 0 ? { ...f, label } : f)),
          },
        ],
      },
    });
  };

  return (
    <div id={`q-${question.id}`} className={`rounded-2xl border p-4 space-y-3 ${highlighted ? 'ring-2 ring-rose-500 ' : ''}${isLoop ? 'bg-amber-50/40 border-amber-200 ml-4 sm:ml-8' : 'bg-white border-slate-200'}`}>
      <div className="flex items-start gap-3">
        <div
          className={`min-w-9 h-9 px-2 rounded-xl flex items-center justify-center text-xs font-black shrink-0 ${
            isLoop ? 'bg-amber-500 text-slate-950' : 'bg-slate-900 text-amber-400'
          }`}
        >
          {number}
        </div>
        <div className="flex-1 min-w-0 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
            <div>
              <label className={labelCls}>Enunciado de la pregunta *</label>
              <textarea
                className={`${inputCls} min-h-[56px]`}
                value={question.label}
                maxLength={255}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={
                  isLoop
                    ? 'Ej. ¿Qué actos administrativos existen o existieron? Ingrese cada uno y sus detalles'
                    : 'Escriba la pregunta tal como la verá la entidad'
                }
              />
            </div>
            <div className="sm:w-52">
              <label className={labelCls}>Tipo de pregunta</label>
              <select className={inputCls} value={kind} onChange={(e) => changeKind(e.target.value as QuestionKind)}>
                {QUESTION_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
              <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-600">
                <input
                  type="checkbox"
                  checked={question.is_required ?? true}
                  onChange={(e) => onChange({ ...question, is_required: e.target.checked })}
                />
                Obligatoria
              </label>
            </div>
          </div>

          <div>
            <label className={labelCls}>Texto de ayuda</label>
            <input
              className={inputCls}
              value={question.help_text ?? ''}
              onChange={(e) => onChange({ ...question, help_text: e.target.value })}
              placeholder="Opcional"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[9rem_1fr] gap-3 p-3 rounded-xl bg-emerald-50/50 border border-emerald-200">
            <div>
              <label className={labelCls}>Peso (de {TARGET_WEIGHT}) *</label>
              <input
                type="number"
                min={0}
                max={TARGET_WEIGHT}
                step={0.01}
                className={`${inputCls} font-mono`}
                value={question.weight ?? 0}
                onChange={(e) => onChange({ ...question, weight: e.target.value === '' ? 0 : Number(e.target.value) })}
              />
            </div>
            <div>
              <label className={labelCls}>Guía de calificación</label>
              <textarea
                className={`${inputCls} min-h-[48px]`}
                maxLength={4096}
                value={question.grading_guide ?? ''}
                onChange={(e) => onChange({ ...question, grading_guide: e.target.value })}
                placeholder="Qué debe verificar quien califique para dar el puntaje de esta pregunta"
              />
            </div>
          </div>

          {!isLoop && kind !== 'share_info' && <FieldTypeExtras field={fields[0]} onChange={(u) => updateField(fields[0].id, u)} />}

          {kind === 'share_info' && fields[1] && (
            <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50/50 p-3">
              <p className="text-[11px] font-bold text-sky-900">
                Respuesta Sí / No + soporte obligatorio. Configure los documentos que se aceptan como soporte:
              </p>
              <FieldTypeExtras field={fields[1]} onChange={(u) => updateField(fields[1].id, { ...u, is_required: true })} />
            </div>
          )}

          {/* Condiciones de visibilidad (Dependencias múltiples y extensibles) */}
          {(deps.length > 0 || hasMoreValidDeps) && (
          <div className="p-3 rounded-xl bg-white border border-amber-200 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-bold text-amber-800">
                <CornerDownRight className="w-3.5 h-3.5" /> Condiciones de visibilidad
                {deps.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 font-mono text-[10px]">
                    {deps.length} regla(s)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {deps.length >= 2 && (
                  <select
                    className={`${inputCls} !w-auto !py-1 text-[11px] font-semibold`}
                    value={depMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as 'AND' | 'OR';
                      setDepError(null);
                      onChange({ ...question, dependency_mode: nextMode });
                    }}
                  >
                    <option value="AND">Cumplir todas (AND)</option>
                    <option value="OR">Cumplir cualquiera (OR)</option>
                  </select>
                )}
                {hasMoreValidDeps && (
                  <button
                    type="button"
                    onClick={() => openDepPicker(null)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 text-[11px] font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" /> Añadir dependencia
                  </button>
                )}
              </div>
            </div>
            {depError && (
              <p className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {depError}
              </p>
            )}

            {deps.length > 0 && (
              <div className="space-y-1.5">
                {deps.map((d, di) => {
                  const pq = questionById.get(d.question_id);
                  const pk = pq ? kindOf(pq) : 'boolean';
                  const pField = pq ? questionFields(pq)[0] : undefined;
                  const valLabel =
                    pk === 'boolean'
                      ? d.value === false
                        ? 'No'
                        : 'Sí'
                      : (pField?.choices?.find((c) => c.code === d.value || c.id === d.value)?.label ?? String(d.value));
                  return (
                    <div
                      key={`${d.question_id}-${di}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        {di > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-mono font-bold text-[10px]">
                            {depMode}
                          </span>
                        )}
                        <span className="text-slate-500">[{questionPath.get(d.question_id) ?? 'Formulario'}]</span>
                        <span className="font-semibold text-slate-800 truncate max-w-[18rem]">
                          {pq?.label || 'Pregunta'}
                        </span>
                        <span className="text-slate-500">
                          {pk === 'boolean' ? 'es' : pk === 'single_choice' ? 'opción =' : 'incluye'}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-200 font-semibold text-slate-900">
                          {valLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openDepPicker(di)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-white text-slate-700 hover:border-slate-400 font-semibold"
                        >
                          <Pencil className="w-3 h-3" /> Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => removeDep(di)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 font-semibold"
                        >
                          <Trash2 className="w-3 h-3" /> Quitar
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {depPicker && (() => {
              const cList = form.sections;
              const comp = cList[depPicker.compIdx] ?? cList[0];
              const vList = comp ? getVariables(comp) : [];
              const vari = vList[depPicker.varIdx] ?? vList[0];
              const iList = vari ? getIndicators(vari) : [];
              const ind = iList[depPicker.indIdx] ?? iList[0];
              const qList = (ind?.questions ?? []).filter(isDepCandidate);
              const selQ = questionById.get(depPicker.qId) ?? qList[0];
              const selKind = selQ ? kindOf(selQ) : 'boolean';
              const selField = selQ ? questionFields(selQ)[0] : undefined;
              const selChoices = selField?.choices ?? [];

              return (
                <div className="p-3 rounded-lg border border-dashed border-amber-400 bg-amber-50/40 space-y-2.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800">
                      {depPicker.editIdx !== null ? 'Editar dependencia' : 'Nueva regla de dependencia'}
                    </span>
                    <button type="button" onClick={() => setDepPicker(null)} className="text-slate-500 hover:underline">
                      Cancelar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                    <div>
                      <label className={labelCls}>1. Componente</label>
                      <select
                        className={inputCls}
                        value={depPicker.compIdx}
                        onChange={(e) => {
                          const ci = Number(e.target.value);
                          const nextV = getVariables(cList[ci] ?? cList[0])[0];
                          const nextI = nextV ? getIndicators(nextV)[0] : undefined;
                          const nextQ = (nextI?.questions ?? []).find(isDepCandidate);
                          const nk = nextQ ? kindOf(nextQ) : 'boolean';
                          const nf = nextQ ? questionFields(nextQ)[0] : undefined;
                          setDepPicker({
                            ...depPicker,
                            compIdx: ci,
                            varIdx: 0,
                            indIdx: 0,
                            qId: nextQ?.id ?? '',
                            value: nk === 'boolean' ? true : (nf?.choices?.[0]?.code ?? ''),
                          });
                        }}
                      >
                        {cList.map((c, ci) => (
                          <option key={c.id} value={ci}>
                            {c.label || `Componente ${ci + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>2. Variable</label>
                      <select
                        className={inputCls}
                        value={depPicker.varIdx}
                        onChange={(e) => {
                          const vi = Number(e.target.value);
                          const nextI = getIndicators(vList[vi] ?? vList[0])[0];
                          const nextQ = (nextI?.questions ?? []).find(isDepCandidate);
                          const nk = nextQ ? kindOf(nextQ) : 'boolean';
                          const nf = nextQ ? questionFields(nextQ)[0] : undefined;
                          setDepPicker({
                            ...depPicker,
                            varIdx: vi,
                            indIdx: 0,
                            qId: nextQ?.id ?? '',
                            value: nk === 'boolean' ? true : (nf?.choices?.[0]?.code ?? ''),
                          });
                        }}
                      >
                        {vList.map((v, vi) => (
                          <option key={v.id} value={vi}>
                            {v.label || `Variable ${vi + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>3. Indicador</label>
                      <select
                        className={inputCls}
                        value={depPicker.indIdx}
                        onChange={(e) => {
                          const ii = Number(e.target.value);
                          const nextQ = (iList[ii]?.questions ?? []).find(isDepCandidate);
                          const nk = nextQ ? kindOf(nextQ) : 'boolean';
                          const nf = nextQ ? questionFields(nextQ)[0] : undefined;
                          setDepPicker({
                            ...depPicker,
                            indIdx: ii,
                            qId: nextQ?.id ?? '',
                            value: nk === 'boolean' ? true : (nf?.choices?.[0]?.code ?? ''),
                          });
                        }}
                      >
                        {iList.map((x, ii) => (
                          <option key={x.id} value={ii}>
                            {x.label || `Indicador ${ii + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>4. Pregunta origen</label>
                      <select
                        className={inputCls}
                        value={selQ?.id ?? ''}
                        onChange={(e) => {
                          const nq = questionById.get(e.target.value);
                          const nk = nq ? kindOf(nq) : 'boolean';
                          const nf = nq ? questionFields(nq)[0] : undefined;
                          setDepPicker({
                            ...depPicker,
                            qId: e.target.value,
                            value: nk === 'boolean' ? true : (nf?.choices?.[0]?.code ?? ''),
                          });
                        }}
                      >
                        {qList.length === 0 ? (
                          <option value="">— Sin preguntas compatibles —</option>
                        ) : (
                          qList.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label.slice(0, 50) || 'Sin enunciado'}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>
                  {selQ && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-700">
                          {selKind === 'boolean'
                            ? 'Es igual a:'
                            : selKind === 'single_choice'
                              ? 'Opción seleccionada es:'
                              : 'Opción marcada incluye:'}
                        </span>
                        {selKind === 'boolean' ? (
                          <select
                            className={`${inputCls} !w-auto`}
                            value={depPicker.value === false ? 'no' : 'si'}
                            onChange={(e) => setDepPicker({ ...depPicker, value: e.target.value === 'si' })}
                          >
                            <option value="si">Sí</option>
                            <option value="no">No</option>
                          </select>
                        ) : (
                          <select
                            className={`${inputCls} !w-auto`}
                            value={String(depPicker.value)}
                            onChange={(e) => setDepPicker({ ...depPicker, value: e.target.value })}
                          >
                            {selChoices.map((ch) => (
                              <option key={ch.id} value={ch.code}>
                                {ch.label || ch.code}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={!selQ || (selKind !== 'boolean' && selChoices.length === 0)}
                        onClick={saveDepPicker}
                        className="px-3 py-1 rounded-lg bg-slate-900 text-amber-400 hover:bg-slate-800 font-bold disabled:opacity-40"
                      >
                        Guardar regla
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
          )}

          {isLoop && (
            <div className="space-y-3">

              {(loopRefs.length > 0 || sources.length > 0) && (
              <div className="p-3 rounded-xl bg-white border border-sky-200 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[11px] font-bold text-sky-800">
                    <Link2 className="w-3.5 h-3.5" /> Tarjetas vinculadas a otras preguntas bucle
                    {loopRefs.length > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-900 font-mono text-[10px]">
                        {loopRefs.length} bucle(s)
                      </span>
                    )}
                  </div>
                  {sources.length > loopRefs.length && (
                    <button
                      type="button"
                      onClick={() => openLoopPicker(null)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600 text-white hover:bg-sky-700 text-[11px] font-bold"
                    >
                      <Plus className="w-3.5 h-3.5" /> Añadir bucle de referencia
                    </button>
                  )}
                </div>

                {loopRefs.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] text-slate-500">
                      Las tarjetas se crean automáticamente como unión de los bucles seleccionados. Si se elimina una tarjeta origen, se eliminan sus tarjetas vinculadas.
                    </p>
                    {loopRefs.map((ref, ri) => {
                      const srcQ = questionById.get(ref.source_question_id);
                      const condF =
                        srcQ && ref.condition_field_id
                          ? questionFields(srcQ).find((f) => f.id === ref.condition_field_id)
                          : undefined;
                      const condCh =
                        condF && ref.condition_choice_id
                          ? condF.choices?.find((c) => c.id === ref.condition_choice_id)
                          : undefined;
                      const condLabel = condF
                        ? `${condF.label} = ${condCh?.label ?? (ref.condition_value === 'true' ? 'Sí' : ref.condition_value === 'false' ? 'No' : ref.condition_value ?? '')}`
                        : null;
                      return (
                        <div
                          key={ref.source_question_id}
                          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50/40 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 font-mono font-bold text-[10px]">
                              #{ri + 1}
                            </span>
                            <span className="font-semibold text-slate-800 truncate max-w-[20rem]">
                              {srcQ?.label || 'Bucle origen'}
                            </span>
                            <span className="text-slate-500">({questionPath.get(ref.source_question_id) ?? ''})</span>
                            {condLabel && (
                              <span className="px-2 py-0.5 rounded-full bg-white border border-sky-300 text-sky-900 font-semibold">
                                Filtro: {condLabel}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openLoopPicker(ri)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-white text-slate-700 hover:border-slate-400 font-semibold"
                            >
                              <Pencil className="w-3 h-3" /> Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => removeLoopRef(ri)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 font-semibold"
                            >
                              <Trash2 className="w-3 h-3" /> Quitar
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {loopPicker && (() => {
                  const taken = new Set(
                    loopRefs.filter((_, idx) => idx !== loopPicker.editIdx).map((r) => r.source_question_id)
                  );
                  const avail = sources.filter((s) => !taken.has(s.id));
                  const selSrc = questionById.get(loopPicker.sourceId);
                  const filterableFields = selSrc
                    ? questionFields(selSrc).filter(
                        (f) => f.field_type_code === 'singlechoice' || f.field_type_code === 'boolean'
                      )
                    : [];
                  const selCondField = filterableFields.find((f) => f.id === loopPicker.condFieldId);

                  return (
                    <div className="p-3 rounded-lg border border-dashed border-sky-400 bg-sky-50/40 space-y-2.5 text-[11px]">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800">
                          {loopPicker.editIdx !== null ? 'Editar vínculo a bucle' : 'Vincular bucle origen'}
                        </span>
                        <button type="button" onClick={() => setLoopPicker(null)} className="text-slate-500 hover:underline">
                          Cancelar
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className={labelCls}>1. Pregunta bucle origen *</label>
                          <select
                            className={inputCls}
                            value={loopPicker.sourceId}
                            onChange={(e) =>
                              setLoopPicker({
                                ...loopPicker,
                                sourceId: e.target.value,
                                condFieldId: '',
                                condChoiceId: '',
                                condValue: '',
                              })
                            }
                          >
                            {avail.map((s) => (
                              <option key={s.id} value={s.id}>
                                {`${s.label.slice(0, 55)} (${s.path})`}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className={labelCls}>2. Filtro opcional por campo interno (HU-09)</label>
                          <div className="flex gap-1.5">
                            <select
                              className={`${inputCls} w-1/2`}
                              value={loopPicker.condFieldId}
                              onChange={(e) => {
                                const fid = e.target.value;
                                const cf = filterableFields.find((f) => f.id === fid);
                                setLoopPicker({
                                  ...loopPicker,
                                  condFieldId: fid,
                                  condChoiceId: cf?.field_type_code === 'singlechoice' ? (cf.choices?.[0]?.id ?? '') : '',
                                  condValue: cf?.field_type_code === 'boolean' ? 'true' : (cf?.choices?.[0]?.code ?? ''),
                                });
                              }}
                            >
                              <option value="">— Sin filtro (todos) —</option>
                              {filterableFields.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.label}
                                </option>
                              ))}
                            </select>
                            {selCondField ? (
                              selCondField.field_type_code === 'boolean' ? (
                                <select
                                  className={`${inputCls} w-1/2`}
                                  value={loopPicker.condValue || 'true'}
                                  onChange={(e) => setLoopPicker({ ...loopPicker, condValue: e.target.value })}
                                >
                                  <option value="true">Sí</option>
                                  <option value="false">No</option>
                                </select>
                              ) : (
                                <select
                                  className={`${inputCls} w-1/2`}
                                  value={loopPicker.condChoiceId}
                                  onChange={(e) => {
                                    const ch = selCondField.choices?.find((c) => c.id === e.target.value);
                                    setLoopPicker({
                                      ...loopPicker,
                                      condChoiceId: e.target.value,
                                      condValue: ch?.code ?? '',
                                    });
                                  }}
                                >
                                  {(selCondField.choices ?? []).map((ch) => (
                                    <option key={ch.id} value={ch.id}>
                                      {ch.label || ch.code}
                                    </option>
                                  ))}
                                </select>
                              )
                            ) : (
                              <input className={`${inputCls} w-1/2 opacity-50`} disabled value="Todos los registros" />
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={saveLoopPicker}
                          className="px-3 py-1 rounded-lg bg-slate-900 text-amber-400 hover:bg-slate-800 font-bold"
                        >
                          Guardar vínculo
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
                  <Repeat className="w-3.5 h-3.5" /> Campos de cada tarjeta (se repite por cada registro)
                </div>
                {fields.map((f, fi) => (
                  <div key={f.id} className="p-3 rounded-xl bg-white border border-slate-200 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_11rem_auto] gap-2 items-end">
                      <div>
                        <label className={labelCls}>Campo {fi + 1} *</label>
                        <input
                          className={inputCls}
                          value={f.label}
                          onChange={(e) => updateField(f.id, { label: e.target.value })}
                          placeholder="Ej. Número del acto administrativo"
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Tipo</label>
                        <select
                          className={inputCls}
                          value={f.field_type_code}
                          onChange={(e) => {
                            const t = e.target.value as FormField['field_type_code'];
                            updateField(f.id, {
                              field_type_code: t,
                              field_type_id: `ft-${t}`,
                              choices: isChoiceType(t) ? (f.choices?.length ? f.choices : [newChoice(1), newChoice(2)]) : undefined,
                              allowed_file_types: t === 'file' ? (f.allowed_file_types ?? []) : undefined,
                              custom_file_extensions: t === 'file' ? (f.custom_file_extensions ?? []) : undefined,
                              max_file_size: t === 'file' ? (f.max_file_size ?? DEFAULT_MAX_FILE_SIZE) : undefined,
                              max_files: t === 'file' ? (f.max_files ?? DEFAULT_MAX_FILES) : undefined,
                              min_value: t === 'numeric' ? (f.min_value ?? 0) : undefined,
                              is_card_title: t === 'text' ? Boolean(f.is_card_title) : false,
                            });
                          }}
                        >
                          {LOOP_FIELD_KINDS.map((k) => (
                            <option key={k.value} value={k.value}>
                              {k.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center gap-2 pb-1.5">
                        <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
                          <input
                            type="checkbox"
                            checked={f.is_required}
                            onChange={(e) => updateField(f.id, { is_required: e.target.checked })}
                          />
                          Obligatorio
                        </label>
                        {f.field_type_code === 'text' && (
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-700 font-medium">
                            <input
                              type="checkbox"
                              checked={Boolean(f.is_card_title)}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setFields(
                                  fields.map((item) =>
                                    item.id === f.id
                                      ? { ...item, is_card_title: checked }
                                      : checked
                                        ? { ...item, is_card_title: false }
                                        : item
                                  )
                                );
                              }}
                            />
                            Título de tarjeta
                          </label>
                        )}
                        {(f.dependencies?.length ?? 0) === 0 &&
                          openFieldDepId !== f.id &&
                          fields.some(
                            (other) =>
                              other.id !== f.id &&
                              isLocalDepCandidate(other) &&
                              !wouldCreateLocalFieldCycle(f.id, other.id, fields)
                          ) && (
                            <button
                              type="button"
                              onClick={() => setOpenFieldDepId(f.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 text-[11px] font-bold"
                              title="Añadir dependencia dentro de este bucle"
                            >
                              <Plus className="w-3 h-3" /> Dependencia
                            </button>
                          )}
                        <button
                          type="button"
                          disabled={fields.length <= 1}
                          onClick={() =>
                            setFields(
                              fields
                                .filter((x) => x.id !== f.id)
                                .map((x) => ({
                                  ...x,
                                  dependencies: (x.dependencies ?? []).filter((d) => d.field_id !== f.id),
                                }))
                            )
                          }
                          className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                          title="Quitar campo"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className={labelCls}>Texto de ayuda del campo</label>
                      <input
                        className={inputCls}
                        value={f.help_text ?? ''}
                        onChange={(e) => updateField(f.id, { help_text: e.target.value })}
                        placeholder="Orientación para diligenciar este campo (opcional)"
                      />
                    </div>
                    <FieldTypeExtras field={f} onChange={(u) => updateField(f.id, u)} />
                    <LoopFieldDependencies
                      field={f}
                      siblingFields={fields}
                      onChange={(u) => updateField(f.id, u)}
                      pickerOpen={openFieldDepId === f.id}
                      onOpenNewPicker={() => setOpenFieldDepId(f.id)}
                      onClosePicker={() => setOpenFieldDepId((cur) => (cur === f.id ? null : cur))}
                    />
                  </div>
                ))}
                <div className="flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setFields([...fields, newField(fields.length + 1, 'text')])}
                    className="text-[11px] font-semibold text-amber-700 hover:text-amber-900 flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Agregar campo a la tarjeta
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const boolField: FormField = {
                        ...newField(fields.length + 1, 'boolean', ''),
                        label: '¿Desea brindar información?',
                        is_required: true,
                      };
                      const fileField: FormField = {
                        ...newField(fields.length + 2, 'file', 'Soporte'),
                        is_required: true,
                        dependency_mode: 'AND',
                        dependencies: [{ field_id: boolField.id, operator_code: 'eq', value: true }],
                      };
                      setFields([...fields, boolField, fileField]);
                    }}
                    className="text-[11px] font-semibold text-sky-700 hover:text-sky-900 flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Agregar «Brindar información»
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-0.5 shrink-0">
          <button
            type="button"
            disabled={index === 0}
            onClick={() => onMove('up')}
            className="p-1 text-slate-400 hover:text-slate-900 disabled:opacity-30"
            title="Subir"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={index === total - 1}
            onClick={() => onMove('down')}
            className="p-1 text-slate-400 hover:text-slate-900 disabled:opacity-30"
            title="Bajar"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            className="p-1 text-slate-400 hover:text-rose-600"
            title="Eliminar pregunta"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Modal principal                                                     */
/* ------------------------------------------------------------------ */

export const FormBuilderModal: React.FC<FormBuilderModalProps> = ({ isOpen, onClose, onSave, initialForm }) => {
  const [draft, setDraft] = useState(emptyDraft);
  const [sel, setSel] = useState<Selection>({ c: 0, v: 0, i: 0 });
  const [isSaving, setIsSaving] = useState(false);
  const [savePhase, setSavePhase] = useState<'saving' | 'reloading'>('saving');
  // Evita dobles guardados (doble clic o seguir editando mientras el PUT se refleja).
  const savingRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [fileTypes, setFileTypes] = useState<FileTypeInfo[]>([]);
  // Formulario tal como quedó guardado por última vez (permite seguir editando tras guardar).
  const [base, setBase] = useState<IIPForm | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    coreService.getFileTypes().then(setFileTypes).catch(() => setFileTypes([]));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setBase(initialForm ?? null);
    if (initialForm) {
      setDraft({
        label: initialForm.label,
        code: initialForm.code,
        description: initialForm.description ?? '',
        year: initialForm.year,
        version: initialForm.version,
        isActive: initialForm.is_active,
        sections: structuredClone(initialForm.sections),
      });
    } else {
      setDraft(emptyDraft());
    }
    setSel({ c: 0, v: 0, i: 0 });
    setErrorMsg(null);
  }, [isOpen, initialForm]);

  const sections = draft.sections;
  const safeC = Math.min(sel.c, Math.max(0, sections.length - 1));
  const component = sections[safeC];
  const variables = component ? getVariables(component) : [];
  const safeV = sel.v === null ? null : Math.min(sel.v, Math.max(0, variables.length - 1));
  const variable = safeV !== null ? variables[safeV] : undefined;
  const indicators = variable ? getIndicators(variable) : [];
  const safeI = safeV === null || sel.i === null ? null : Math.min(sel.i, Math.max(0, indicators.length - 1));
  const indicator = safeI !== null ? indicators[safeI] : undefined;
  const questions = indicator?.questions ?? [];
  const numbering = useMemo(() => numberQuestions(questions), [questions]);

  const draftForm = useMemo(
    () => ({ sections: draft.sections } as IIPForm),
    [draft.sections]
  );
  const total = useMemo(() => formWeight(draftForm), [draftForm]);
  const complete = weightIsComplete(total);

  if (!isOpen) return null;

  const mutate = (fn: (secs: FormSection[]) => void) =>
    setDraft((d) => {
      const copy = structuredClone(d.sections);
      fn(copy);
      // Una pregunta eliminada deja sin efecto los vínculos que apuntaban a ella.
      const ids = new Set<string>();
      const loops: FormQuestion[] = [];
      copy.forEach((c) =>
        getVariables(c).forEach((v) =>
          getIndicators(v).forEach((i) =>
            (i.questions ?? []).forEach((q) => {
              ids.add(q.id);
              loops.push(q);
            })
          )
        )
      );
      loops.forEach((q) => {
        if (q.source_question_id && !ids.has(q.source_question_id)) q.source_question_id = null;
      });
      return { ...d, sections: copy };
    });

  const move = <T,>(arr: T[], idx: number, dir: 'up' | 'down') => {
    const t = dir === 'up' ? idx - 1 : idx + 1;
    if (t < 0 || t >= arr.length) return false;
    [arr[idx], arr[t]] = [arr[t], arr[idx]];
    return true;
  };

  // --- Componentes ---
  const moveComponent = (c: number, dir: 'up' | 'down') => {
    mutate((s) => void move(s, c, dir));
    setSel({ c: dir === 'up' ? c - 1 : c + 1, v: null, i: null });
  };
  const addComponent = () => {
    mutate((s) => s.push(newComponent(s.length + 1)));
    setSel({ c: sections.length, v: null, i: null });
  };
  const removeComponent = (c: number) => {
    if (sections.length <= 1) return alert('El formulario necesita al menos un componente.');
    if (!confirm('¿Eliminar el componente con todas sus variables, indicadores y preguntas?')) return;
    mutate((s) => s.splice(c, 1));
    setSel({ c: Math.max(0, c - 1), v: null, i: null });
  };

  // --- Variables ---
  const addVariable = (c: number) => {
    const n = getVariables(sections[c]).length + 1;
    mutate((s) => {
      s[c].children = [...getVariables(s[c]), newVariable(s[c].code, n)];
    });
    setSel({ c, v: n - 1, i: 0 });
  };
  const removeVariable = (c: number, v: number) => {
    if (getVariables(sections[c]).length <= 1) return alert('El componente necesita al menos una variable.');
    if (!confirm('¿Eliminar la variable con todos sus indicadores y preguntas?')) return;
    mutate((s) => s[c].children!.splice(v, 1));
    setSel({ c, v: Math.max(0, v - 1), i: null });
  };

  // --- Indicadores ---
  const addIndicator = (c: number, v: number) => {
    const target = getVariables(sections[c])[v];
    const n = getIndicators(target).length + 1;
    mutate((s) => {
      const tv = s[c].children![v];
      tv.children = [...getIndicators(tv), newIndicator(tv.code, n)];
    });
    setSel({ c, v, i: n - 1 });
  };
  const removeIndicator = (c: number, v: number, i: number) => {
    if (getIndicators(getVariables(sections[c])[v]).length <= 1)
      return alert('La variable necesita al menos un indicador.');
    if (!confirm('¿Eliminar el indicador con todas sus preguntas?')) return;
    mutate((s) => s[c].children![v].children!.splice(i, 1));
    setSel({ c, v, i: Math.max(0, i - 1) });
  };

  const patchComponent = (updates: Partial<FormSection>) => mutate((s) => Object.assign(s[safeC], updates));
  const patchVariable = (updates: Partial<FormSection>) =>
    safeV !== null && mutate((s) => Object.assign(s[safeC].children![safeV], updates));
  const patchIndicator = (updates: Partial<FormSection>) =>
    safeV !== null && safeI !== null && mutate((s) => Object.assign(s[safeC].children![safeV].children![safeI], updates));
  const patchQuestions = (fn: (qs: FormQuestion[]) => void) =>
    safeV !== null &&
    safeI !== null &&
    mutate((s) => fn((s[safeC].children![safeV].children![safeI].questions ??= [])));

  const addQuestion = (kind: QuestionKind) => {
    const q = newQuestion(kind, questions.length + 1);
    patchQuestions((qs) => qs.push(q));
  };

  const applyWeights = (fn: (f: IIPForm) => IIPForm) =>
    setDraft((d) => ({ ...d, sections: fn({ sections: d.sections } as IIPForm).sections }));

  const handleSave = async () => {
    if (savingRef.current) return;
    if (!draft.label.trim()) return setErrorMsg('El nombre del formulario es obligatorio.');
    if (!draft.code.trim()) return setErrorMsg('El código del formulario es obligatorio.');

    const compiled = normalizeCodes({
      id: base?.id || `form-iip-${Date.now()}`,
      code: draft.code.trim().toUpperCase(),
      label: draft.label.trim(),
      description: draft.description.trim() || null,
      year: Number(draft.year),
      version: draft.version.trim() || '1.0',
      is_active: draft.isActive,
      sections: draft.sections,
      is_synced_to_backend: base?.is_synced_to_backend ?? false,
      updated_at: base?.updated_at ?? null,
    });

    const issue = findFormIssue(compiled);
    if (issue) {
      // Llevar al admin al lugar exacto del problema; un texto pequeño abajo pasa desapercibido.
      setSel({ c: issue.c, v: issue.v, i: issue.i });
      setHighlightId(issue.questionId ?? null);
      setErrorMsg(issue.message);
      requestAnimationFrame(() =>
        document.getElementById(`q-${issue.questionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      );
      alert(`No se pudo guardar:\n${issue.message}`);
      return;
    }
    setHighlightId(null);

    savingRef.current = true;
    setSavePhase('saving');
    setIsSaving(true);
    setErrorMsg(null);
    try {
      await onSave(compiled);
      // El editor queda bloqueado (loader) hasta recargar la pantalla con lo ya guardado.
      setSavePhase('reloading');
      await new Promise((r) => setTimeout(r, 60)); // dejar pintar el loader antes de la alerta
      alert('Formulario guardado correctamente.');
      window.location.reload();
    } catch (err: any) {
      const message = err?.message || 'Error al guardar el formulario.';
      setErrorMsg(message);
      savingRef.current = false;
      setIsSaving(false);
      alert(`No se pudo guardar:\n${message}`);
    }
  };

  const weightBadge = (w: number, light = false) => (
    <span
      className={`ml-auto shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
        light ? 'bg-white/15 text-white' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
      }`}
      title="Suma de los pesos de sus preguntas"
    >
      {formatWeight(w)}
    </span>
  );

  return (
    <FileTypesCtx.Provider value={fileTypes}>
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6">
      <div className="relative bg-white w-full max-w-6xl rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {isSaving && (
          <div className="absolute inset-0 z-20 bg-white/85 backdrop-blur-[2px] flex flex-col items-center justify-center gap-3 cursor-wait">
            <Loader2 className="w-10 h-10 text-amber-500 animate-spin" />
            <p className="text-sm font-bold text-slate-800">
              {savePhase === 'saving' ? 'Guardando el formulario…' : 'Guardado. Actualizando la pantalla…'}
            </p>
            <p className="text-xs text-slate-500">No cierre ni edite hasta que termine.</p>
          </div>
        )}
        {/* Header */}
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base leading-tight">
                {base ? 'Editar formulario' : 'Nuevo formulario'}
              </h2>
              <p className="text-[11px] text-slate-400">Componentes → Variables → Indicadores → Preguntas (con peso)</p>
            </div>
          </div>
          <button disabled={isSaving} onClick={onClose} className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Datos generales */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 grid grid-cols-1 md:grid-cols-6 gap-3">
          <div className="md:col-span-3">
            <label className={labelCls}>Nombre del formulario *</label>
            <input className={inputCls} value={draft.label} maxLength={255} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
          </div>
          <div>
            <label className={labelCls}>Código *</label>
            <input
              className={`${inputCls} font-mono`}
              value={draft.code}
              maxLength={50}
              disabled={!!base?.is_synced_to_backend}
              onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })}
            />
          </div>
          <div>
            <label className={labelCls}>Año</label>
            <input type="number" className={inputCls} value={draft.year} onChange={(e) => setDraft({ ...draft, year: Number(e.target.value) })} />
          </div>
          <div>
            <label className={labelCls}>Versión</label>
            <input className={inputCls} value={draft.version} onChange={(e) => setDraft({ ...draft, version: e.target.value })} />
          </div>
          <div className="md:col-span-6">
            <label className={labelCls}>Descripción</label>
            <input className={inputCls} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </div>
        </div>

        {/* Pesos del formulario */}
        <div
          className={`px-6 py-2.5 border-b flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 text-xs ${
            complete ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="font-bold">
            Pesos de las preguntas: <span className="font-mono">{formatWeight(total)}</span> / {TARGET_WEIGHT}
            {!complete && <span className="font-normal"> — deben sumar exactamente {TARGET_WEIGHT} para poder guardar.</span>}
          </div>
          <div className="flex items-center gap-2 sm:ml-auto">
            <button
              type="button"
              onClick={() => applyWeights(scaleWeightsTo100)}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-semibold text-slate-700 hover:border-slate-500"
              title="Mantiene las proporciones actuales y ajusta para que sumen 100"
            >
              Escalar a {TARGET_WEIGHT}
            </button>
            <button
              type="button"
              onClick={() => {
                if (confirm('Esto reemplaza los pesos de TODAS las preguntas por partes iguales. ¿Continuar?'))
                  applyWeights(distributeWeightsEvenly);
              }}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 font-semibold text-slate-700 hover:border-slate-500"
            >
              Repartir en partes iguales
            </button>
          </div>
        </div>

        {/* Árbol + editor */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[19rem_1fr]">
          {/* Árbol */}
          <div className="border-b md:border-b-0 md:border-r border-slate-200 bg-slate-50/60 overflow-y-auto p-3 space-y-2 max-h-64 md:max-h-none">
            {sections.map((c, ci) => {
              const vars = getVariables(c);
              const cSelected = safeC === ci && safeV === null;
              return (
                <div key={c.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className={`flex items-center gap-1 pr-1 ${cSelected ? 'bg-slate-900 text-white' : ''}`}>
                    <button
                      type="button"
                      onClick={() => setSel({ c: ci, v: null, i: null })}
                      className="flex-1 min-w-0 flex items-center gap-2 px-3 py-2 text-left"
                    >
                      <FormIcon name={c.icon_name} className={`w-4 h-4 shrink-0 ${cSelected ? 'text-amber-400' : 'text-amber-600'}`} />
                      <span className="text-xs font-bold truncate">
                        C{ci + 1}. {c.label || 'Componente sin nombre'}
                      </span>
                      {weightBadge(sectionWeight(c), cSelected)}
                    </button>
                    <button type="button" onClick={() => moveComponent(ci, 'up')} disabled={ci === 0} className="p-1 opacity-60 hover:opacity-100 disabled:opacity-20">
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>
                    <button type="button" onClick={() => moveComponent(ci, 'down')} disabled={ci === sections.length - 1} className="p-1 opacity-60 hover:opacity-100 disabled:opacity-20">
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                    <button type="button" onClick={() => removeComponent(ci)} className="p-1 opacity-60 hover:text-rose-500 hover:opacity-100">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="border-t border-slate-100 py-1">
                    {vars.map((v, vi) => {
                      const inds = getIndicators(v);
                      const vSelected = safeC === ci && safeV === vi && safeI === null;
                      return (
                        <div key={v.id}>
                          <div className={`flex items-center pr-1 ${vSelected ? 'bg-amber-100' : ''}`}>
                            <button
                              type="button"
                              onClick={() => setSel({ c: ci, v: vi, i: null })}
                              className="flex-1 min-w-0 flex items-center gap-2 pl-5 pr-2 py-1.5 text-left"
                            >
                              <FormIcon name={v.icon_name} className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                              <span className={`text-[11px] truncate ${vSelected ? 'font-bold text-slate-900' : 'font-semibold text-slate-700'}`}>
                                {ci + 1}.{vi + 1} {v.label || 'Variable sin nombre'}
                              </span>
                              {weightBadge(sectionWeight(v))}
                            </button>
                            <button type="button" onClick={() => removeVariable(ci, vi)} className="p-1 text-slate-300 hover:text-rose-500">
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                          {inds.map((ind, ii) => {
                            const iSelected = safeC === ci && safeV === vi && safeI === ii;
                            return (
                              <div key={ind.id} className={`flex items-center pr-1 ${iSelected ? 'bg-amber-50' : ''}`}>
                                <button
                                  type="button"
                                  onClick={() => setSel({ c: ci, v: vi, i: ii })}
                                  className="flex-1 min-w-0 flex items-center gap-2 pl-9 pr-2 py-1 text-left"
                                >
                                  <FormIcon name={ind.icon_name} className="w-3 h-3 shrink-0 text-slate-400" />
                                  <span className={`text-[11px] truncate ${iSelected ? 'font-bold text-slate-900' : 'text-slate-600'}`}>
                                    {ci + 1}.{vi + 1}.{ii + 1} {ind.label || 'Indicador sin nombre'}
                                  </span>
                                  {weightBadge(sectionWeight(ind))}
                                </button>
                                <button type="button" onClick={() => removeIndicator(ci, vi, ii)} className="p-1 text-slate-300 hover:text-rose-500">
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => addIndicator(ci, vi)}
                            className="w-full pl-9 pr-2 py-1 text-left text-[11px] font-semibold text-amber-700 hover:bg-amber-50 flex items-center gap-1"
                          >
                            <Plus className="w-3 h-3" /> Agregar indicador
                          </button>
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => addVariable(ci)}
                      className="w-full pl-5 pr-2 py-1.5 text-left text-[11px] font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" /> Agregar variable
                    </button>
                  </div>
                </div>
              );
            })}
            <button
              type="button"
              onClick={addComponent}
              className="w-full px-3 py-2 rounded-xl border border-dashed border-slate-300 text-xs font-bold text-slate-600 hover:border-amber-500 hover:text-amber-700 flex items-center justify-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Agregar componente
            </button>
          </div>

          {/* Editor */}
          <div className="overflow-y-auto p-5 space-y-5">
            {errorMsg && (
              <div className="flex items-start gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {component && safeV === null && (
              <>
                <h3 className="text-sm font-bold text-slate-900">Componente {safeC + 1}</h3>
                <SectionMeta kindLabel="Componente" section={component} onChange={patchComponent} />
                <p className="text-[11px] text-slate-500">
                  Este componente tiene {variables.length} variable(s) y pesa{' '}
                  <strong className="font-mono">{formatWeight(sectionWeight(component))}</strong> de {TARGET_WEIGHT}. Selecciónelas en el árbol para editarlas.
                </p>
              </>
            )}

            {component && variable && safeI === null && (
              <>
                <div className="text-[11px] text-slate-500">
                  Componente {safeC + 1}: <strong className="text-slate-700">{component.label || 'sin nombre'}</strong>
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  Variable {safeC + 1}.{(safeV ?? 0) + 1}
                </h3>
                <SectionMeta kindLabel="Variable" section={variable} onChange={patchVariable} />
                <p className="text-[11px] text-slate-500">
                  Esta variable tiene {indicators.length} indicador(es) y pesa{' '}
                  <strong className="font-mono">{formatWeight(sectionWeight(variable))}</strong>. Selecciónelos en el árbol para editar sus preguntas.
                </p>
              </>
            )}

            {component && variable && indicator && (
              <>
                <div className="text-[11px] text-slate-500">
                  Componente {safeC + 1}: <strong className="text-slate-700">{component.label || 'sin nombre'}</strong>
                  {' › '}Variable {safeC + 1}.{(safeV ?? 0) + 1}: <strong className="text-slate-700">{variable.label || 'sin nombre'}</strong>
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  Indicador {safeC + 1}.{(safeV ?? 0) + 1}.{(safeI ?? 0) + 1}
                </h3>
                <SectionMeta kindLabel="Indicador" section={indicator} onChange={patchIndicator} />

                <div className="pt-2 border-t border-slate-200 space-y-3">
                  <h4 className="text-xs font-bold text-slate-900">
                    Preguntas del indicador ({questions.length}) · peso{' '}
                    <span className="font-mono text-emerald-700">{formatWeight(sectionWeight(indicator))}</span>
                  </h4>
                  {questions.map((q, qi) => (
                    <QuestionEditor
                      key={q.id}
                      highlighted={highlightId === q.id}
                      form={draftForm}
                      question={q}
                      number={numbering[q.id]}
                      siblings={questions}
                      index={qi}
                      total={questions.length}
                      sources={kindOf(q) === 'loop' ? sourceCandidates(draftForm, q) : []}
                      onChange={(next) => patchQuestions((qs) => void (qs[qi] = next))}
                      onMove={(dir) => patchQuestions((qs) => void move(qs, qi, dir))}
                      onRemove={() => {
                        if (questions.length <= 1) return alert('El indicador necesita al menos una pregunta.');
                        patchQuestions((qs) => {
                          qs.splice(qi, 1);
                          // Limpia dependencias y referencias si se elimina esta pregunta.
                          qs.forEach((x) => {
                            if (x.depends_on?.question_id === q.id) x.depends_on = null;
                            if (x.dependencies?.length) {
                              x.dependencies = x.dependencies.filter((d) => d.question_id !== q.id);
                              x.depends_on = x.dependencies[0] ?? null;
                            }
                            if (x.source_question_id === q.id) x.source_question_id = null;
                            if (x.loop_references?.length) {
                              x.loop_references = x.loop_references.filter((r) => r.source_question_id !== q.id);
                              x.source_question_id = x.loop_references[0]?.source_question_id ?? null;
                            }
                          });
                        });
                      }}
                    />
                  ))}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] font-semibold text-slate-500">Agregar pregunta:</span>
                    {QUESTION_KINDS.map((k) => (
                      <button
                        key={k.value}
                        type="button"
                        onClick={() => addQuestion(k.value)}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors ${
                          k.value === 'loop'
                            ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400'
                        }`}
                      >
                        + {k.label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-h-[1.25rem] space-y-1">
            <div className="text-[11px] text-slate-500">
              {formatDate(base?.updated_at)
                ? `Última actualización: ${formatDate(base?.updated_at)}`
                : 'Última actualización: aún no se ha guardado en el servidor'}
            </div>
            {errorMsg && (
              <div className="flex items-start gap-1.5 text-xs text-rose-700">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 justify-end">
            <button disabled={isSaving} onClick={onClose} className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl">
              Cancelar
            </button>
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="px-5 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-extrabold rounded-xl flex items-center gap-1.5 disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              {isSaving ? 'Guardando…' : 'Guardar formulario'}
            </button>
          </div>
        </div>
      </div>
    </div>
    </FileTypesCtx.Provider>
  );
};
