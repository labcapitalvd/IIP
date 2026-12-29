import {
  CardTemplate,
  FieldChoice,
  FieldTree,
  FormField,
  FormLoopReference,
  FormQuestion,
  FormSection,
  FormTree,
  IIPForm,
  QuestionDependency,
  QuestionKind,
  QuestionTree,
  SectionTree,
} from '../types';

/**
 * Modelo del formulario (igual que en la BD, `forms.section_types` C / V / I):
 *   Formulario → Componentes → Variables → Indicadores → Preguntas
 * Cada pregunta lleva un peso (`grading.criteria`) para la calificación manual; los pesos de
 * todas las preguntas del formulario deben sumar 100.
 * Una pregunta es simple (un campo) o bucle (tarjetas repetibles con varios campos).
 */

export const QUESTION_KINDS: { value: QuestionKind; label: string }[] = [
  { value: 'text', label: 'Texto' },
  { value: 'numeric', label: 'Numérica' },
  { value: 'single_choice', label: 'Selección única' },
  { value: 'multi_choice', label: 'Selección múltiple' },
  { value: 'boolean', label: 'Sí / No' },
  { value: 'file', label: 'Archivo (carga de documentos)' },
  { value: 'share_info', label: 'Brindar información' },
  { value: 'multi_field', label: 'Grupo de campos' },
  { value: 'loop', label: 'Bucle (tarjetas repetibles)' },
];

export type LoopFieldKind = FormField['field_type_code'] | 'share_info';

/** Tipos permitidos para los campos de una tarjeta de bucle. */
export const LOOP_FIELD_KINDS: { value: LoopFieldKind; label: string }[] = [
  { value: 'text', label: 'Texto' },
  { value: 'numeric', label: 'Numérica' },
  { value: 'date', label: 'Fecha' },
  { value: 'singlechoice', label: 'Selección única' },
  { value: 'multichoice', label: 'Selección múltiple' },
  { value: 'boolean', label: 'Sí / No' },
  { value: 'file', label: 'Archivo' },
  { value: 'share_info', label: 'Brindar información' },
];

export const kindToFieldType = (kind: Exclude<QuestionKind, 'loop' | 'share_info' | 'multi_field'>): FormField['field_type_code'] =>
  kind === 'single_choice' ? 'singlechoice' : kind === 'multi_choice' ? 'multichoice' : kind;

export const fieldTypeToKind = (t: FormField['field_type_code']): Exclude<QuestionKind, 'loop' | 'share_info' | 'multi_field'> =>
  t === 'singlechoice' ? 'single_choice' : t === 'multichoice' ? 'multi_choice' : (t === 'date' ? 'text' : t);

/** Devuelve hora (`HH:mm`) si fue hoy, o fecha corta (`14 dic`) si fue en otro día. */
export const formatShortSavedAt = (value: string | Date | null | undefined): string | null => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay
    ? d.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
};

let counter = 0;
export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const DEFAULT_MAX_FILE_SIZE = 5 * 1024 * 1024;
export const DEFAULT_MAX_FILES = 1;

export const parseExtensionsInput = (raw: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed) continue;
    const ext = trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
    if (!seen.has(ext)) {
      seen.add(ext);
      out.push(ext);
    }
  }
  return out;
};

export const isChoiceType = (t: FormField['field_type_code']) => t === 'singlechoice' || t === 'multichoice';

export const newChoice = (n: number): FieldChoice => ({ id: uid('ch'), code: `OP${n}`, label: `Opción ${n}` });

export const newField = (n: number, type: FormField['field_type_code'], label = ''): FormField => ({
  id: uid('f'),
  code: `F${n}`,
  label,
  field_type_id: `ft-${type}`,
  field_type_code: type,
  is_required: true,
  choices: isChoiceType(type) ? [newChoice(1), newChoice(2)] : undefined,
  unit: undefined,
  min_value: type === 'numeric' ? 0 : undefined,
  allowed_file_types: type === 'file' ? [] : undefined,
  custom_file_extensions: type === 'file' ? [] : undefined,
  max_file_size: type === 'file' ? DEFAULT_MAX_FILE_SIZE : undefined,
  max_files: type === 'file' ? DEFAULT_MAX_FILES : undefined,
});

const emptyCard = (code: string, label: string, fields: FormField[], repeatable: boolean): CardTemplate => ({
  id: uid('ct'),
  code: `CT_${code}`,
  label,
  is_repeatable: repeatable,
  field_groups: [{ id: uid('fg'), code: 'FG', label, fields }],
});

/** Crea una pregunta vacía del tipo indicado. `n` = posición dentro del indicador. */
export const newQuestion = (kind: QuestionKind, n: number): FormQuestion => {
  const code = `Q${n}`;
  const base = { id: uid('q'), code, label: '', help_text: '', question_kind: kind, is_required: true, depends_on: null as FormQuestion['depends_on'] };
  if (kind === 'loop') {
    return { ...base, card_template: emptyCard(code, 'Detalle', [{ ...newField(1, 'text', ''), is_card_title: true }], true) };
  }
  if (kind === 'share_info') {
    // «Brindar información»: respuesta Sí/No + soporte (archivo) siempre obligatorio.
    return {
      ...base,
      card_template: emptyCard(code, code, [newField(1, 'boolean'), newField(2, 'file', 'Soporte')], false),
    };
  }
  if (kind === 'multi_field') {
    return {
      ...base,
      card_template: emptyCard(code, code, [newField(1, 'text', ''), newField(2, 'text', '')], false),
    };
  }
  return { ...base, card_template: emptyCard(code, code, [newField(1, kindToFieldType(kind))], false) };
};

export const newIndicator = (variableCode: string, n: number): FormSection => ({
  id: uid('ind'),
  code: `${variableCode}_I${n}`,
  label: '',
  description: '',
  help_text: '',
  order_index: n,
  icon_name: 'Target',
  questions: [newQuestion('boolean', 1)],
});

export const newVariable = (componentCode: string, n: number): FormSection => {
  const code = `${componentCode}_V${n}`;
  return {
    id: uid('var'),
    code,
    label: '',
    description: '',
    help_text: '',
    order_index: n,
    icon_name: 'Layers',
    children: [newIndicator(code, 1)],
  };
};

export const newComponent = (n: number): FormSection => {
  const code = `C${n}`;
  return {
    id: uid('cmp'),
    code,
    label: '',
    description: '',
    help_text: '',
    order_index: n,
    icon_name: 'Building2',
    children: [newVariable(code, 1)],
  };
};

export const questionFields = (q: FormQuestion): FormField[] =>
  q.card_template.field_groups.flatMap((g) => g.fields);

/** «Brindar información» se guarda como dos campos: Sí/No + soporte (archivo). */
export const isShareInfoFields = (fields: { field_type_code: string }[]): boolean =>
  fields.length === 2 && fields[0].field_type_code === 'boolean' && fields[1].field_type_code === 'file';

/** Detecta si `fields[idx]` (boolean) y `fields[idx + 1]` (Soporte dependiente de Sí) forman un «Brindar información» en bucle. */
export const isLoopShareInfoPair = (fields: FormField[], idx: number): boolean => {
  const first = fields[idx];
  const second = fields[idx + 1];
  if (!first || !second) return false;
  if (first.field_type_code !== 'boolean' || second.field_type_code !== 'file') return false;
  const deps = second.dependencies ?? [];
  if (deps.length !== 1) return false;
  const dep = deps[0];
  if (dep.field_id !== first.id) return false;
  if ((dep.operator_code ?? 'eq') !== 'eq') return false;
  if (dep.value !== true && String(dep.value).toLowerCase() !== 'true') return false;
  const lbl = (second.label || '').trim().toLowerCase();
  return !lbl || lbl === 'soporte';
};

/** Verdadero cuando `fields[idx]` es el archivo interno de un «Brindar información» dentro de un bucle. */
export const isLoopShareInfoCompanion = (fields: FormField[], idx: number): boolean =>
  idx > 0 && isLoopShareInfoPair(fields, idx - 1);

/**
 * Construye el título legible de una ficha de bucle:
 * - Con prefijo (ej. «Estrategia de innovación») y campo título diligenciado: «Estrategia de innovación #1: 'valor'»
 * - Sin campo título marcado o con valor vacío: «Estrategia de innovación #1» (sin «:» ni comillas)
 */
export const formatLoopCardTitle = (
  baseLabel: string | null | undefined,
  index: number,
  rawTitleValue?: unknown
): string => {
  const rawPrefix = (baseLabel || '').trim();
  const prefix = rawPrefix && rawPrefix !== 'Detalle' ? rawPrefix : 'Registro';
  const numbered = `${prefix} #${index + 1}`;
  const val = typeof rawTitleValue === 'string' ? rawTitleValue.trim() : '';
  return val ? `${numbered}: '${val}'` : numbered;
};

/** Tipo efectivo de una pregunta (tolera datos antiguos sin `question_kind`). */
export const kindOf = (q: FormQuestion): QuestionKind => {
  if (q.question_kind) return q.question_kind;
  if (q.card_template.is_repeatable) return 'loop';
  const fields = questionFields(q);
  if (isShareInfoFields(fields)) return 'share_info';
  if (fields.length > 1) return 'multi_field';
  return fieldTypeToKind(fields[0]?.field_type_code ?? 'text');
};

/**
 * Numeración visible: preguntas simples 1, 2, 3…; un bucle que depende de la
 * pregunta N se numera N.1, N.2…
 */
export const numberQuestions = (questions: FormQuestion[]): Record<string, string> => {
  const out: Record<string, string> = {};
  const childCount: Record<string, number> = {};
  let n = 0;
  for (const q of questions) {
    const parent = q.depends_on && out[q.depends_on.question_id];
    if (parent) {
      childCount[q.depends_on!.question_id] = (childCount[q.depends_on!.question_id] || 0) + 1;
      out[q.id] = `${parent}.${childCount[q.depends_on!.question_id]}`;
    } else {
      out[q.id] = String(++n);
    }
  }
  return out;
};

export const getVariables = (component: FormSection): FormSection[] => component.children ?? [];
export const getIndicators = (variable: FormSection): FormSection[] => variable.children ?? [];

/** Todos los indicadores del formulario, en orden. */
export const allIndicators = (form: IIPForm): FormSection[] =>
  form.sections.flatMap((c) => getVariables(c).flatMap(getIndicators));

/** Todas las preguntas del formulario (soporta árbol C→V→I→Q y árbol aplanado por flattenForEntity). */
export const allQuestions = (form: IIPForm): FormQuestion[] => {
  const out: FormQuestion[] = [];
  const walk = (secs: FormSection[]) => {
    for (const s of secs) {
      if (s.questions?.length) out.push(...s.questions);
      if (s.children?.length) walk(s.children);
    }
  };
  walk(form.sections ?? []);
  return out;
};

export interface SourceCandidate {
  id: string;
  label: string;
  /** Ubicación legible: «Componente 1 · Variable 2 · Indicador 1». */
  path: string;
}

/** Referencias bucle normalizadas (soporta N referencias en `loop_references` o legacy `source_question_id`). */
export const questionLoopRefs = (q: FormQuestion): FormLoopReference[] => {
  if (q.loop_references && q.loop_references.length > 0) return q.loop_references;
  if (q.source_question_id) return [{ source_question_id: q.source_question_id, display_order: 0 }];
  return [];
};

/** Dependencias normalizadas (soporta múltiples en `dependencies` o legacy `depends_on`). */
export const questionDeps = (q: FormQuestion): QuestionDependency[] => {
  if (q.dependencies && q.dependencies.length > 0) return q.dependencies;
  if (q.depends_on) return [q.depends_on];
  return [];
};

/**
 * Preguntas bucle que `q` puede usar como origen de sus tarjetas: cualquier otro bucle del
 * formulario (de cualquier componente) que no dependa, directa o indirectamente, de `q`.
 */
export const sourceCandidates = (form: IIPForm, q: FormQuestion): SourceCandidate[] => {
  const all = new Map<string, FormQuestion>();
  const out: SourceCandidate[] = [];
  form.sections.forEach((c, ci) =>
    getVariables(c).forEach((v, vi) =>
      getIndicators(v).forEach((ind, ii) =>
        (ind.questions ?? []).forEach((x) => {
          all.set(x.id, x);
          if (kindOf(x) === 'loop' && x.id !== q.id)
            out.push({
              id: x.id,
              label: x.label.trim() || 'Sin enunciado',
              path: `Componente ${ci + 1} · Variable ${vi + 1} · Indicador ${ii + 1}`,
            });
        })
      )
    )
  );
  const dependsOnQ = (x: FormQuestion, visiting = new Set<string>()): boolean => {
    if (x.id === q.id) return true;
    if (visiting.has(x.id)) return false;
    visiting.add(x.id);
    for (const ref of questionLoopRefs(x)) {
      const src = all.get(ref.source_question_id);
      if (src && dependsOnQ(src, visiting)) return true;
    }
    return false;
  };
  return out.filter((c) => !dependsOnQ(all.get(c.id)!));
};

export const countComponents = (form: IIPForm): number => form.sections.length;
export const countVariables = (form: IIPForm): number =>
  form.sections.reduce((acc, c) => acc + getVariables(c).length, 0);
export const countIndicators = (form: IIPForm): number => allIndicators(form).length;
export const countQuestions = (form: IIPForm): number => allQuestions(form).length;

/* ------------------------------ Pesos ------------------------------ */

export const TARGET_WEIGHT = 100;

const cents = (n: number | undefined) => Math.round((Number(n) || 0) * 100);

/** Suma de pesos de las preguntas de una sección (recursiva). */
export const sectionWeight = (section: FormSection): number =>
  ((section.questions ?? []).reduce((a, q) => a + cents(q.weight), 0) +
    (section.children ?? []).reduce((a, c) => a + sectionWeight(c) * 100, 0)) /
  100;

export const formWeight = (form: IIPForm): number => form.sections.reduce((a, c) => a + sectionWeight(c), 0);

export const weightIsComplete = (total: number) => Math.abs(total - TARGET_WEIGHT) < 0.005;

export const formatWeight = (n: number) => `${+n.toFixed(2)}`;

/** Reparte `target` en `n` partes de centésimas que suman exactamente `target`. */
const evenCents = (n: number, targetCents: number): number[] => {
  if (!n) return [];
  const base = Math.floor(targetCents / n);
  const extra = targetCents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
};

/** Escala proporcionalmente los pesos actuales para que sumen 100 (o reparte parejo si todos son 0). */
export const scaleWeightsTo100 = (form: IIPForm): IIPForm => {
  const copy = structuredClone(form);
  const qs = allQuestions(copy);
  const targetCents = TARGET_WEIGHT * 100;
  const total = qs.reduce((a, q) => a + cents(q.weight), 0);
  if (!qs.length) return copy;
  let result: number[];
  if (total === 0) {
    result = evenCents(qs.length, targetCents);
  } else {
    const raw = qs.map((q) => (cents(q.weight) / total) * targetCents);
    result = raw.map(Math.floor);
    let left = targetCents - result.reduce((a, b) => a + b, 0);
    [...raw.keys()]
      .sort((x, y) => raw[y] - Math.floor(raw[y]) - (raw[x] - Math.floor(raw[x])))
      .forEach((idx) => {
        if (left-- > 0) result[idx] += 1;
      });
  }
  qs.forEach((q, i) => (q.weight = result[i] / 100));
  return copy;
};

/** Reparte 100 en partes iguales entre todas las preguntas del formulario. */
export const distributeWeightsEvenly = (form: IIPForm): IIPForm => {
  const copy = structuredClone(form);
  const qs = allQuestions(copy);
  const parts = evenCents(qs.length, TARGET_WEIGHT * 100);
  qs.forEach((q, i) => (q.weight = parts[i] / 100));
  return copy;
};

/**
 * Lleva formularios con formatos anteriores al modelo actual. Es idempotente:
 *  - Dimensión → Criterio (pregunta con N campos)      → Componente → Variable → Indicador → Preguntas
 *  - Variable → Indicador → Preguntas (sin Componente) → se agrupa en un «Componente 1»
 */
const migrateLegacyDimension = (sec: FormSection): FormSection => {
  const indicators: FormSection[] = (sec.questions ?? []).map((legacy, i) => {
    const fields = questionFields(legacy);
    const repeatable = !!legacy.card_template.is_repeatable;
    const questions: FormQuestion[] = repeatable
      ? [{ ...legacy, question_kind: 'loop', is_required: true, depends_on: null }]
      : fields.map((f, k) => ({
          id: `${legacy.id}-${k + 1}`,
          code: `Q${k + 1}`,
          label: f.label,
          help_text: f.help_text,
          question_kind: fieldTypeToKind(f.field_type_code),
          is_required: f.is_required,
          depends_on: null,
          card_template: emptyCard(`Q${k + 1}`, f.label, [f], false),
        }));
    return {
      id: legacy.id,
      code: `${sec.code}_I${i + 1}`.slice(0, 50),
      label: legacy.label,
      description: legacy.description ?? '',
      help_text: '',
      order_index: i + 1,
      icon_name: sec.icon_name ?? 'Target',
      questions,
    };
  });
  return { ...sec, questions: undefined, children: indicators };
};

/** Una raíz es una Variable (formato sin Componente) si sus hijos son Indicadores (tienen preguntas, no hijos). */
const isVariableRoot = (sec: FormSection) =>
  !!sec.children?.length && sec.children.every((c) => !c.children?.length);

export const migrateForm = (form: IIPForm): IIPForm => {
  const roots = form.sections.map((sec) =>
    !sec.children?.length && sec.questions?.length ? migrateLegacyDimension(sec) : sec
  );
  if (!roots.some(isVariableRoot)) return { ...form, sections: roots };
  // Formato sin Componente: todas las variables raíz pasan a un único «Componente 1».
  const variables = roots.filter(isVariableRoot);
  const others = roots.filter((r) => !isVariableRoot(r));
  const component: FormSection = {
    id: uid('cmp'),
    code: 'C1',
    label: 'Componente 1',
    description: '',
    help_text: '',
    order_index: 1,
    icon_name: 'Building2',
    children: variables,
  };
  return { ...form, sections: [component, ...others] };
};

/**
 * Vista para el portal de entidades (aún con el diseño anterior): cada Variable (de
 * cualquier Componente) agrupa en `questions` las preguntas de todos sus Indicadores.
 */
export const flattenForEntity = (form: IIPForm): IIPForm => ({
  ...form,
  sections: form.sections.flatMap((c) =>
    getVariables(c).map((v) => ({
      ...v,
      children: undefined,
      questions: [
        ...(v.questions ?? []).map((q) => ({ ...q, indicator_id: v.id })),
        ...getIndicators(v).flatMap((i) => (i.questions ?? []).map((q) => ({ ...q, indicator_id: i.id }))),
      ],
    }))
  ),
});

export interface FormIssue {
  message: string;
  /** Índices del componente / variable / indicador y id de la pregunta con el problema. */
  c: number;
  v: number | null;
  i: number | null;
  questionId?: string;
}

export interface FormCheckItem extends FormIssue {
  id: string;
  severity: 'error' | 'warning';
}

const isChoiceValueValid = (field: FormField, expected: boolean | string | string[]): boolean => {
  if (field.field_type_code === 'boolean') return typeof expected === 'boolean';
  if (!isChoiceType(field.field_type_code)) return false;
  const choices = field.choices ?? [];
  if (choices.length === 0) return false;
  const vals = Array.isArray(expected) ? expected : [expected];
  if (vals.length === 0) return false;
  return vals.every((v) => typeof v === 'string' && choices.some((c) => c.code === v || c.id === v));
};

/**
 * Análisis completo de errores (bloqueantes al guardar) y advertencias de configuración (HU-42a).
 * No reporta como advertencia opciones "Otro" sin texto adicional ni bucles sin `is_card_title`.
 */
export const analyzeFormConfig = (form: IIPForm): FormCheckItem[] => {
  const items: FormCheckItem[] = [];
  const push = (
    severity: 'error' | 'warning',
    message: string,
    c: number,
    v: number | null,
    i: number | null,
    questionId?: string
  ) => {
    items.push({
      id: `${severity}-${c}-${v ?? 'x'}-${i ?? 'x'}-${questionId ?? 'x'}-${items.length}`,
      severity,
      message,
      c,
      v,
      i,
      questionId,
    });
  };

  const byId = new Map<string, FormQuestion>();
  const allQs = allQuestions(form);
  allQs.forEach((q) => byId.set(q.id, q));

  const hasLoopCycle = (start: FormQuestion): boolean => {
    const visiting = new Set<string>();
    const dfs = (node: FormQuestion): boolean => {
      if (visiting.has(node.id)) return true;
      visiting.add(node.id);
      for (const ref of questionLoopRefs(node)) {
        const src = byId.get(ref.source_question_id);
        if (src && dfs(src)) return true;
      }
      visiting.delete(node.id);
      return false;
    };
    return dfs(start);
  };
  const hasDepCycle = (start: FormQuestion): boolean => {
    const visiting = new Set<string>();
    const dfs = (node: FormQuestion): boolean => {
      if (visiting.has(node.id)) return true;
      visiting.add(node.id);
      for (const dep of questionDeps(node)) {
        const parent = byId.get(dep.question_id);
        if (parent && dfs(parent)) return true;
      }
      visiting.delete(node.id);
      return false;
    };
    return dfs(start);
  };

  // Detectar preguntas con condición imposible (directa o encadenada a otra imposible, con punto fijo acotado).
  const isSingleQuestionDepBad = (
    dep: QuestionDependency,
    depMode: 'AND' | 'OR',
    siblings: QuestionDependency[],
    impossibleSet: Set<string>
  ): boolean => {
    const parent = byId.get(dep.question_id);
    if (!parent) return true;
    const pf = dep.field_id
      ? questionFields(parent).find((x) => x.id === dep.field_id)
      : questionFields(parent)[0];
    if (!pf || !isChoiceValueValid(pf, dep.value)) return true;
    if (impossibleSet.has(parent.id)) return true;
    if (depMode === 'AND' && (pf.field_type_code === 'boolean' || pf.field_type_code === 'singlechoice')) {
      const sameParent = siblings.filter((s) => s.question_id === dep.question_id && (s.field_id ?? pf.id) === pf.id);
      if (sameParent.length > 1 && new Set(sameParent.map((s) => String(s.value))).size > 1) return true;
    }
    return false;
  };

  const impossibleQuestions = new Set<string>();
  for (let pass = 0; pass <= allQs.length; pass++) {
    let changed = false;
    for (const q of allQs) {
      if (impossibleQuestions.has(q.id)) continue;
      const deps = questionDeps(q);
      if (deps.length === 0) continue;
      const mode = q.dependency_mode ?? 'AND';
      const badList = deps.map((d) => isSingleQuestionDepBad(d, mode, deps, impossibleQuestions));
      const isBad = mode === 'OR' ? badList.every(Boolean) : badList.some(Boolean);
      if (isBad) {
        impossibleQuestions.add(q.id);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const impossibleLocalFields = (qFields: FormField[]): Set<string> => {
    const fById = new Map(qFields.map((f) => [f.id, f]));
    const badSet = new Set<string>();
    const isSingleFieldDepBad = (
      fd: NonNullable<FormField['dependencies']>[number],
      mode: 'AND' | 'OR',
      siblings: NonNullable<FormField['dependencies']>
    ): boolean => {
      const pf = fById.get(fd.field_id);
      if (!pf || !isChoiceValueValid(pf, fd.value)) return true;
      if (badSet.has(pf.id)) return true;
      if (mode === 'AND' && (pf.field_type_code === 'boolean' || pf.field_type_code === 'singlechoice')) {
        const same = siblings.filter((s) => s.field_id === fd.field_id);
        if (same.length > 1 && new Set(same.map((s) => String(s.value))).size > 1) return true;
      }
      return false;
    };
    for (let pass = 0; pass <= qFields.length; pass++) {
      let changed = false;
      for (const f of qFields) {
        if (badSet.has(f.id)) continue;
        const fdeps = f.dependencies ?? [];
        if (fdeps.length === 0) continue;
        const mode = f.dependency_mode ?? 'AND';
        const badList = fdeps.map((fd) => isSingleFieldDepBad(fd, mode, fdeps));
        const isBad = mode === 'OR' ? badList.every(Boolean) : badList.some(Boolean);
        if (isBad) {
          badSet.add(f.id);
          changed = true;
        }
      }
      if (!changed) break;
    }
    return badSet;
  };

  if (!form.sections.length) {
    push('error', 'El formulario necesita al menos un componente.', 0, null, null);
    return items;
  }

  const labelOk = (s: string | undefined | null) => !!s && s.trim().length > 0 && s.length <= 255;
  for (const [ci, c] of form.sections.entries()) {
    const cn = `Componente ${ci + 1}`;
    if (!labelOk(c.label)) push('error', `${cn}: el nombre es obligatorio (máx. 255 caracteres).`, ci, null, null);
    const vars = getVariables(c);
    if (!vars.length) push('error', `${cn}: agregue al menos una variable.`, ci, null, null);
    for (const [vi, v] of vars.entries()) {
      const vn = `${cn}, variable ${ci + 1}.${vi + 1}`;
      if (!labelOk(v.label)) push('error', `${vn}: el nombre es obligatorio (máx. 255 caracteres).`, ci, vi, null);
      const inds = getIndicators(v);
      if (!inds.length) push('error', `${vn}: agregue al menos un indicador.`, ci, vi, null);
      for (const [ii, ind] of inds.entries()) {
        const inn = `${vn}, indicador ${ci + 1}.${vi + 1}.${ii + 1}`;
        const add = (sev: 'error' | 'warning', message: string, questionId?: string) =>
          push(sev, message, ci, vi, ii, questionId);
        if (!labelOk(ind.label)) add('error', `${inn}: el nombre es obligatorio (máx. 255 caracteres).`);
        const qs = ind.questions ?? [];
        if (!qs.length) add('error', `${inn}: agregue al menos una pregunta.`);
        const nums = numberQuestions(qs);
        for (const q of qs) {
          const qn = `${inn}, pregunta ${nums[q.id]}`;
          if (!labelOk(q.label)) add('error', `${qn}: el enunciado es obligatorio (máx. 255 caracteres).`, q.id);
          const w = Number(q.weight ?? 0);
          if (!Number.isFinite(w) || w < 0 || w > TARGET_WEIGHT)
            add('error', `${qn}: el peso debe estar entre 0 y ${TARGET_WEIGHT}.`, q.id);
          else if (cents(w) !== w * 100 && Math.abs(cents(w) - w * 100) > 1e-6)
            add('error', `${qn}: el peso admite máximo 2 decimales.`, q.id);
          if ((q.grading_guide ?? '').length > 4096) add('error', `${qn}: la guía de calificación es demasiado larga.`, q.id);

          const kind = kindOf(q);
          const fields = questionFields(q);
          const deps = questionDeps(q);
          const depMode = q.dependency_mode ?? 'AND';
          const seenDepPairs = new Set<string>();
          const seenBoolOrSingle = new Set<string>();
          for (const dep of deps) {
            const parent = byId.get(dep.question_id);
            if (!parent || parent.id === q.id) {
              add('error', `${qn}: la pregunta origen de la dependencia no existe o es la misma pregunta.`, q.id);
              continue;
            }
            const pk = kindOf(parent);
            const pairKey = `${dep.question_id}::${String(dep.value)}`;
            if (seenDepPairs.has(pairKey)) {
              add('error', `${qn}: tiene reglas de dependencia duplicadas sobre la misma pregunta y valor.`, q.id);
            }
            seenDepPairs.add(pairKey);
            if ((pk === 'boolean' || (pk === 'single_choice' && depMode === 'AND')) && seenBoolOrSingle.has(dep.question_id)) {
              add(
                'error',
                `${qn}: no puede combinar múltiples condiciones sobre la misma pregunta (${pk === 'boolean' ? 'Sí/No' : 'selección única en modo AND'}).`,
                q.id
              );
            }
            seenBoolOrSingle.add(dep.question_id);
          }
          if (deps.length > 0 && hasDepCycle(q)) {
            add('error', `${qn}: las dependencias de visibilidad forman un ciclo.`, q.id);
          }
          if (q.is_required !== false && impossibleQuestions.has(q.id)) {
            add('warning', `${qn}: es obligatoria pero su condición de visibilidad nunca se cumple.`, q.id);
          }

          if (kind === 'loop') {
            const ct = q.card_template;
            if (ct.min_entries != null && ct.min_entries < 0) add('error', `${qn}: el mínimo de registros no puede ser negativo.`, q.id);
            if (ct.max_entries != null && ct.max_entries < 1) add('error', `${qn}: el máximo de registros debe ser al menos 1.`, q.id);
            if (ct.min_entries != null && ct.max_entries != null && ct.max_entries < ct.min_entries)
              add('error', `${qn}: el máximo de registros no puede ser menor que el mínimo.`, q.id);
            const refs = questionLoopRefs(q);
            const seenRefs = new Set<string>();
            for (const ref of refs) {
              if (seenRefs.has(ref.source_question_id)) {
                add('error', `${qn}: no puede referenciar la misma pregunta bucle dos veces.`, q.id);
              }
              seenRefs.add(ref.source_question_id);
              const src = byId.get(ref.source_question_id);
              if (!src || kindOf(src) !== 'loop' || src.id === q.id)
                add('error', `${qn}: la pregunta origen de las tarjetas no existe o no es una pregunta bucle.`, q.id);
            }
            if (refs.length > 0 && hasLoopCycle(q)) {
              add('error', `${qn}: las preguntas origen forman un ciclo.`, q.id);
            }
            if (!fields.length) add('error', `${qn}: agregue al menos un campo a la tarjeta.`, q.id);
            else if (q.is_required !== false && fields.every((f, fi) => !f.is_required || isLoopShareInfoCompanion(fields, fi))) {
              add('warning', `${qn}: el bucle es obligatorio pero no tiene ningún subcampo obligatorio.`, q.id);
            }
          }

          const isMultiGroup = kind === 'loop' || kind === 'multi_field';
          const badLocalSet = isMultiGroup ? impossibleLocalFields(fields) : new Set<string>();
          for (const f of fields) {
            if (isMultiGroup && (f.dependencies?.length ?? 0) > 0) {
              const fById = new Map(fields.map((x) => [x.id, x]));
              const fMode = f.dependency_mode ?? 'AND';
              const seenFPairs = new Set<string>();
              const seenFSingle = new Set<string>();
              for (const fdep of f.dependencies ?? []) {
                const pf = fById.get(fdep.field_id);
                if (!pf || pf.id === f.id) {
                  add('error', `${qn}: el campo origen de la dependencia interna no existe en el bucle o es el mismo campo.`, q.id);
                  continue;
                }
                const fk = pf.field_type_code;
                const pKey = `${fdep.field_id}::${String(fdep.value)}`;
                if (seenFPairs.has(pKey)) {
                  add('error', `${qn}: el campo «${f.label || f.code}» tiene reglas internas duplicadas.`, q.id);
                }
                seenFPairs.add(pKey);
                if ((fk === 'boolean' || (fk === 'singlechoice' && fMode === 'AND')) && seenFSingle.has(fdep.field_id)) {
                  add(
                    'error',
                    `${qn}: el campo «${f.label || f.code}» no puede combinar múltiples condiciones sobre el mismo campo del bucle.`,
                    q.id
                  );
                }
                seenFSingle.add(fdep.field_id);
              }
              const fVisiting = new Set<string>();
              const fVisited = new Set<string>();
              const hasFieldCycle = (fid: string): boolean => {
                if (fVisiting.has(fid)) return true;
                if (fVisited.has(fid)) return false;
                fVisiting.add(fid);
                const node = fById.get(fid);
                for (const fd of node?.dependencies ?? []) {
                  if (fById.has(fd.field_id) && hasFieldCycle(fd.field_id)) return true;
                }
                fVisiting.delete(fid);
                fVisited.add(fid);
                return false;
              };
              if (hasFieldCycle(f.id)) {
                add('error', `${qn}: las dependencias internas del bucle forman un ciclo.`, q.id);
              }
              if (f.is_required && badLocalSet.has(f.id)) {
                add('warning', `${qn}: el subcampo obligatorio «${f.label || f.code}» tiene una condición interna que nunca se cumple.`, q.id);
              }
            }
            if (isMultiGroup && !labelOk(f.label)) add('error', `${qn}: todos los campos necesitan nombre.`, q.id);
            if (f.field_type_code === 'file') {
              if (!f.allowed_file_types?.length && !f.custom_file_extensions?.length) {
                add('error', `${qn}: seleccione o indique al menos una extensión de archivo permitida.`, q.id);
              }
              for (const ext of f.custom_file_extensions ?? []) {
                if (!/^\.[a-z0-9]{1,15}$/i.test(ext)) {
                  add('error', `${qn}: extensión no válida «${ext}». Use formato .xxx separado por comas (ej. .csv, .sav).`, q.id);
                }
              }
              if (!f.max_file_size || f.max_file_size <= 0) add('error', `${qn}: indique el tamaño máximo del archivo.`, q.id);
              if (!f.max_files || f.max_files < 1) add('error', `${qn}: indique la cantidad máxima de archivos (mínimo 1).`, q.id);
            }
            if (f.field_type_code === 'numeric') {
              if (!f.unit?.trim()) add('error', `${qn}: indique la unidad de la pregunta numérica.`, q.id);
              if (f.max_value != null && f.max_value < (f.min_value ?? 0))
                add('error', `${qn}: el máximo no puede ser menor que el mínimo.`, q.id);
              if (f.numeric_kind !== 'integer' && f.decimals != null && (f.decimals < 1 || f.decimals > 6 || !Number.isInteger(f.decimals)))
                add('error', `${qn}: los decimales permitidos deben ser un entero entre 1 y 6.`, q.id);
            }
            if (f.field_type_code === 'multichoice' && f.choices!.filter((ch) => ch.is_exclusive).length > 0 && f.choices!.length < 3)
              add('warning', `${qn}: una opción excluyente solo tiene sentido con al menos 3 opciones.`, q.id);
            if (isChoiceType(f.field_type_code) && (f.choices?.length ?? 0) < 2)
              add('error', `${qn}: la selección necesita al menos 2 opciones.`, q.id);
            if (isChoiceType(f.field_type_code) && f.choices!.some((ch) => !labelOk(ch.label)))
              add('error', `${qn}: todas las opciones necesitan texto.`, q.id);
          }
        }
      }
    }
  }
  const total = formWeight(form);
  if (!weightIsComplete(total)) {
    push(
      'warning',
      `Los pesos de las preguntas suman ${formatWeight(total)} de ${TARGET_WEIGHT}. Puede guardar el borrador, pero deberán sumar exactamente ${TARGET_WEIGHT} antes de habilitar o cerrar el formulario.`,
      0,
      null,
      null
    );
  }
  return items;
};

/**
 * Validación previa al guardado. Devuelve el primer error bloqueante (con su ubicación) o null.
 * Los pesos incompletos se reportan como advertencia para permitir guardar borradores parciales.
 */
export const findFormIssue = (form: IIPForm): FormIssue | null => {
  const firstError = analyzeFormConfig(form).find((item) => item.severity === 'error');
  if (!firstError) return null;
  const { message, c, v, i, questionId } = firstError;
  return { message, c, v, i, questionId };
};

export const validateForm = (form: IIPForm): string | null => findFormIssue(form)?.message ?? null;

const FIELD_TYPE_API: Record<FormField['field_type_code'], string> = {
  boolean: 'boolean',
  text: 'text',
  numeric: 'numeric',
  date: 'date',
  singlechoice: 'single_choice',
  multichoice: 'multi_choice',
  file: 'file',
};

/** IIPForm → cuerpo de POST /public/forms (CreateFormRequest del Core). */
export const toCreateFormRequest = (form: IIPForm) => {
  const codeOfQuestion = new Map<string, string>();
  const questionById = new Map<string, FormQuestion>();
  allIndicators(form).forEach((ind) =>
    (ind.questions ?? []).forEach((q) => {
      codeOfQuestion.set(q.id, q.code);
      questionById.set(q.id, q);
    })
  );
  const questionReq = (q: FormQuestion, order: number) => {
    const kind = kindOf(q);
    const deps = questionDeps(q)
      .map((d) => {
        const parent = questionById.get(d.question_id);
        if (!parent) return null;
        const pFields = questionFields(parent);
        const pField = d.field_id ? pFields.find((f) => f.id === d.field_id) : pFields[0];
        return {
          question_code: parent.code,
          field_code: pField?.code ?? null,
          operator_code: d.operator_code ?? 'eq',
          expected_value: d.value,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const refs =
      kind === 'loop'
        ? questionLoopRefs(q)
            .map((r) => {
              const src = questionById.get(r.source_question_id);
              if (!src) return null;
              const srcFields = questionFields(src);
              const condField = r.condition_field_id
                ? srcFields.find((f) => f.id === r.condition_field_id)
                : undefined;
              const condChoice =
                condField && r.condition_choice_id
                  ? (condField.choices ?? []).find((c) => c.id === r.condition_choice_id)
                  : undefined;
              return {
                source_question_code: src.code,
                condition_field_code: condField?.code ?? null,
                condition_choice_code: condChoice?.code ?? null,
                condition_value: r.condition_value ?? null,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
        : [];

    const qFieldsById = new Map(questionFields(q).map((f) => [f.id, f]));
    return {
      code: q.code,
      label: q.label,
      description: q.description ?? null,
      helper: q.help_text || null,
      required: q.is_required ?? true,
      is_loop: kind === 'loop',
      display_order: order,
      weight: Number((q.weight ?? 0).toFixed(2)),
      grading_guide: q.grading_guide?.trim() || null,
      depends_on: deps[0] ?? null,
      dependencies: deps,
      dependency_mode: q.dependency_mode ?? 'AND',
      source_question_code: refs[0]?.source_question_code ?? null,
      source_question_codes: refs.map((r) => r.source_question_code),
      loop_references: refs,
      card_template: {
        code: q.card_template.code,
        label: q.card_template.label || q.label,
        description: null,
        helper: null,
        min_entries: kind === 'loop' ? (q.card_template.min_entries ?? null) : null,
        max_entries: kind === 'loop' ? (q.card_template.max_entries ?? null) : null,
        field_groups: q.card_template.field_groups.map((g, gi) => ({
          code: g.code,
          label: g.label || q.label,
          description: null,
          display_order: gi,
          fields: g.fields.map((f, fi) => ({
            code: f.code,
            label: f.label || q.label,
            description: f.help_text || null,
            required: f.is_required,
            field_type_code: FIELD_TYPE_API[f.field_type_code],
            display_order: fi,
            allowed_file_type_codes: f.field_type_code === 'file' ? (f.allowed_file_types ?? []) : [],
            custom_file_extensions: f.field_type_code === 'file' ? (f.custom_file_extensions ?? []) : [],
            max_file_size: f.field_type_code === 'file' ? (f.max_file_size ?? null) : null,
            max_files: f.field_type_code === 'file' ? (f.max_files ?? DEFAULT_MAX_FILES) : null,
            unit: f.field_type_code === 'numeric' ? (f.unit?.trim() || null) : null,
            min_value: f.field_type_code === 'numeric' ? (f.min_value ?? 0) : null,
            max_value: f.field_type_code === 'numeric' ? (f.max_value ?? null) : null,
            numeric_kind: f.field_type_code === 'numeric' ? (f.numeric_kind ?? 'decimal') : null,
            decimals: f.field_type_code === 'numeric' && f.numeric_kind !== 'integer' ? (f.decimals ?? null) : null,
            max_choices: f.field_type_code === 'multichoice' ? (f.max_choices ?? null) : null,
            is_card_title: f.field_type_code === 'text' ? Boolean(f.is_card_title) : false,
            dependency_mode: kind === 'loop' ? (f.dependency_mode ?? 'AND') : 'AND',
            dependencies:
              kind === 'loop'
                ? (f.dependencies ?? [])
                    .map((fd) => {
                      const pf = qFieldsById.get(fd.field_id);
                      if (!pf) return null;
                      return {
                        depends_on_field_code: pf.code,
                        operator_code: fd.operator_code ?? 'eq',
                        expected_value: fd.value,
                      };
                    })
                    .filter((x): x is NonNullable<typeof x> => x !== null)
                : [],
            field_choices: (f.choices ?? []).map((c, ci) => ({
              code: c.code,
              label: c.label,
              description: null,
              display_order: ci,
              is_exclusive: f.field_type_code === 'multichoice' ? Boolean(c.is_exclusive) : false,
              text_input: c.text_input
                ? {
                    is_required: Boolean(c.text_input.is_required),
                    placeholder: c.text_input.placeholder?.trim() || null,
                    max_length: c.text_input.max_length ?? null,
                  }
                : null,
            })),
          })),
        })),
      },
    };
  };

  const LEVELS = ['C', 'V', 'I'] as const;
  const sectionReq = (s: FormSection, order: number, depth: 0 | 1 | 2): any => ({
    code: s.code,
    label: s.label,
    description: s.description || null,
    helper: s.help_text || null,
    icon: s.icon_name || null,
    display_order: order,
    section_type_code: LEVELS[depth],
    // Solo los indicadores (nivel 2) tienen preguntas; componentes y variables solo hijos.
    questions: depth === 2 ? (s.questions ?? []).map((q, i) => questionReq(q, i)) : [],
    children: depth < 2 ? (s.children ?? []).map((c, i) => sectionReq(c, i, (depth + 1) as 1 | 2)) : [],
  });

  return {
    code: form.code,
    label: form.label,
    description: form.description,
    year: form.year || null,
    version: form.version || null,
    is_active: form.is_active,
    sections: form.sections.map((c, i) => sectionReq(c, i, 0)),
  };
};

const FIELD_TYPE_UI: Record<string, FormField['field_type_code']> = {
  single_choice: 'singlechoice',
  multi_choice: 'multichoice',
};

/** Árbol de GET /public/forms/{id} → IIPForm. Inverso de toCreateFormRequest. */
export const fromFormTree = (tree: FormTree): IIPForm => {
  const field = (f: FieldTree): FormField => {
    const type = FIELD_TYPE_UI[f.field_type_code] ?? (f.field_type_code as FormField['field_type_code']);
    return {
      id: f.id,
      code: f.code,
      label: f.label,
      field_type_id: `ft-${type}`,
      field_type_code: type,
      is_required: f.required,
      help_text: f.description ?? undefined,
      choices: isChoiceType(type)
        ? f.field_choices.map((c: any) => ({
            id: c.id,
            code: c.code,
            label: c.label,
            text_input: c.text_input ?? undefined,
            is_exclusive: Boolean(c.is_exclusive),
          }))
        : undefined,
      allowed_file_types: type === 'file' ? f.allowed_file_type_codes : undefined,
      custom_file_extensions: type === 'file' ? [] : undefined,
      max_file_size: type === 'file' ? (f.max_file_size ?? DEFAULT_MAX_FILE_SIZE) : undefined,
      max_files: type === 'file' ? (f.max_files ?? DEFAULT_MAX_FILES) : undefined,
      unit: type === 'numeric' ? (f.unit ?? undefined) : undefined,
      min_value: type === 'numeric' ? (f.min_value ?? 0) : undefined,
      max_value: type === 'numeric' ? (f.max_value ?? undefined) : undefined,
      numeric_kind: type === 'numeric' ? (f.numeric_kind === 'integer' ? 'integer' : 'decimal') : undefined,
      decimals: type === 'numeric' ? (f.decimals ?? undefined) : undefined,
      max_choices: type === 'multichoice' ? (f.max_choices ?? null) : undefined,
      is_card_title: type === 'text' ? Boolean(f.is_card_title) : false,
      dependency_mode: f.dependency_mode === 'OR' ? 'OR' : 'AND',
      dependencies: (f.dependencies ?? []).map((fd) => ({
        field_id: fd.field_id,
        operator_code: fd.operator_code ?? 'eq',
        value: fd.expected_value,
      })),
    };
  };

  const question = (q: QuestionTree, i: number): FormQuestion => {
    const groups = q.card_template?.field_groups ?? [];
    const firstType = groups[0]?.fields[0] ? field(groups[0].fields[0]).field_type_code : 'text';
    return {
      id: q.id,
      code: q.code,
      label: q.label,
      description: q.description,
      help_text: q.helper ?? '',
      order_index: i + 1,
      weight: q.weight ?? 0,
      grading_guide: q.grading_guide ?? '',
      question_kind: q.is_loop
        ? 'loop'
        : isShareInfoFields(groups.flatMap((g) => g.fields.map(field)))
          ? 'share_info'
          : groups.flatMap((g) => g.fields).length > 1
            ? 'multi_field'
            : fieldTypeToKind(firstType),
      is_required: q.required,
      depends_on: q.depends_on
        ? {
            question_id: q.depends_on.question_id,
            field_id: q.depends_on.field_id ?? null,
            operator_code: q.depends_on.operator_code ?? 'eq',
            value: q.depends_on.expected_value,
          }
        : null,
      dependencies: (q.dependencies ?? (q.depends_on ? [q.depends_on] : [])).map((d) => ({
        question_id: d.question_id,
        field_id: d.field_id ?? null,
        operator_code: d.operator_code ?? 'eq',
        value: d.value ?? (d as any).expected_value,
      })),
      dependency_mode: q.dependency_mode ?? 'AND',
      source_question_id: q.source_question_id ?? null,
      loop_references: (
        q.loop_references && q.loop_references.length > 0
          ? q.loop_references
          : q.source_question_id
            ? [{ id: q.source_question_id, source_question_id: q.source_question_id, display_order: 0 }]
            : []
      ).map((r) => ({
        id: r.id,
        source_question_id: r.source_question_id,
        display_order: r.display_order ?? 0,
        condition_field_id: r.condition_field_id ?? null,
        condition_choice_id: r.condition_choice_id ?? null,
        condition_value: r.condition_value ?? null,
      })),
      card_template: {
        id: q.card_template?.id ?? uid('ct'),
        code: q.card_template?.code ?? `CT_${q.code}`,
        label: q.card_template?.label ?? q.label,
        is_repeatable: q.is_loop,
        min_entries: q.is_loop ? (q.card_template?.min_entries ?? undefined) : undefined,
        max_entries: q.is_loop ? (q.card_template?.max_entries ?? undefined) : undefined,
        field_groups: groups.map((g) => ({ id: g.id, code: g.code, label: g.label, fields: g.fields.map(field) })),
      },
    };
  };

  const section = (s: SectionTree, i: number): FormSection => ({
    id: s.id,
    code: s.code,
    label: s.label,
    description: s.description ?? '',
    help_text: s.helper ?? '',
    order_index: i + 1,
    icon_name: s.icon ?? undefined,
    questions: s.questions.map(question),
    children: s.children.length ? s.children.map(section) : undefined,
  });

  return migrateForm({
    id: tree.id,
    code: tree.code,
    label: tree.label,
    description: tree.description,
    year: tree.year ?? new Date(tree.updated_at).getFullYear(),
    version: tree.version ?? '1.0',
    is_active: tree.is_active,
    sections: tree.sections.map(section),
    is_synced_to_backend: true,
    updated_at: tree.updated_at,
  });
};

export const unpackSingleChoice = (v: unknown): { choiceId: string; otherText: string } => {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'choice_id' in v) {
    const obj = v as { choice_id?: unknown; other_text?: unknown };
    return {
      choiceId: obj.choice_id ? String(obj.choice_id) : '',
      otherText: typeof obj.other_text === 'string' ? obj.other_text : '',
    };
  }
  return { choiceId: v === undefined || v === null ? '' : String(v), otherText: '' };
};

export const unpackMultiChoice = (v: unknown): { choiceIds: string[]; otherTexts: Record<string, string> } => {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'choice_ids' in v) {
    const obj = v as { choice_ids?: unknown; other_texts?: unknown };
    const ids = Array.isArray(obj.choice_ids) ? obj.choice_ids.map(String) : [];
    const texts =
      obj.other_texts && typeof obj.other_texts === 'object'
        ? (obj.other_texts as Record<string, string>)
        : {};
    return { choiceIds: ids, otherTexts: texts };
  }
  if (Array.isArray(v)) return { choiceIds: v.map(String), otherTexts: {} };
  if (v === undefined || v === null || v === '') return { choiceIds: [], otherTexts: {} };
  return { choiceIds: [String(v)], otherTexts: {} };
};

/**
 * Reasigna códigos estables por posición (C1, C1_V1, C1_V1_I1, Q1, F1, OP1…), únicos dentro
 * de su contenedor como exige el backend. Las dependencias usan ids, no códigos.
 */
export const normalizeCodes = (form: IIPForm): IIPForm => ({
  ...form,
  sections: form.sections.map((c, ci) => {
    const ccode = `C${ci + 1}`;
    return {
      ...c,
      code: ccode,
      order_index: ci + 1,
      children: getVariables(c).map((v, vi) => {
        const vcode = `${ccode}_V${vi + 1}`;
        return {
          ...v,
          code: vcode,
          order_index: vi + 1,
          children: getIndicators(v).map((ind, ii) => ({
            ...ind,
            code: `${vcode}_I${ii + 1}`,
            order_index: ii + 1,
            questions: (ind.questions ?? []).map((q, qi) => {
              // Único en todo el formulario: otras preguntas lo usan como pregunta origen.
              const qcode = `${vcode}_I${ii + 1}_Q${qi + 1}`;
              return {
                ...q,
                code: qcode,
                order_index: qi + 1,
                card_template: {
                  ...q.card_template,
                  code: `CT_${qcode}`,
                  field_groups: q.card_template.field_groups.map((g) => ({
                    ...g,
                    code: 'FG',
                    fields: g.fields.map((f, fi) => ({
                      ...f,
                      code: `F${fi + 1}`,
                      choices: f.choices?.map((ch, chi) => ({ ...ch, code: `OP${chi + 1}` })),
                    })),
                  })),
                },
              };
            }),
          })),
        };
      }),
    };
  }),
});
