import { FormField, FormQuestion, FormSection, IIPForm } from '../types';
import { getIndicators, getVariables, kindOf, questionFields, unpackMultiChoice, unpackSingleChoice } from './formTree';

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

/** En preguntas `share_info` (Sí/No + soporte), el campo de soporte solo aplica si marcó Sí. */
export const activeQuestionFields = (q: FormQuestion, answers: Record<string, any>): FormField[] => {
  const fields = visibleFields(q);
  if (kindOf(q) === 'share_info' && fields.length >= 2) {
    return answers[fields[0].id] === true ? fields : [fields[0]];
  }
  return fields;
};

/** Una pregunta con `depends_on` solo aplica si la pregunta de la que depende tiene esa respuesta. */
export const isQuestionActive = (q: FormQuestion, siblings: FormQuestion[], answers: Record<string, any>): boolean => {
  if (visibleFields(q).length === 0 && !q.card_template.is_repeatable) return false;
  if (!q.depends_on) return true;
  const parent = siblings.find((s) => s.id === q.depends_on!.question_id);
  const parentField = parent && visibleFields(parent)[0];
  if (!parentField) return true;
  return answers[parentField.id] === q.depends_on.value;
};

export const activeQuestions = (indicator: FormSection, answers: Record<string, any>): FormQuestion[] => {
  const all = indicator.questions ?? [];
  return all.filter((q) => isQuestionActive(q, all, answers));
};

// ---- Validación -------------------------------------------------------------------------

/** Errores de un indicador con las mismas claves que usa la UI (field.id, `${entry.id}_${field.id}` o question.id). */
export const validateIndicator = (indicator: FormSection, state: AnswerState): Record<string, string> => {
  const errors: Record<string, string> = {};
  for (const q of activeQuestions(indicator, state.answers)) {
    if (q.card_template.is_repeatable) {
      const entries = state.cardEntries[q.id] ?? [];
      const min = q.card_template.min_entries ?? 0;
      if (entries.length < min) errors[q.id] = `Debe registrar al menos ${min} ficha(s).`;
      entries.forEach((entry, i) => {
        visibleFields(q).forEach((f) => {
          const val = entry.answers[f.id];
          if (f.field_type_code === 'file' && Array.isArray(val) && val.length > Math.max(1, f.max_files ?? 1)) {
            errors[`${entry.id}_${f.id}`] = `«${f.label}» admite máximo ${Math.max(1, f.max_files ?? 1)} archivo(s) en la ficha #${i + 1}.`;
          } else if ((f.is_required || isFilled(val)) && !isFieldFilled(f, val)) {
            errors[`${entry.id}_${f.id}`] = `«${f.label}» es obligatorio en la ficha #${i + 1}.`;
          }
        });
      });
    } else {
      activeQuestionFields(q, state.answers).forEach((f) => {
        const val = state.answers[f.id];
        if (f.field_type_code === 'file' && Array.isArray(val) && val.length > Math.max(1, f.max_files ?? 1)) {
          errors[f.id] = `«${f.label}» admite máximo ${Math.max(1, f.max_files ?? 1)} archivo(s).`;
        } else if ((f.is_required || isFilled(val)) && !isFieldFilled(f, val)) {
          errors[f.id] = `«${f.label}» es obligatorio.`;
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

export const indicatorProgress = (indicator: FormSection, state: AnswerState): IndicatorProgress => {
  let answered = 0;
  let total = 0;
  for (const q of activeQuestions(indicator, state.answers)) {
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
  const complete = answered > 0 && Object.keys(validateIndicator(indicator, state)).length === 0;
  return { answered, total, complete };
};

const percent = (done: number, all: number) => (all === 0 ? 0 : Math.round((done / all) * 100));

/** % de indicadores completos dentro de un conjunto de referencias. */
export const progressOf = (refs: IndicatorRef[], state: AnswerState): number =>
  percent(refs.filter((r) => indicatorProgress(r.indicator, state).complete).length, refs.length);

export const refsOfComponent = (refs: IndicatorRef[], componentId: string) =>
  refs.filter((r) => r.component.id === componentId);

export const refsOfVariable = (refs: IndicatorRef[], variableId: string) =>
  refs.filter((r) => r.variable.id === variableId);
