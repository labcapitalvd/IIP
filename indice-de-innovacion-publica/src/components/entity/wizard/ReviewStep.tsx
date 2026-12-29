import React, { useState } from 'react';
import { AlertCircle, ArrowLeft, CheckCircle2, ChevronDown, Circle, Paperclip, Pencil, Send } from 'lucide-react';
import { FormField, FormQuestion } from '../../../types';
import { numberQuestions } from '../../../utils/formTree';
import {
  AnswerState,
  IndicatorRef,
  activeQuestionFields,
  activeQuestions,
  indicatorProgress,
  isFilled,
  progressOf,
  visibleLoopFields,
} from '../../../utils/guidedForm';
import { FileAccessActions } from '../../common/FileAccessActions';
import { answerText } from './AnswersReport';
import { IipProgress } from './ProgressBar';

interface Props {
  refs: IndicatorRef[];
  allRefs?: IndicatorRef[];
  state: AnswerState;
  allFormQuestions?: FormQuestion[];
  componentNumber: (componentId: string) => number;
  onEdit: (index: number, questionId?: string) => void;
  onSelectComponents?: () => void;
  onBack: () => void;
  onSubmit: () => void;
  isPreview?: boolean;
  canSubmit?: boolean;
}

const AnswerValue: React.FC<{ field: FormField; value: any }> = ({ field, value }) => {
  const [fileErr, setFileErr] = useState<string | null>(null);

  if (field.field_type_code === 'file' && isFilled(value)) {
    const items = (Array.isArray(value) ? value : [value]).filter(Boolean);
    return (
      <div className="mt-1 space-y-1">
        {items.map((item: any, idx: number) => {
          const fileId = typeof item === 'object' && item !== null ? item.id : String(item);
          const filename = typeof item === 'object' && item !== null ? item.filename || 'Archivo adjunto' : String(item);
          return (
            <div key={`${fileId}-${idx}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-iip-line bg-white px-2.5 py-1 text-xs">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-iip-navy-700" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate font-semibold text-iip-ink">{filename}</span>
              {fileId &&
                (fileId.startsWith('preview-') ? (
                  <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                    Simulado (modo prueba)
                  </span>
                ) : (
                  <FileAccessActions fileId={fileId} filename={filename} compact onError={(m) => setFileErr(m || null)} />
                ))}
            </div>
          );
        })}
        {fileErr && <p className="text-xs font-semibold text-rose-700">{fileErr}</p>}
      </div>
    );
  }

  const text = answerText(field, value);
  return text ? (
    <span className="whitespace-pre-line font-semibold text-iip-ink">{text}</span>
  ) : (
    <span className="italic text-iip-muted">Sin respuesta</span>
  );
};

/** Etapa 4: revisión completa por componente, variable, indicador y pregunta antes de radicar (HU-39). */
export const ReviewStep: React.FC<Props> = ({
  refs,
  allRefs,
  state,
  allFormQuestions,
  componentNumber,
  onEdit,
  onSelectComponents,
  onBack,
  onSubmit,
  isPreview = false,
  canSubmit = true,
}) => {
  const fullRefs = allRefs ?? refs;
  const contextQs = allFormQuestions ?? fullRefs.flatMap((r) => r.indicator.questions ?? []);
  const pendingAll = fullRefs.filter((r) => !indicatorProgress(r.indicator, state, contextQs).complete);
  const selectedCompIds = new Set(refs.map((r) => r.component.id));
  const missingComponents = fullRefs
    .filter((r, i, all) => !selectedCompIds.has(r.component.id) && all.findIndex((x) => x.component.id === r.component.id) === i)
    .map((r) => r.component);
  const pct = progressOf(refs, state, contextQs);
  const components = refs.filter((r, i, all) => all.findIndex((x) => x.component.id === r.component.id) === i).map((r) => r.component);

  const [openComponents, setOpenComponents] = useState<Set<string>>(() => new Set(components.map((c) => c.id)));
  const [openIndicators, setOpenIndicators] = useState<Set<string>>(() => new Set(refs.map((r) => r.indicator.id)));

  const toggleSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) =>
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section aria-labelledby="rev-title" className="mx-auto w-full max-w-4xl rounded-3xl border border-iip-line bg-white p-5 shadow-sm sm:p-8">
      <h2 id="rev-title" className="text-2xl font-extrabold text-iip-ink">Revisión antes del envío</h2>
      <p className="mt-2 text-sm text-iip-muted">Avance de respuestas obligatorias activas en los componentes seleccionados.</p>
      <div className="mt-3 flex items-center gap-3">
        <IipProgress value={pct} label="Preguntas obligatorias respondidas" tone={pendingAll.length ? 'yellow' : 'green'} />
        <span className="w-12 text-right text-sm font-bold text-iip-ink">{pct}%</span>
      </div>

      {missingComponents.length > 0 ? (
        <div role="status" className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm font-semibold text-amber-900">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Para enviar el formulario debe completar todos los componentes ({missingComponents.map((c) => `Componente ${componentNumber(c.id)}`).join(', ')} aún sin incluir). Mientras tanto puede guardar su avance como borrador.
            </span>
          </div>
          {onSelectComponents && (
            <button
              type="button"
              onClick={onSelectComponents}
              className="iip-focus shrink-0 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-extrabold text-amber-950 hover:bg-amber-100"
            >
              Seleccionar componentes
            </button>
          )}
        </div>
      ) : pendingAll.length > 0 ? (
        <p role="status" className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Faltan {pendingAll.length} indicador(es) por completar. Use «Completar» o «Editar» para ir a cada pregunta; mientras tanto puede guardar como borrador.
        </p>
      ) : (
        <p role="status" className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Todos los indicadores están completos. Verifique sus respuestas antes de enviar el formulario.
        </p>
      )}

      <div className="mt-6 space-y-4">
        {components.map((c) => {
          const compRefs = refs.filter((r) => r.component.id === c.id);
          const doneCount = compRefs.filter((r) => indicatorProgress(r.indicator, state, contextQs).complete).length;
          const compOpen = openComponents.has(c.id);
          const compPanelId = `rev-comp-${c.id}`;
          const variables = compRefs.filter((r, i, all) => all.findIndex((x) => x.variable.id === r.variable.id) === i).map((r) => r.variable);

          return (
            <div key={c.id} className="overflow-hidden rounded-2xl border border-iip-line">
              <button
                type="button"
                aria-expanded={compOpen}
                aria-controls={compPanelId}
                onClick={() => toggleSet(setOpenComponents, c.id)}
                className="iip-focus flex w-full items-center justify-between gap-3 bg-iip-bg px-4 py-3.5 text-left"
              >
                <div className="min-w-0">
                  <h3 className="text-base font-extrabold text-iip-ink sm:text-lg">
                    Componente {componentNumber(c.id)} · {c.label}
                  </h3>
                  <p className="text-xs font-semibold text-iip-muted">
                    {doneCount}/{compRefs.length} indicadores completos
                  </p>
                </div>
                <ChevronDown className={`h-5 w-5 shrink-0 text-iip-ink transition-transform ${compOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>

              <div id={compPanelId} hidden={!compOpen} className="space-y-4 p-4">
                {variables.map((v) => {
                  const vRefs = compRefs.filter((r) => r.variable.id === v.id);
                  return (
                    <div key={v.id} className="space-y-3">
                      <p className="inline-block rounded-lg bg-iip-yellow px-2.5 py-1 text-xs font-extrabold text-iip-ink">
                        {v.label}
                      </p>

                      {vRefs.map((r) => {
                        const ok = indicatorProgress(r.indicator, state, contextQs).complete;
                        const indOpen = openIndicators.has(r.indicator.id);
                        const indPanelId = `rev-ind-${r.indicator.id}`;
                        const numbering = numberQuestions(r.indicator.questions ?? []);
                        const qs = activeQuestions(r.indicator, state.answers, contextQs);

                        return (
                          <div key={r.indicator.id} className="overflow-hidden rounded-xl border border-iip-line bg-white">
                            <div className="flex items-center gap-2 bg-slate-50/70 px-3.5 py-2.5">
                              <button
                                type="button"
                                aria-expanded={indOpen}
                                aria-controls={indPanelId}
                                onClick={() => toggleSet(setOpenIndicators, r.indicator.id)}
                                className="iip-focus flex min-w-0 flex-1 items-center gap-2.5 text-left"
                              >
                                {ok ? (
                                  <CheckCircle2 className="h-5 w-5 shrink-0 text-iip-green" aria-label="Completo" />
                                ) : (
                                  <Circle className="h-5 w-5 shrink-0 text-slate-400" aria-label="Pendiente" />
                                )}
                                <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-iip-ink">
                                  {r.indicator.label}
                                </span>
                                <ChevronDown className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${indOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onEdit(r.index)}
                                className="iip-focus shrink-0 rounded-lg px-2.5 py-1 text-xs font-bold text-iip-navy-700 hover:bg-iip-sky"
                              >
                                {ok ? 'Editar' : 'Completar'}
                              </button>
                            </div>

                            <div id={indPanelId} hidden={!indOpen} className="divide-y divide-iip-line border-t border-iip-line">
                              {qs.map((q) => (
                                <div key={q.id} className="px-4 py-3 text-sm">
                                  <div className="flex items-start justify-between gap-3">
                                    <p className="font-semibold text-iip-ink">
                                      {numbering[q.id] && <span className="mr-1.5 text-iip-muted">{numbering[q.id]}.</span>}
                                      {q.label}
                                    </p>
                                    <button
                                      type="button"
                                      onClick={() => onEdit(r.index, q.id)}
                                      className="iip-focus inline-flex shrink-0 items-center gap-1 rounded-lg border border-iip-line bg-white px-2.5 py-1 text-xs font-bold text-iip-navy-700 hover:bg-iip-sky"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" /> Editar
                                    </button>
                                  </div>

                                  {q.card_template.is_repeatable ? (
                                    (state.cardEntries[q.id] ?? []).length === 0 ? (
                                      <p className="mt-1 text-xs italic text-iip-muted">Sin registros</p>
                                    ) : (
                                      <ul className="mt-2 space-y-2">
                                        {(state.cardEntries[q.id] ?? []).map((entry, idx) => (
                                          <li key={entry.id} className="rounded-xl border border-iip-line/70 bg-iip-bg/60 p-3">
                                            <p className="text-xs font-extrabold text-iip-ink">
                                              #{idx + 1} {entry.title}
                                            </p>
                                            <dl className="mt-1.5 space-y-1 text-xs">
                                              {visibleLoopFields(q, entry.answers).map((f) => (
                                                <div key={f.id}>
                                                  <dt className="inline text-iip-muted">{f.label}: </dt>
                                                  <dd className={f.field_type_code === 'file' ? 'block' : 'inline'}>
                                                    <AnswerValue field={f} value={entry.answers[f.id]} />
                                                  </dd>
                                                </div>
                                              ))}
                                            </dl>
                                          </li>
                                        ))}
                                      </ul>
                                    )
                                  ) : (
                                    <div className="mt-1 space-y-1 text-xs sm:text-sm">
                                      {activeQuestionFields(q, state.answers).map((f, _, arr) => (
                                        <div key={f.id}>
                                          {arr.length > 1 && f.label && <span className="text-iip-muted">{f.label}: </span>}
                                          <AnswerValue field={f} value={state.answers[f.id]} />
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="iip-focus flex items-center gap-2 rounded-xl border-2 border-iip-line px-5 py-3 text-[15px] font-bold text-iip-ink hover:bg-iip-bg">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" /> Volver al diligenciamiento
        </button>
        {canSubmit && <button type="button" onClick={onSubmit} disabled={!isPreview && pendingAll.length > 0} className="iip-focus flex items-center gap-2 rounded-xl bg-iip-yellow px-6 py-3 text-[15px] font-extrabold text-iip-ink shadow-sm hover:bg-iip-yellow-600 disabled:cursor-not-allowed disabled:opacity-50">
          <Send className="h-5 w-5" aria-hidden="true" /> {isPreview ? 'Simular envío' : 'Revisar y enviar'}
        </button>}
        {!canSubmit && <p role="status" className="rounded-xl bg-iip-sky px-4 py-3 text-sm font-semibold text-iip-navy">Su responsabilidad se guarda como borrador. El Owner coordina la revisión completa y el envío del formulario.</p>}
      </div>
    </section>
  );
};
