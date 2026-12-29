import { allQuestions, flattenForEntity, formatLoopCardTitle, questionLoopRefs, unpackMultiChoice, unpackSingleChoice } from '../utils/formTree';
import { activeQuestionFields, isQuestionActive, selectedComponents, sourceEntryMatchesRef } from '../utils/guidedForm';
import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import {
  CardEntryAnswer,
  EntitySubmission,
  FormField,
  FormSection,
  IIPForm,
  SubmissionItem,
  SubmissionValueAnswer,
} from '../types';
import { useApp } from './AppContext';
import { useAuth } from './AuthContext';
import { coreService } from '../services/coreService';

interface CardEntryItem {
  id: string;
  title: string;
  answers: Record<string, any>;
  /** Tarjeta (de la pregunta origen) de la que cuelga esta. */
  parent_id?: string | null;
}

interface FormSubmissionContextType {
  activeForm: IIPForm;
  activeSectionIndex: number;
  activeSection: FormSection | null;
  answers: Record<string, any>;
  cardEntries: Record<string, CardEntryItem[]>;
  errors: Record<string, string>;
  progress: number;
  isSubmitting: boolean;
  submitSuccess: boolean;
  lastSubmittedId: string | null;
  setActiveSectionIndex: (index: number) => void;
  nextSection: () => void;
  prevSection: () => void;
  setFieldValue: (fieldId: string, value: any) => void;
  addCardEntry: (questionId: string, templateId: string, initialTitle?: string, parentId?: string | null) => string;
  removeCardEntry: (questionId: string, entryId: string) => void;
  /** Cuántas tarjetas (directas e indirectas) se eliminarían junto con esta. */
  countDependentCards: (entryId: string) => number;
  setCardEntryFieldValue: (questionId: string, entryId: string, fieldId: string, value: any) => void;
  setCardEntryTitle: (questionId: string, entryId: string, title: string) => void;
  validateCurrentSection: () => boolean;
  validateAllSections: () => boolean;
  compileSubmissionPayload: () => SubmissionItem[];
  submitForm: () => Promise<EntitySubmission>;
  resetFormState: () => void;
  loadSubmissionForReview: (sub: EntitySubmission) => void;
  /** Componentes elegidos por la entidad (null = aún no eligió: aplican todos). */
  selectedComponentIds: string[] | null;
  setSelectedComponentIds: (ids: string[] | null) => void;
  /** Indicadores que puede escribir el editor actual; null significa acceso completo de Owner. */
  setSubmissionIndicatorScope: (ids: string[] | null) => void;
  /** Reemplaza los errores de validación mostrados (clave = field.id, `${card}_${field.id}` o question.id). */
  setFormErrors: (errors: Record<string, string>) => void;
  /** Guarda el borrador en el servidor (POST ?as_draft=true) y devuelve el id del radicado en borrador. */
  saveDraft: () => Promise<string>;
  isSavingDraft: boolean;
  hasUnsavedChanges: boolean;
  lastDraftSavedAt: Date | null;
  /** Marca ISO de la última sincronización con el servidor (guardar borrador o cargar desde servidor). */
  localUpdatedAt: string | null;
  /** Verdadero cuando el asistente corre en modo vista previa solo en memoria (HU-42b). */
  isPreview: boolean;
}

const validateChoiceTextRequired = (f: FormField, rawVal: unknown): string | null => {
  if (f.field_type_code === 'singlechoice') {
    const { choiceId, otherText } = unpackSingleChoice(rawVal);
    if (!choiceId) return null;
    const ch = f.choices?.find((c) => c.id === choiceId || c.code === choiceId);
    if (ch?.text_input?.is_required && !otherText.trim()) {
      return `Debe especificar el texto para "${ch.label}".`;
    }
  } else if (f.field_type_code === 'multichoice') {
    const { choiceIds, otherTexts } = unpackMultiChoice(rawVal);
    for (const cid of choiceIds) {
      const ch = f.choices?.find((c) => c.id === cid || c.code === cid);
      if (ch?.text_input?.is_required && !(otherTexts[cid] ?? '').trim()) {
        return `Debe especificar el texto para "${ch.label}".`;
      }
    }
  }
  return null;
};

const FormSubmissionContext = createContext<FormSubmissionContextType | undefined>(undefined);

export const FormSubmissionProvider: React.FC<{ children: React.ReactNode; previewForm?: IIPForm }> = ({
  children,
  previewForm,
}) => {
  const {
    activeForm: rawActiveForm,
    addSubmission,
    actors,
    segments,
    updateAssignmentProgress,
    completeAssignmentSubmission,
  } = useApp();
  const { user } = useAuth();
  const isPreview = Boolean(previewForm);
  const sourceForm = previewForm ?? rawActiveForm;
  const [selectedComponentIds, setSelectedComponentIds] = useState<string[] | null>(null);
  const [submissionIndicatorScope, setSubmissionIndicatorScope] = useState<string[] | null>(null);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [localUpdatedAt, setLocalUpdatedAt] = useState<string | null>(null);
  const lastDraftSavedAt = useMemo(() => {
    if (!localUpdatedAt) return null;
    const ts = Date.parse(localUpdatedAt);
    return Number.isNaN(ts) ? null : new Date(ts);
  }, [localUpdatedAt]);
  // Cada Variable agrupa las preguntas de sus Indicadores; solo cuentan los componentes elegidos.
  const activeForm = useMemo(
    () => flattenForEntity({ ...sourceForm, sections: selectedComponents(sourceForm, selectedComponentIds) }),
    [sourceForm, selectedComponentIds]
  );

  const [activeSectionIndex, setActiveSectionIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [cardEntries, setCardEntries] = useState<Record<string, CardEntryItem[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [lastSubmittedId, setLastSubmittedId] = useState<string | null>(null);

  // Initialize draft from localStorage for this user/actor
  const storageKey = `iip_draft_${user?.actor_id || user?.id || 'guest'}_${activeForm.id}`;

  // En vista previa sincroniza tarjetas reactivamente cuando cambia el esquema en el editor.
  useEffect(() => {
    if (!isPreview) return;
    setCardEntries((prev) => {
      const formQs = allQuestions(activeForm);
      const repeatableById = new Map(
        formQs.filter((q) => q.card_template.is_repeatable).map((q) => [q.id, q])
      );
      let changed = false;
      const next: Record<string, CardEntryItem[]> = {};

      for (const [qid, list] of Object.entries(prev)) {
        const q = repeatableById.get(qid);
        if (!q) {
          changed = true;
          continue;
        }
        const titleField = q.card_template.field_groups
          .flatMap((g) => g.fields)
          .find((f) => f.is_card_title);
        const updated = list.map((entry, idx) => {
          const rawTitle = titleField ? entry.answers?.[titleField.id] : undefined;
          const nextTitle = formatLoopCardTitle(q.card_template.label, idx, rawTitle);
          if (entry.title !== nextTitle) {
            changed = true;
            return { ...entry, title: nextTitle };
          }
          return entry;
        });
        next[qid] = updated;
      }

      for (const q of repeatableById.values()) {
        if (questionLoopRefs(q).length === 0 && (!next[q.id] || next[q.id].length === 0)) {
          changed = true;
          next[q.id] = [
            {
              id: `card-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
              title: formatLoopCardTitle(q.card_template.label, 0),
              answers: {},
            },
          ];
        }
      }

      return changed ? next : prev;
    });
  }, [isPreview, activeForm]);

  useEffect(() => {
    if (isPreview) return;
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setAnswers(parsed.answers || {});
        setLocalUpdatedAt(typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null);
        setHasUnsavedChanges(Boolean(parsed.dirty));
        // Borradores antiguos pudieron guardar referencias de ficha repetidas: se regeneran.
        const seen = new Set<string>();
        const fixed: Record<string, any[]> = {};
        Object.entries(parsed.cardEntries || {}).forEach(([qid, list]) => {
          fixed[qid] = (list as any[]).map((e) => {
            if (!seen.has(e.id)) { seen.add(e.id); return e; }
            const id = `card-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
            seen.add(id);
            return { ...e, id };
          });
        });
        setCardEntries(fixed);
      } catch {
        setLocalUpdatedAt(null);
      }
    } else {
      // Sin borrador local: se parte limpio (no arrastrar respuestas de otro formulario).
      setAnswers({});
      setCardEntries({});
      setLocalUpdatedAt(null);
      setHasUnsavedChanges(false);
      // Seed an initial empty card for repeatable templates if none exists
      activeForm.sections.forEach((sec) => {
        sec.questions?.forEach((q) => {
          // Las tarjetas vinculadas a otras preguntas se auto-generan desde las tarjetas origen.
          if (q.card_template.is_repeatable && questionLoopRefs(q).length === 0) {
            setCardEntries((prev) => {
              if (!prev[q.id] || prev[q.id].length === 0) {
                return {
                  ...prev,
                  [q.id]: [
                    {
                      id: `card-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
                      title: formatLoopCardTitle(q.card_template.label, 0),
                      answers: {},
                    },
                  ],
                };
              }
              return prev;
            });
          }
        });
      });
    }
  }, [storageKey, activeForm.id, isPreview]);

  // Auto-sincroniza tarjetas en bucles vinculados (HU-01 unión de N bucles + filtro HU-09).
  useEffect(() => {
    const formQs = allQuestions(activeForm);
    const byId = new Map(formQs.map((q) => [q.id, q]));
    const linked = formQs.filter((q) => q.card_template.is_repeatable && questionLoopRefs(q).length > 0);
    if (linked.length === 0) return;

    setCardEntries((prev) => {
      let changed = false;
      const next: Record<string, CardEntryItem[]> = { ...prev };

      for (const q of linked) {
        const refs = questionLoopRefs(q);
        const desiredParents: CardEntryItem[] = [];
        const seenParentIds = new Set<string>();
        for (const ref of refs) {
          const srcQ = byId.get(ref.source_question_id);
          const srcList = next[ref.source_question_id] ?? prev[ref.source_question_id] ?? [];
          for (const pe of srcList) {
            if (seenParentIds.has(pe.id)) continue;
            if (!sourceEntryMatchesRef(ref, pe, srcQ)) continue;
            seenParentIds.add(pe.id);
            desiredParents.push(pe);
          }
        }

        const existingList = prev[q.id] ?? [];
        const byParent = new Map<string, CardEntryItem>();
        for (const e of existingList) {
          if (e.parent_id && !byParent.has(e.parent_id)) byParent.set(e.parent_id, e);
        }

        const synced: CardEntryItem[] = desiredParents.map((pe) => {
          const existing = byParent.get(pe.id);
          if (existing) {
            if (existing.title !== pe.title) {
              changed = true;
              return { ...existing, title: pe.title };
            }
            return existing;
          }
          changed = true;
          return {
            id: `card-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            title: pe.title,
            answers: {},
            parent_id: pe.id,
          };
        });

        if (synced.length !== existingList.length) changed = true;
        if (changed) next[q.id] = synced;
      }

      return changed ? next : prev;
    });
  }, [activeForm, cardEntries]);

  // Autosave draft (localUpdatedAt solo cambia al sincronizar con el servidor, no en cada tecla)
  useEffect(() => {
    if (isPreview) return;
    if (Object.keys(answers).length > 0 || Object.keys(cardEntries).length > 0) {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ answers, cardEntries, updatedAt: localUpdatedAt, dirty: hasUnsavedChanges })
      );
    }
  }, [answers, cardEntries, hasUnsavedChanges, isPreview, localUpdatedAt, storageKey]);

  const activeSection = useMemo(() => {
    return activeForm.sections[activeSectionIndex] || activeForm.sections[0] || null;
  }, [activeForm, activeSectionIndex]);

  // Extract all fields in active form
  const allFields = useMemo(() => {
    const fieldsList: { field: FormField; questionId: string; isCard: boolean }[] = [];
    activeForm.sections.forEach((sec) => {
      sec.questions?.forEach((q) => {
        q.card_template.field_groups.forEach((fg) => {
          fg.fields.forEach((f) => {
            fieldsList.push({
              field: f,
              questionId: q.id,
              isCard: !!q.card_template.is_repeatable,
            });
          });
        });
      });
    });
    return fieldsList;
  }, [activeForm]);

  // Calculate progress percentage
  const progress = useMemo(() => {
    const nonCardRequiredFields = allFields.filter((item) => !item.isCard && item.field.is_required);
    if (nonCardRequiredFields.length === 0) return 100;

    let filledCount = 0;
    nonCardRequiredFields.forEach((item) => {
      const val = answers[item.field.id];
      if (val !== undefined && val !== null && val !== '') {
        filledCount++;
      }
    });

    // Check repeatable cards
    const cardQuestions = activeForm.sections
      .flatMap((s) => s.questions || [])
      .filter((q) => q.card_template.is_repeatable);

    let cardBonus = 0;
    let cardTotal = 0;
    cardQuestions.forEach((q) => {
      cardTotal += 1;
      const entries = cardEntries[q.id] || [];
      if (entries.length > 0) {
        // check if entry has some answers
        const hasFilled = entries.some((e) => Object.keys(e.answers).length >= 2);
        if (hasFilled) cardBonus += 1;
      }
    });

    const totalPoints = nonCardRequiredFields.length + cardTotal;
    const scoredPoints = filledCount + cardBonus;

    return Math.min(100, Math.round((scoredPoints / (totalPoints || 1)) * 100));
  }, [allFields, answers, cardEntries, activeForm]);

  const setFieldValue = useCallback((fieldId: string, value: any) => {
    setAnswers((prev) => ({ ...prev, [fieldId]: value }));
    setHasUnsavedChanges(true);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[fieldId];
      return next;
    });
  }, []);

  const addCardEntry = useCallback((questionId: string, _templateId: string, initialTitle?: string, parentId?: string | null) => {
    const newId = `card-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    setHasUnsavedChanges(true);
    setCardEntries((prev) => {
      const current = prev[questionId] || [];
      const count = current.length + 1;
      const q = allQuestions(activeForm).find((x) => x.id === questionId);
      const entry: CardEntryItem = {
        id: newId,
        title: initialTitle || formatLoopCardTitle(q?.card_template.label, count - 1),
        answers: {},
        parent_id: parentId ?? null,
      };
      return {
        ...prev,
        [questionId]: [...current, entry],
      };
    });
    return newId;
  }, []);

  /** Ids de las tarjetas que cuelgan (directa o indirectamente) de `entryId`. */
  const dependentsOf = (all: Record<string, CardEntryItem[]>, entryId: string): Set<string> => {
    const found = new Set<string>();
    let frontier = [entryId];
    while (frontier.length) {
      const next: string[] = [];
      Object.values(all).forEach((list) =>
        list.forEach((e) => {
          if (e.parent_id && frontier.includes(e.parent_id) && !found.has(e.id)) {
            found.add(e.id);
            next.push(e.id);
          }
        })
      );
      frontier = next;
    }
    return found;
  };

  const countDependentCards = useCallback((entryId: string) => dependentsOf(cardEntries, entryId).size, [cardEntries]);

  // Al quitar una tarjeta se quitan en cascada las que cuelgan de ella.
  const removeCardEntry = useCallback((questionId: string, entryId: string) => {
    setHasUnsavedChanges(true);
    setCardEntries((prev) => {
      const gone = dependentsOf(prev, entryId);
      gone.add(entryId);
      const next: Record<string, CardEntryItem[]> = {};
      (Object.entries(prev) as [string, CardEntryItem[]][]).forEach(([qid, list]) => {
        next[qid] = list.filter((e) => !gone.has(e.id));
      });
      return next;
    });
  }, []);

  const setCardEntryFieldValue = useCallback((questionId: string, entryId: string, fieldId: string, value: any) => {
    const q = allQuestions(activeForm).find((x) => x.id === questionId);
    const titleField = q?.card_template.field_groups
      .flatMap((g) => g.fields)
      .find((f) => f.is_card_title);
    const isTitleField = titleField?.id === fieldId;
    setHasUnsavedChanges(true);

    setCardEntries((prev) => {
      const current = prev[questionId] || [];
      const updated = current.map((item, idx) => {
        if (item.id === entryId) {
          const nextTitle = isTitleField
            ? formatLoopCardTitle(q?.card_template.label, idx, value)
            : item.title;
          return {
            ...item,
            title: nextTitle,
            answers: {
              ...item.answers,
              [fieldId]: value,
            },
          };
        }
        return item;
      });
      return {
        ...prev,
        [questionId]: updated,
      };
    });
    setErrors((prev) => {
      const next = { ...prev };
      delete next[`${entryId}_${fieldId}`];
      return next;
    });
  }, [activeForm]);

  const setCardEntryTitle = useCallback((questionId: string, entryId: string, title: string) => {
    setHasUnsavedChanges(true);
    setCardEntries((prev) => {
      const current = prev[questionId] || [];
      const updated = current.map((item) => (item.id === entryId ? { ...item, title } : item));
      return {
        ...prev,
        [questionId]: updated,
      };
    });
  }, []);

  const validateCurrentSection = useCallback((): boolean => {
    if (!activeSection) return true;
    const newErrors: Record<string, string> = {};

    activeSection.questions?.forEach((q) => {
      if (q.card_template.is_repeatable) {
        const entries = cardEntries[q.id] || [];
        if (q.card_template.min_entries && entries.length < q.card_template.min_entries) {
          newErrors[q.id] = `Debe registrar al menos ${q.card_template.min_entries} iniciativa(s).`;
        }
        // validate required fields inside each card entry
        entries.forEach((entry, idx) => {
          q.card_template.field_groups.forEach((fg) => {
            fg.fields.forEach((f) => {
              if (f.is_required) {
                const val = entry.answers[f.id];
                if (val === undefined || val === null || val === '') {
                  newErrors[`${entry.id}_${f.id}`] = `El campo "${f.label}" en la iniciativa #${idx + 1} es obligatorio.`;
                }
              }
              const choiceErr = validateChoiceTextRequired(f, entry.answers[f.id]);
              if (choiceErr) newErrors[`${entry.id}_${f.id}`] = choiceErr;
            });
          });
        });
      } else {
        q.card_template.field_groups.forEach((fg) => {
          fg.fields.forEach((f) => {
            if (f.is_required) {
              const val = answers[f.id];
              if (val === undefined || val === null || val === '') {
                newErrors[f.id] = `El campo "${f.label}" es obligatorio.`;
              }
            }
            const choiceErr = validateChoiceTextRequired(f, answers[f.id]);
            if (choiceErr) newErrors[f.id] = choiceErr;
          });
        });
      }
    });

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [activeSection, answers, cardEntries]);

  const validateAllSections = useCallback((): boolean => {
    const newErrors: Record<string, string> = {};

    activeForm.sections.forEach((sec) => {
      sec.questions?.forEach((q) => {
        if (q.card_template.is_repeatable) {
          const entries = cardEntries[q.id] || [];
          if (q.card_template.min_entries && entries.length < q.card_template.min_entries) {
            newErrors[q.id] = `Debe registrar al menos ${q.card_template.min_entries} iniciativa(s).`;
          }
          entries.forEach((entry, idx) => {
            q.card_template.field_groups.forEach((fg) => {
              fg.fields.forEach((f) => {
                if (f.is_required) {
                  const val = entry.answers[f.id];
                  if (val === undefined || val === null || val === '') {
                    newErrors[`${entry.id}_${f.id}`] = `Iniciativa #${idx + 1}: ${f.label} es obligatorio.`;
                  }
                }
                const choiceErr = validateChoiceTextRequired(f, entry.answers[f.id]);
                if (choiceErr) newErrors[`${entry.id}_${f.id}`] = `Iniciativa #${idx + 1}: ${choiceErr}`;
              });
            });
          });
        } else {
          q.card_template.field_groups.forEach((fg) => {
            fg.fields.forEach((f) => {
              if (f.is_required) {
                const val = answers[f.id];
                if (val === undefined || val === null || val === '') {
                  newErrors[f.id] = `${f.label} es obligatorio.`;
                }
              }
              const choiceErr = validateChoiceTextRequired(f, answers[f.id]);
              if (choiceErr) newErrors[f.id] = choiceErr;
            });
          });
        }
      });
    });

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [activeForm, answers, cardEntries]);

  /**
   * Compiles the typed payload for POST /submissions/forms/{id} (códigos = reference.field_types):
   * boolean / text / numeric / date -> { type, field_id, value }
   * single_choice -> { type, field_id, value: "choice-id" }
   * multi_choice  -> { type, field_id, value: ["choice-id", ...] }
   * file          -> { type, field_id, value: "file-id" }
   * card_entry    -> { type, field_id, question_id, card_template_id, title, card_index, answers: [...] }
   */
  const compileSubmissionPayload = useCallback((): SubmissionItem[] => {
    const toAnswer = (
      field: { id: string; field_type_code: string },
      rawVal: unknown
    ): SubmissionValueAnswer | null => {
      if (rawVal === undefined || rawVal === null || rawVal === '') return null;
      if (Array.isArray(rawVal) && rawVal.length === 0) return null;
      const field_id = field.id;
      switch (field.field_type_code) {
        case 'boolean':
          return { type: 'boolean', field_id, value: Boolean(rawVal) };
        case 'numeric':
          return { type: 'numeric', field_id, value: Number(rawVal) };
        case 'date':
          return { type: 'date', field_id, value: String(rawVal) };
        case 'singlechoice':
        case 'single_choice': {
          const { choiceId, otherText } = unpackSingleChoice(rawVal);
          if (!choiceId) return null;
          return {
            type: 'single_choice',
            field_id,
            value: choiceId,
            ...(otherText.trim() ? { other_text: otherText.trim() } : {}),
          };
        }
        case 'multichoice':
        case 'multi_choice': {
          const { choiceIds, otherTexts } = unpackMultiChoice(rawVal);
          if (choiceIds.length === 0) return null;
          const cleanedTexts: Record<string, string> = {};
          choiceIds.forEach((cid) => {
            const t = (otherTexts[cid] ?? '').trim();
            if (t) cleanedTexts[cid] = t;
          });
          return {
            type: 'multi_choice',
            field_id,
            value: choiceIds,
            ...(Object.keys(cleanedTexts).length > 0 ? { other_texts: cleanedTexts } : {}),
          };
        }
        case 'file': {
          const items = Array.isArray(rawVal) ? rawVal : rawVal != null ? [rawVal] : [];
          const fileIds = items
            .map((item) => (typeof item === 'object' && item !== null ? (item as any).id : item))
            .filter(Boolean)
            .map(String);
          if (fileIds.length === 0) return null;
          return {
            type: 'file',
            field_id,
            value: fileIds.length === 1 ? fileIds[0] : fileIds,
          };
        }
        case 'text':
        default:
          return { type: 'text', field_id, value: String(rawVal) };
      }
    };

    const payload: SubmissionItem[] = [];

    const formQs = allQuestions(activeForm);
    activeForm.sections.forEach((sec) => {
      sec.questions?.forEach((q) => {
        if (submissionIndicatorScope && !submissionIndicatorScope.includes(q.indicator_id ?? '')) return;
        if (!isQuestionActive(q, formQs, answers)) return;
        if (q.card_template.is_repeatable) {
          const entries = cardEntries[q.id] || [];
          entries.forEach((entry, index) => {
            const nestedAnswers: SubmissionValueAnswer[] = [];
            q.card_template.field_groups.forEach((fg) => {
              fg.fields.forEach((field) => {
                const a = toAnswer(field, entry.answers[field.id]);
                if (a) nestedAnswers.push(a);
              });
            });

            const cardEntryPayload: CardEntryAnswer = {
              type: 'card_entry',
              field_id: q.card_template.field_groups[0]?.fields[0]?.id || 'field-title',
              question_id: q.id,
              card_template_id: q.card_template.id,
              title: entry.title || `Iniciativa #${index + 1}`,
              card_index: index,
              ref: entry.id,
              ...(entry.parent_id ? { parent_ref: entry.parent_id } : {}),
              answers: nestedAnswers,
            };
            payload.push(cardEntryPayload);
          });
        } else {
          activeQuestionFields(q, answers).forEach((field) => {
            const a = toAnswer(field, answers[field.id]);
            if (a) payload.push(a);
          });
        }
      });
    });

    return payload;
  }, [activeForm, answers, cardEntries, submissionIndicatorScope]);

  const submitForm = async (): Promise<EntitySubmission> => {
    setIsSubmitting(true);
    try {
      const payload = compileSubmissionPayload();

      if (isPreview) {
        const simulated: EntitySubmission = {
          id: 'preview-sim',
          form_id: activeForm.id,
          form_code: activeForm.code,
          form_title: activeForm.label,
          actor_id: user?.actor_id || 'preview-actor',
          actor_label: 'Entidad de prueba (Vista previa)',
          actor_segment_label: 'Vista previa',
          submitted_at: new Date().toISOString(),
          status: 'submitted',
          completion_percentage: 100,
          payload,
          raw_answers: { ...answers },
          card_entries: { ...cardEntries },
        };
        setLastSubmittedId(simulated.id);
        setSubmitSuccess(true);
        setHasUnsavedChanges(false);
        return simulated;
      }

      // Dispatch to the core service
      const saved = await coreService.submitForm(activeForm.id, payload, false, localUpdatedAt);

      const targetActor = actors.find((a) => a.id === user?.actor_id) || actors[0];
      const targetSegment = segments.find((s) => s.id === targetActor?.actor_segment_id);

      const newSubmission: EntitySubmission = {
        id: saved.submission_id,
        form_id: activeForm.id,
        form_code: activeForm.code,
        form_title: activeForm.label,
        actor_id: targetActor?.id || 'act-001',
        actor_label: targetActor?.label || user?.actor_label || 'Entidad Pública',
        actor_segment_label: targetSegment?.label || 'Nivel Central',
        submitted_at: new Date().toISOString(),
        status: 'submitted',
        completion_percentage: 100,
        payload,
        raw_answers: { ...answers },
        card_entries: { ...cardEntries },
      };

      addSubmission(newSubmission);
      // El radicado es el id que asignó el servidor (no se inventa un número local).
      const radNumber = `RAD-${newSubmission.id.slice(0, 8).toUpperCase()}`;
      completeAssignmentSubmission(
        newSubmission.actor_id,
        activeForm.id,
        newSubmission.id,
        radNumber,
        newSubmission.score
      );

      setLastSubmittedId(newSubmission.id);
      setSubmitSuccess(true);
      setLocalUpdatedAt(null);
      setHasUnsavedChanges(false);
      localStorage.removeItem(storageKey);
      return newSubmission;
    } finally {
      setIsSubmitting(false);
    }
  };

  const saveDraft = async (): Promise<string> => {
    setIsSavingDraft(true);
    try {
      if (isPreview) {
        setLocalUpdatedAt(new Date().toISOString());
        setHasUnsavedChanges(false);
        return 'preview-draft';
      }
      const saved = await coreService.submitForm(activeForm.id, compileSubmissionPayload(), true, localUpdatedAt);
      setLocalUpdatedAt(saved.updated_at);
      setHasUnsavedChanges(false);
      return saved.submission_id;
    } finally {
      setIsSavingDraft(false);
    }
  };

  const nextSection = () => {
    if (activeSectionIndex < activeForm.sections.length - 1) {
      setActiveSectionIndex((prev) => prev + 1);
    }
  };

  const prevSection = () => {
    if (activeSectionIndex > 0) {
      setActiveSectionIndex((prev) => prev - 1);
    }
  };

  const resetFormState = () => {
    setAnswers({});
    setCardEntries({});
    setErrors({});
    setSubmitSuccess(false);
    setLastSubmittedId(null);
    setActiveSectionIndex(0);
    setLocalUpdatedAt(null);
    setHasUnsavedChanges(false);
    if (!isPreview) localStorage.removeItem(storageKey);
  };

  const loadSubmissionForReview = (sub: EntitySubmission) => {
    setAnswers(sub.raw_answers || {});
    setCardEntries(sub.card_entries || {});
    setLocalUpdatedAt(sub.submitted_at || new Date().toISOString());
    setHasUnsavedChanges(false);
    setActiveSectionIndex(0);
  };

  return (
    <FormSubmissionContext.Provider
      value={{
        activeForm,
        activeSectionIndex,
        activeSection,
        answers,
        cardEntries,
        errors,
        progress,
        isSubmitting,
        submitSuccess,
        lastSubmittedId,
        setActiveSectionIndex,
        nextSection,
        prevSection,
        setFieldValue,
        addCardEntry,
        removeCardEntry,
        countDependentCards,
        setCardEntryFieldValue,
        setCardEntryTitle,
        validateCurrentSection,
        validateAllSections,
        compileSubmissionPayload,
        submitForm,
        resetFormState,
        loadSubmissionForReview,
        selectedComponentIds,
        setSelectedComponentIds,
        setSubmissionIndicatorScope,
        setFormErrors: setErrors,
        saveDraft,
        isSavingDraft,
        hasUnsavedChanges,
        lastDraftSavedAt,
        localUpdatedAt,
        isPreview,
      }}
    >
      {children}
    </FormSubmissionContext.Provider>
  );
};

export const useFormSubmission = () => {
  const context = useContext(FormSubmissionContext);
  if (!context) {
    throw new Error('useFormSubmission must be used within a FormSubmissionProvider');
  }
  return context;
};
