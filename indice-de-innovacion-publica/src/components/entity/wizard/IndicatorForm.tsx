import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useFormSubmission } from '../../../context/FormSubmissionContext';
import { FormQuestion, FormSection } from '../../../types';
import { allQuestions, formatLoopCardTitle, isLoopShareInfoPair, kindOf, numberQuestions, questionDeps, questionLoopRefs, unpackMultiChoice } from '../../../utils/formTree';
import { activeQuestionFields, activeQuestions, isFilled, visibleFields, visibleLoopFields } from '../../../utils/guidedForm';
import { FieldInput } from './FieldInput';
import { QuestionHelp } from './QuestionHelp';

type CardEntry = { id: string; title: string; answers: Record<string, any>; parent_id?: string | null };

/** Lleva al campo con error: abre su ficha si está dentro de un bucle, hace scroll y le da el foco. */
const goToError = (key: string) => {
  const wrap = document.getElementById(`${key}-wrap`);
  if (!wrap) return;
  wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const target = wrap.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, select, button');
  target?.focus({ preventScroll: true });
};

/**
 * Resumen de errores del indicador (HU-31): cada mensaje es un enlace que lleva al campo.
 * Las respuestas no se tocan; solo se navega hasta el dato que hay que corregir.
 */
const ErrorSummary: React.FC<{
  errors: [string, string][];
  entries: Record<string, CardEntry[]>;
  onReveal: (entryIds: string[]) => void;
}> = ({ errors, entries, onReveal }) => {
  const entryIds = (Object.values(entries) as CardEntry[][]).flat().map((e) => e.id);
  const open = (key: string) => {
    const owner = entryIds.find((id) => key.startsWith(`${id}_`));
    if (owner) onReveal([owner]);
    // Espera a que la ficha se despliegue antes de llevar el foco.
    requestAnimationFrame(() => requestAnimationFrame(() => goToError(key)));
  };
  return (
    <div role="alert" aria-labelledby="err-summary-title" className="rounded-2xl border border-rose-200 bg-rose-50 p-4">
      <p id="err-summary-title" className="flex items-center gap-2 text-sm font-extrabold text-rose-800">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        Revise {errors.length === 1 ? 'el siguiente dato' : `los siguientes ${errors.length} datos`} antes de continuar:
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-6 text-sm text-rose-800">
        {errors.map(([key, msg]) => (
          <li key={key}>
            <a
              href={`#${key}-wrap`}
              onClick={(e) => {
                e.preventDefault();
                open(key);
              }}
              className="iip-focus rounded font-semibold underline underline-offset-2 hover:text-rose-950"
            >
              {msg}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** Preguntas del indicador activo: simples y fichas repetibles (bucles, con o sin referencia a otra pregunta). */
export const IndicatorForm: React.FC<{ indicator: FormSection }> = ({ indicator }) => {
  const {
    answers, cardEntries, errors, setFieldValue, addCardEntry, removeCardEntry, countDependentCards,
    setCardEntryFieldValue, setCardEntryTitle, activeForm,
  } = useFormSubmission();

  const numbering = numberQuestions(indicator.questions ?? []);
  const allQs = allQuestions(activeForm);
  const questions = activeQuestions(indicator, answers, allQs);
  const [confirmUncheck, setConfirmUncheck] = useState<{
    fieldId: string;
    choiceId: string;
    choiceLabel: string;
    depQuestionIds: string[];
    nextVal: any;
  } | null>(null);
  const [confirmDeleteCard, setConfirmDeleteCard] = useState<{
    questionId: string;
    entryId: string;
    title: string;
    dependents: number;
  } | null>(null);

  // Acordeones: se permiten varios abiertos a la vez. El contenido permanece montado (solo oculto)
  // y las respuestas viven en el contexto, por lo que nada se pierde al contraer/expandir.
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const knownIds = useRef<Set<string> | null>(null);
  const allEntryIds = (Object.values(cardEntries) as CardEntry[][]).flat().map((e) => e.id).join('|');

  // Abre automáticamente los registros recién agregados (no los cargados desde un borrador).
  useEffect(() => {
    const ids = allEntryIds ? allEntryIds.split('|') : [];
    if (knownIds.current === null) { knownIds.current = new Set(ids); return; }
    const fresh = ids.filter((id) => !knownIds.current!.has(id));
    knownIds.current = new Set(ids);
    if (fresh.length) setOpenIds((prev) => new Set([...prev, ...fresh]));
  }, [allEntryIds]);

  // Abre los registros con errores de validación para que el usuario los vea.
  const errorKeys = Object.keys(errors).join('|');
  useEffect(() => {
    const withErr = (Object.values(cardEntries) as CardEntry[][]).flat().filter((e) => Object.keys(errors).some((k) => k.startsWith(`${e.id}_`))).map((e) => e.id);
    if (withErr.length) setOpenIds((prev) => new Set([...prev, ...withErr]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorKeys]);

  const toggle = (id: string) => setOpenIds((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const removeCard = (q: FormQuestion, entry: CardEntry) => {
    const n = countDependentCards(entry.id);
    if (n > 0) {
      setConfirmDeleteCard({
        questionId: q.id,
        entryId: entry.id,
        title: entry.title || 'esta ficha',
        dependents: n,
      });
      return;
    }
    removeCardEntry(q.id, entry.id);
  };

  const renderCard = (q: FormQuestion, entry: CardEntry, i: number, canRemove: boolean, reference?: string) => {
    const open = openIds.has(entry.id);
    const panelId = `panel_${entry.id}`;
    const errCount = Object.keys(errors).filter((k) => k.startsWith(`${entry.id}_`)).length;
    const allCardFields = visibleFields(q);
    const titleField = allCardFields.find((f) => f.is_card_title);
    const cardTitle = titleField
      ? formatLoopCardTitle(q.card_template.label, i, entry.answers[titleField.id])
      : entry.parent_id && entry.title
        ? entry.title
        : formatLoopCardTitle(q.card_template.label, i);
    return (
      <li key={entry.id} className={`rounded-2xl border bg-iip-bg/60 ${errCount ? 'border-rose-300' : 'border-iip-line'}`}>
        <div className="flex items-center gap-2 p-3">
          <button
            type="button"
            onClick={() => toggle(entry.id)}
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={`${open ? 'Contraer' : 'Expandir'} ${cardTitle}`}
            className="iip-focus flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-iip-navy text-sm font-bold text-white"
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          <span className="shrink-0 text-sm font-bold text-iip-muted">{i + 1}.</span>
          <button
            type="button"
            onClick={() => toggle(entry.id)}
            className="iip-focus min-w-0 flex-1 truncate rounded-lg px-2 py-1 text-left text-[15px] font-bold text-iip-ink"
          >
            {cardTitle}
          </button>
          {errCount > 0 && !open && <span className="shrink-0 rounded-lg bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">{errCount} pendiente(s)</span>}
          {reference && <span className="hidden shrink-0 rounded-lg border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 sm:inline">Ref.: {reference}</span>}
          {canRemove && (
            <button type="button" onClick={() => removeCard(q, entry)} aria-label={`Eliminar el registro ${i + 1}`} className="iip-focus rounded-lg p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-600">
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
        <div id={panelId} role="region" hidden={!open} className="grid gap-4 border-t border-iip-line p-4 md:grid-cols-2">
          {(() => {
            const visFields = visibleLoopFields(q, entry.answers);
            const nodes: React.ReactNode[] = [];
            for (let idx = 0; idx < visFields.length; idx += 1) {
              const f = visFields[idx];
              if (isLoopShareInfoPair(visFields, idx)) {
                const companion = visFields[idx + 1];
                nodes.push(
                  <div key={f.id} className="md:col-span-2 space-y-3">
                    <FieldInput
                      field={f}
                      domId={`${entry.id}_${f.id}`}
                      value={entry.answers[f.id]}
                      error={errors[`${entry.id}_${f.id}`]}
                      loopName={cardTitle}
                      onChange={(v) => setCardEntryFieldValue(q.id, entry.id, f.id, v)}
                    />
                    <FieldInput
                      field={companion}
                      domId={`${entry.id}_${companion.id}`}
                      value={entry.answers[companion.id]}
                      error={errors[`${entry.id}_${companion.id}`]}
                      loopName={cardTitle}
                      onChange={(v) => setCardEntryFieldValue(q.id, entry.id, companion.id, v)}
                    />
                  </div>
                );
                idx += 1;
              } else {
                const rawIdx = allCardFields.findIndex((af) => af.id === f.id);
                const isCollapsedShareInfo = rawIdx >= 0 && isLoopShareInfoPair(allCardFields, rawIdx);
                const fullWidth = f.field_type_code === 'text' || f.field_type_code === 'file' || isCollapsedShareInfo;
                nodes.push(
                  <div key={f.id} className={fullWidth ? 'md:col-span-2' : ''}>
                    <FieldInput
                      field={f}
                      domId={`${entry.id}_${f.id}`}
                      value={entry.answers[f.id]}
                      error={errors[`${entry.id}_${f.id}`]}
                      loopName={cardTitle}
                      onChange={(v) => setCardEntryFieldValue(q.id, entry.id, f.id, v)}
                    />
                  </div>
                );
              }
            }
            return nodes;
          })()}
        </div>
      </li>
    );
  };

  const loopError = (q: FormQuestion) =>
    errors[q.id] && (
      <p role="alert" className="flex items-center gap-1.5 text-sm font-semibold text-rose-700">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        {errors[q.id]}
      </p>
    );

  const errorList = Object.entries(errors).filter(([, msg]) => Boolean(msg));

  return (
    <div className="space-y-8">
      {confirmDeleteCard && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="del-card-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-iip-ink/60 p-4"
          onKeyDown={(e) => e.key === 'Escape' && setConfirmDeleteCard(null)}
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-4">
            <h4 id="del-card-title" className="text-base font-extrabold text-iip-ink">
              ¿Eliminar «{confirmDeleteCard.title}»?
            </h4>
            <p className="text-sm text-iip-muted">
              Al eliminar esta ficha también se eliminarán {confirmDeleteCard.dependents} ficha(s) de otras preguntas que se refieren a ella.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmDeleteCard(null)}
                className="iip-focus rounded-xl border border-iip-line px-4 py-2 text-sm font-bold text-iip-ink hover:bg-iip-bg"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  removeCardEntry(confirmDeleteCard.questionId, confirmDeleteCard.entryId);
                  setConfirmDeleteCard(null);
                }}
                className="iip-focus rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700"
              >
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}
      {errorList.length > 0 && <ErrorSummary errors={errorList} onReveal={(ids) => setOpenIds((prev) => new Set([...prev, ...ids]))} entries={cardEntries} />}
      {questions.map((q) => {
        const num = numbering[q.id];
        const required = visibleFields(q).some((f) => f.is_required);
        const statement = (
          <div className="space-y-1">
            <h3 className="text-[17px] font-semibold leading-snug text-iip-ink">
              {num && <span className="mr-1.5 text-iip-muted">{num}.</span>}
              {q.label}
              {required && <span className="ml-1 text-rose-600" aria-hidden="true">*</span>}
            </h3>
            {q.description && <p className="text-sm text-iip-muted">{q.description}</p>}
            <QuestionHelp helpText={q.help_text} />
          </div>
        );

        if (q.card_template.is_repeatable) {
          const refs = questionLoopRefs(q);
          const mine = cardEntries[q.id] ?? [];

          if (refs.length > 0) {
            const sourceLabels = refs
              .map((r) => allQs.find((x) => x.id === r.source_question_id)?.label)
              .filter(Boolean);
            const parentTitleById = new Map<string, string>();
            for (const r of refs) {
              const srcQ = allQs.find((x) => x.id === r.source_question_id);
              const srcTitle = srcQ?.label || srcQ?.code || 'Origen';
              (cardEntries[r.source_question_id] ?? []).forEach((pe) => {
                parentTitleById.set(pe.id, `${pe.title || 'Sin nombre'} (${srcTitle.slice(0, 30)})`);
              });
            }
            return (
              <section key={q.id} id={`${q.id}-wrap`} className="scroll-mt-24 scroll-mb-28 space-y-3" aria-label={q.label}>
                {statement}
                {sourceLabels.length > 0 && (
                  <p className="text-sm text-sky-800">
                    Fichas generadas automáticamente desde: {sourceLabels.map((l) => `«${l}»`).join(', ')}.
                  </p>
                )}
                {loopError(q)}
                {mine.length === 0 ? (
                  <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    No hay fichas disponibles aún. Complete las preguntas origen requeridas{refs.some((r) => r.condition_field_id) ? ' que cumplan la condición configurada' : ''}.
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {mine.map((e, i) =>
                      renderCard(q, e, i, false, e.parent_id ? parentTitleById.get(e.parent_id) : undefined)
                    )}
                  </ul>
                )}
              </section>
            );
          }

          return (
            <section key={q.id} id={`${q.id}-wrap`} className="scroll-mt-24 scroll-mb-28 space-y-3" aria-label={q.label}>
              {statement}
              {loopError(q)}
              {mine.length === 0 ? (
                <p className="rounded-xl bg-iip-bg p-4 text-sm text-iip-muted">Aún no hay registros. Use «Agregar registro» para añadir el primero.</p>
              ) : (
                <ul className="space-y-3">{mine.map((e, i) => renderCard(q, e, i, mine.length > 1))}</ul>
              )}
              {q.card_template.max_entries != null && mine.length >= q.card_template.max_entries ? (
                <p className="text-sm text-iip-muted">Alcanzó el máximo de {q.card_template.max_entries} registro(s).</p>
              ) : (
                <button type="button" onClick={() => addCardEntry(q.id, q.card_template.id)} className="iip-focus flex items-center gap-1.5 rounded-xl bg-iip-yellow px-3.5 py-2 text-sm font-bold text-iip-ink hover:bg-iip-yellow-600">
                  <Plus className="h-4 w-4" aria-hidden="true" /> Agregar registro
                </button>
              )}
              {(q.card_template.min_entries ?? 0) > 0 && (
                <p className="text-xs text-iip-muted">Mínimo {q.card_template.min_entries} registro(s){q.card_template.max_entries != null ? ` · máximo ${q.card_template.max_entries}` : ''}.</p>
              )}
            </section>
          );
        }

        const fields = activeQuestionFields(q, answers);
        const qKind = kindOf(q);
        const single = fields.length === 1;
        const share = qKind === 'share_info';
        const isMultiField = qKind === 'multi_field';
        return (
          <section key={q.id} id={`${q.id}-wrap`} className="scroll-mt-24 scroll-mb-28 space-y-3" aria-label={q.label}>
            {statement}
            <div className={isMultiField ? 'grid gap-4 rounded-2xl border border-iip-line bg-iip-bg/40 p-4 md:grid-cols-2' : 'space-y-4'}>
              {fields.map((f, fi) => (
                <div
                  key={f.id}
                  className={isMultiField && (f.field_type_code === 'text' || f.field_type_code === 'file') ? 'md:col-span-2' : undefined}
                >
                  {confirmUncheck && confirmUncheck.fieldId === f.id && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Si desmarca «{confirmUncheck.choiceLabel}», se eliminarán las respuestas diligenciadas en sus preguntas dependientes. ¿Continuar?
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmUncheck(null)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
                        >
                          Conservar
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFieldValue(f.id, confirmUncheck.nextVal);
                            confirmUncheck.depQuestionIds.forEach((dqId) => {
                              const dq = allQs.find((x) => x.id === dqId);
                              dq?.card_template.field_groups.forEach((g) =>
                                g.fields.forEach((df) => setFieldValue(df.id, undefined))
                              );
                            });
                            setConfirmUncheck(null);
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white"
                        >
                          Sí, desmarcar y borrar
                        </button>
                      </div>
                    </div>
                  )}
                  <FieldInput
                    field={f}
                    domId={f.id}
                    value={answers[f.id]}
                    error={errors[f.id]}
                    hideLabel={(single || (share && fi === 0)) && (!f.label || f.label === q.label)}
                    onChange={(v) => {
                      if (f.field_type_code === 'multichoice') {
                        const prevIds = unpackMultiChoice(answers[f.id]).choiceIds;
                        const nextIds = unpackMultiChoice(v).choiceIds;
                        const removedId = prevIds.find((id) => !nextIds.includes(id));
                        if (removedId) {
                          const removedChoice = f.choices?.find((c) => c.id === removedId);
                          const depQs = allQs.filter((child) =>
                            questionDeps(child).some(
                              (d) =>
                                d.question_id === q.id &&
                                (Array.isArray(d.value)
                                  ? d.value.includes(removedChoice?.code ?? removedId)
                                  : d.value === (removedChoice?.code ?? removedId))
                            )
                          );
                          const hasFilledDeps = depQs.some((dq) =>
                            dq.card_template.is_repeatable
                              ? (cardEntries[dq.id] ?? []).some((ce) => Object.values(ce.answers).some(isFilled))
                              : visibleFields(dq).some((df) => isFilled(answers[df.id]))
                          );
                          if (hasFilledDeps) {
                            setConfirmUncheck({
                              fieldId: f.id,
                              choiceId: removedId,
                              choiceLabel: removedChoice?.label ?? removedId,
                              depQuestionIds: depQs.map((d) => d.id),
                              nextVal: v,
                            });
                            return;
                          }
                        }
                      }
                      setFieldValue(f.id, v);
                    }}
                  />
                </div>
              ))}
            </div>
          </section>
        );
      })}
      {questions.length === 0 && <p className="rounded-xl bg-iip-bg p-4 text-sm text-iip-muted">Este indicador no tiene preguntas por responder.</p>}
    </div>
  );
};
