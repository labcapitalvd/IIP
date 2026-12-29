import { FormField, FormLoopReference, FormQuestion, FormSection, IIPForm, QuestionDependency } from '../types';
import {
  getIndicators,
  getVariables,
  kindOf,
  questionDeps,
  questionFields,
  questionLoopRefs,
  unpackMultiChoice,
  unpackSingleChoice,
} from './formTree';

/**
 * Lógica pura del asistente de diligenciamiento (sin React):
 * recorrido Componente → Variable → Indicador, preguntas activas, validación y progreso.
 */

export interface AnswerState {
  answers: Record<string, any>;
  cardEntries: Record<string, { id: string; title: string; answers: Record<string, any>; parent_id?: string | null }[]>;
}

/** Posición de un indicador dentro del recorrido guiado. */
export interface IndicatorRef {
  index: number;
  component: FormSection;
  variable: FormSection;
  /** Si la variable no tiene indicadores (diseño antiguo) la propia variable hace de indicador. */
  indicator: FormSection;
}

export const isFilled = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);

/**
 * Como `isFilled`, pero considera incompleta una opción de selección cuya caja de
 * texto libre sea obligatoria (`text_input.is_required`) y esté vacía.
 */
export const isFieldFilled = (f: FormField, v: unknown): boolean => {
  if (!isFilled(v)) return false;
  if (f.field_type_code === 'singlechoice') {
    const { choiceId, otherText } = unpackSingleChoice(v);
    if (!choiceId) return false;
    const ch = f.choices?.find((c) => c.id === choiceId || c.code === choiceId);
    if (ch?.text_input?.is_required && !otherText.trim()) return false;
  } else if (f.field_type_code === 'multichoice') {
    const { choiceIds, otherTexts } = unpackMultiChoice(v);
    if (choiceIds.length === 0) return false;
    for (const cid of choiceIds) {
      const ch = f.choices?.find((c) => c.id === cid || c.code === cid);
      if (ch?.text_input?.is_required && !(otherTexts[cid] ?? '').trim()) return false;
    }
  } else if (f.field_type_code === 'file') {
    const items = Array.isArray(v) ? v : v != null ? [v] : [];
    const valid = items.filter((item) =>
      typeof item === 'object' && item !== null ? Boolean((item as any)?.id) : typeof item === 'string' && item.trim().length > 0
    );
    const maxFiles = Math.max(1, f.max_files ?? 1);
    return valid.length > 0 && valid.length <= maxFiles;
  }
  return true;
};

/** Cantidad de decimales de un número escrito (soporta notación científica). */
const decimalPlaces = (s: string): number => {
  const m = /^-?\d*(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(s.trim());
  if (!m) return 0;
  return Math.max(0, (m[1]?.length ?? 0) - Number(m[2] ?? 0));
};

/** `step` del input numérico: 1 para enteros, 10^-n si hay límite de decimales, `any` en otro caso (HU-32). */
export const numericStep = (f: FormField): number | 'any' => {
  if (f.numeric_kind === 'integer') return 1;
  return f.decimals ? Number((10 ** -f.decimals).toFixed(f.decimals)) : 'any';
};

/** Error si una selección múltiple mezcla una opción excluyente con otras (HU-34). */
export const exclusiveChoiceError = (f: FormField, v: unknown): string | null => {
  if (f.field_type_code !== 'multichoice') return null;
  const ids = unpackMultiChoice(v).choiceIds;
  if (ids.length < 2) return null;
  const ex = (f.choices ?? []).find((c) => c.is_exclusive && ids.includes(c.id));
  return ex ? `La opción «${ex.label}» es excluyente: no puede combinarse con otras opciones.` : null;
};

/** Mínimo efectivo de registros de una pregunta bucle: el configurado, o 1 si es obligatoria (HU-33). */
export const effectiveMinEntries = (q: FormQuestion): number =>
  q.card_template.min_entries ?? (q.is_required && questionLoopRefs(q).length === 0 ? 1 : 0);

const formatNumber = (n: number) => n.toLocaleString('es-CO', { maximumFractionDigits: 4 });

/**
 * Regla de rango de un campo numérico (HU-31). Devuelve el mensaje de error o `null`.
 * El mínimo por defecto es 0, igual que en el constructor y en el backend; el máximo es opcional.
 * Un valor vacío no se evalúa aquí (eso lo decide la regla de obligatorio).
 */
export const numericRuleError = (f: FormField, v: unknown): string | null => {
  if (f.field_type_code !== 'numeric' || !isFilled(v)) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n)) return `«${f.label}» debe ser un número.`;
  const unit = f.unit ? ` ${f.unit}` : '';
  if (f.numeric_kind === 'integer' && !Number.isInteger(n)) return `«${f.label}» debe ser un número entero (sin decimales).`;
  if (f.numeric_kind !== 'integer' && f.decimals != null && decimalPlaces(typeof v === 'number' ? String(v) : String(v).replace(',', '.')) > f.decimals)
    return `«${f.label}» admite máximo ${f.decimals} decimal(es).`;
  const min = f.min_value ?? 0;
  if (n < min) return `«${f.label}» debe ser mayor o igual a ${formatNumber(min)}${unit}.`;
  if (f.max_value != null && n > f.max_value) return `«${f.label}» debe ser menor o igual a ${formatNumber(f.max_value)}${unit}.`;
  return null;
};

/** Componentes que la entidad debe responder (todos si aún no eligió). */
export const selectedComponents = (form: IIPForm, selectedIds: string[] | null): FormSection[] =>
  selectedIds ? form.sections.filter((c) => selectedIds.includes(c.id)) : form.sections;

/** Recorrido plano de indicadores de los componentes elegidos, en orden. */
export const buildIndicatorRefs = (form: IIPForm, selectedIds: string[] | null): IndicatorRef[] => {
  const refs: IndicatorRef[] = [];
  for (const component of selectedComponents(form, selectedIds)) {
    for (const variable of getVariables(component)) {
      const indicators = getIndicators(variable);
      const list = indicators.length ? indicators : (variable.questions?.length ? [variable] : []);
      for (const indicator of list) refs.push({ index: refs.length, component, variable, indicator });
    }
  }
  return refs;
};

// ---- Preguntas activas ------------------------------------------------------------------

/** Campos visibles/contables de una pregunta (incluidos los campos `file`). */
export const visibleFields = (q: FormQuestion): FormField[] => questionFields(q);

const evalFieldCondition = (
  parentField: FormField,
  raw: any,
  operatorCode: string | undefined,
  expectedValue: boolean | string | string[]
): boolean => {
  if (parentField.field_type_code === 'boolean') {
    return raw === expectedValue;
  }
  if (parentField.field_type_code === 'singlechoice') {
    const { choiceId } = unpackSingleChoice(raw);
    if (!choiceId) return false;
    const ch = parentField.choices?.find((c) => c.id === choiceId || c.code === choiceId);
    const expected = String(expectedValue);
    return ch ? ch.code === expected || ch.id === expected : choiceId === expected;
  }
  if (parentField.field_type_code === 'multichoice') {
    const { choiceIds } = unpackMultiChoice(raw);
    if (choiceIds.length === 0) return false;
    const selectedCodes = choiceIds.map((cid) => {
      const ch = parentField.choices?.find((c) => c.id === cid || c.code === cid);
      return ch ? ch.code : cid;
    });
    const expectedList = Array.isArray(expectedValue) ? expectedValue.map(String) : [String(expectedValue)];
    if (operatorCode === 'all_in') {
      return expectedList.every((v) => selectedCodes.includes(v));
    }
    return expectedList.some((v) => selectedCodes.includes(v));
  }
  return raw === expectedValue;
};

/** Evalúa si un subcampo de una tarjeta bucle está activo según las respuestas de esa tarjeta. */
export const isLoopFieldActive = (
  field: FormField,
  siblingFields: FormField[],
  entryAnswers: Record<string, any>
): boolean => {
  const deps = field.dependencies ?? [];
  if (deps.length === 0) return true;
  const results = deps.map((d) => {
    const parentField = siblingFields.find((f) => f.id === d.field_id);
    if (!parentField) return true;
    return evalFieldCondition(parentField, entryAnswers[parentField.id], d.operator_code, d.value);
  });
  return field.dependency_mode === 'OR' ? results.some(Boolean) : results.every(Boolean);
};

/** Subcampos visibles de una tarjeta bucle para sus respuestas actuales. */
export const visibleLoopFields = (q: FormQuestion, entryAnswers?: Record<string, any>): FormField[] => {
  const fields = visibleFields(q);
  if (!entryAnswers) return fields;
  return fields.filter((f) => isLoopFieldActive(f, fields, entryAnswers));
};

/** En preguntas `share_info` (Sí/No + soporte), el campo de soporte solo aplica si marcó Sí. En `multi_field`, evalúa dependencias locales entre campos. */
export const activeQuestionFields = (q: FormQuestion, answers: Record<string, any>): FormField[] => {
  const fields = visibleFields(q);
  if (kindOf(q) === 'share_info' && fields.length >= 2) {
    return answers[fields[0].id] === true ? fields : [fields[0]];
  }
  if (fields.length > 1) {
    return fields.filter((f) => isLoopFieldActive(f, fields, answers));
  }
  return fields;
};

export const evalDependency = (
  dep: QuestionDependency,
  allQuestions: FormQuestion[],
  answers: Record<string, any>
): boolean => {
  const parent = allQuestions.find((s) => s.id === dep.question_id);
  if (!parent) return true;
  const fields = visibleFields(parent);
  const parentField = dep.field_id ? fields.find((f) => f.id === dep.field_id) : fields[0];
  if (!parentField) return true;
  return evalFieldCondition(parentField, answers[parentField.id], dep.operator_code, dep.value);
};

/** Verifica si una tarjeta origen cumple la condición opcional de filtro (HU-09). */
export const sourceEntryMatchesRef = (
  ref: FormLoopReference,
  entry: { answers: Record<string, any> },
  sourceQuestion?: FormQuestion
): boolean => {
  if (!ref.condition_field_id) return true;
  const raw = entry.answers[ref.condition_field_id];
  if (raw === undefined || raw === null || raw === '') return false;
  if (ref.condition_choice_id) {
    const { choiceId } = unpackSingleChoice(raw);
    if (!choiceId) return false;
    if (choiceId === ref.condition_choice_id) return true;
    const condField = sourceQuestion ? visibleFields(sourceQuestion).find((f) => f.id === ref.condition_field_id) : undefined;
    const ch = condField?.choices?.find((c) => c.id === choiceId || c.code === choiceId);
    return Boolean(ch && (ch.id === ref.condition_choice_id || (ref.condition_value && ch.code === ref.condition_value)));
  }
  if (ref.condition_value != null && ref.condition_value !== '') {
    return String(raw).toLowerCase() === ref.condition_value.toLowerCase();
  }
  return true;
};

/** Una pregunta con dependencias solo aplica si se cumplen según `dependency_mode` (AND/OR). */
export const isQuestionActive = (
  q: FormQuestion,
  allQuestions: FormQuestion[],
  answers: Record<string, any>
): boolean => {
  if (visibleFields(q).length === 0 && !q.card_template.is_repeatable) return false;
  const deps = questionDeps(q);
  if (deps.length === 0) return true;
  const results = deps.map((d) => evalDependency(d, allQuestions, answers));
  return q.dependency_mode === 'OR' ? results.some(Boolean) : results.every(Boolean);
};

export const activeQuestions = (
  indicator: FormSection,
  answers: Record<string, any>,
  allFormQuestions?: FormQuestion[]
): FormQuestion[] => {
  const own = indicator.questions ?? [];
  const context = allFormQuestions ?? own;
  return own.filter((q) => isQuestionActive(q, context, answers));
};

// ---- Validación -------------------------------------------------------------------------

/** Errores de un indicador con las mismas claves que usa la UI (field.id, `${entry.id}_${field.id}` o question.id). */
export const validateIndicator = (
  indicator: FormSection,
  state: AnswerState,
  allFormQuestions?: FormQuestion[]
): Record<string, string> => {
  const errors: Record<string, string> = {};
  const contextQs = allFormQuestions ?? indicator.questions ?? [];
  for (const q of activeQuestions(indicator, state.answers, contextQs)) {
    if (q.card_template.is_repeatable) {
      const entries = state.cardEntries[q.id] ?? [];
      const refs = questionLoopRefs(q);
      for (const ref of refs) {
        const src = contextQs.find((x) => x.id === ref.source_question_id);
        if (src && src.is_required && isQuestionActive(src, contextQs, state.answers)) {
          const srcEntries = state.cardEntries[src.id] ?? [];
          if (srcEntries.length === 0) {
            errors[q.id] = `Debe registrar al menos una ficha en la pregunta origen obligatoria «${src.label || src.code}».`;
          }
        }
      }
      const min = effectiveMinEntries(q);
      const max = q.card_template.max_entries;
      if (!errors[q.id] && entries.length < min) errors[q.id] = `Debe registrar al menos ${min} ficha(s).`;
      if (!errors[q.id] && max != null && entries.length > max) errors[q.id] = `Admite máximo ${max} ficha(s).`;
      entries.forEach((entry, i) => {
        visibleLoopFields(q, entry.answers).forEach((f) => {
          const val = entry.answers[f.id];
          if (f.field_type_code === 'file' && Array.isArray(val) && val.length > Math.max(1, f.max_files ?? 1)) {
            errors[`${entry.id}_${f.id}`] = `«${f.label}» admite máximo ${Math.max(1, f.max_files ?? 1)} archivo(s) en la ficha #${i + 1}.`;
          } else if (f.field_type_code === 'multichoice' && f.max_choices != null && unpackMultiChoice(val).choiceIds.length > f.max_choices) {
            errors[`${entry.id}_${f.id}`] = `No es posible seleccionar más de ${f.max_choices} opciones. Por favor, revise su selección.`;
          } else if (exclusiveChoiceError(f, val)) {
            errors[`${entry.id}_${f.id}`] = `${exclusiveChoiceError(f, val)} (ficha #${i + 1}).`;
          } else if ((f.is_required || isFilled(val)) && !isFieldFilled(f, val)) {
            errors[`${entry.id}_${f.id}`] = `«${f.label}» es obligatorio en la ficha #${i + 1}.`;
          } else {
            const ruleErr = numericRuleError(f, val);
            if (ruleErr) errors[`${entry.id}_${f.id}`] = `${ruleErr.slice(0, -1)} (ficha #${i + 1}).`;
          }
        });
      });
    } else {
      activeQuestionFields(q, state.answers).forEach((f) => {
        const val = state.answers[f.id];
        if (f.field_type_code === 'file' && Array.isArray(val) && val.length > Math.max(1, f.max_files ?? 1)) {
          errors[f.id] = `«${f.label}» admite máximo ${Math.max(1, f.max_files ?? 1)} archivo(s).`;
        } else if (f.field_type_code === 'multichoice' && f.max_choices != null && unpackMultiChoice(val).choiceIds.length > f.max_choices) {
          errors[f.id] = `No es posible seleccionar más de ${f.max_choices} opciones. Por favor, revise su selección.`;
        } else if (exclusiveChoiceError(f, val)) {
          errors[f.id] = exclusiveChoiceError(f, val)!;
        } else if ((f.is_required || isFilled(val)) && !isFieldFilled(f, val)) {
          errors[f.id] = `«${f.label}» es obligatorio.`;
        } else {
          const ruleErr = numericRuleError(f, val);
          if (ruleErr) errors[f.id] = ruleErr;
        }
      });
    }
  }
  return errors;
};

// ---- Progreso ---------------------------------------------------------------------------

export interface IndicatorProgress {
  answered: number;
  total: number;
  /** Tiene al menos una respuesta y no le falta ningún dato obligatorio. */
  complete: boolean;
}

export const indicatorProgress = (
  indicator: FormSection,
  state: AnswerState,
  allFormQuestions?: FormQuestion[]
): IndicatorProgress => {
  let answered = 0;
  let total = 0;
  const contextQs = allFormQuestions ?? indicator.questions ?? [];
  for (const q of activeQuestions(indicator, state.answers, contextQs)) {
    if (q.card_template.is_repeatable) {
      total += 1;
      const entries = state.cardEntries[q.id] ?? [];
      if (entries.some((e) => Object.values(e.answers).some(isFilled))) answered += 1;
    } else {
      activeQuestionFields(q, state.answers).forEach((f) => {
        total += 1;
        if (isFieldFilled(f, state.answers[f.id])) answered += 1;
      });
    }
  }
  const complete = answered > 0 && Object.keys(validateIndicator(indicator, state, contextQs)).length === 0;
  return { answered, total, complete };
};

const percent = (done: number, all: number) => (all === 0 ? 0 : Math.round((done / all) * 100));

/** % de indicadores completos dentro de un conjunto de referencias. */
export const progressOf = (refs: IndicatorRef[], state: AnswerState, allFormQuestions?: FormQuestion[]): number => {
  const context = allFormQuestions ?? refs.flatMap((r) => r.indicator.questions ?? []);
  const seen = new Set<string>();
  let total = 0;
  let complete = 0;
  for (const ref of refs) {
    for (const question of activeQuestions(ref.indicator, state.answers, context)) {
      if (seen.has(question.id)) continue;
      seen.add(question.id);
      const fields = activeQuestionFields(question, state.answers);
      if (!question.is_required && !fields.some((field) => field.is_required)) continue;
      total += 1;
      const hasAnswer = question.card_template.is_repeatable
        ? (state.cardEntries[question.id] ?? []).some((entry) => Object.values(entry.answers).some(isFilled))
        : fields.some((field) => isFieldFilled(field, state.answers[field.id]));
      const errors = validateIndicator({ ...ref.indicator, questions: [question] }, state, context);
      if (hasAnswer && Object.keys(errors).length === 0) complete += 1;
    }
  }
  return percent(complete, total);
};

export const refsOfComponent = (refs: IndicatorRef[], componentId: string) =>
  refs.filter((r) => r.component.id === componentId);

export const refsOfVariable = (refs: IndicatorRef[], variableId: string) =>
  refs.filter((r) => r.variable.id === variableId);
