import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Eye, FileText, HelpCircle, Loader2, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useApp } from '../../../context/AppContext';
import { useFormSubmission } from '../../../context/FormSubmissionContext';
import { coreService } from '../../../services/coreService';
import { EntityAssignment, IIPForm } from '../../../types';
import { allQuestions } from '../../../utils/formTree';
import { buildIndicatorRefs, progressOf, validateIndicator } from '../../../utils/guidedForm';
import { SubmissionReviewModal } from '../SubmissionReviewModal';
import { AnswersReport } from './AnswersReport';
import { ComponentSelectionStep } from './ComponentSelectionStep';
import { AssignmentResponsibilities } from './AssignmentResponsibilities';
import { ComponentSidebar } from './ComponentSidebar';
import { GeneralInfoStep } from './GeneralInfoStep';
import { HelpPanel } from './HelpPanel';
import { IndicatorForm } from './IndicatorForm';
import { ReopenSection } from './ReopenSection';
import { ReviewStep } from './ReviewStep';
import { Stepper, WizardStage } from './Stepper';
import { WizardFooter } from './WizardFooter';
import { WizardHeader } from './WizardHeader';

interface Props {
  assignment: EntityAssignment;
  onExit: () => void;
  /** La selección de componentes quedó guardada en el servidor. */
  onSelectionSaved: (assignmentId: string, ids: string[]) => void;
  /** Cambió el avance en el servidor (borrador guardado o formulario enviado). */
  onProgressChanged: () => void;
  /** Modo prueba en memoria desde el diseñador (HU-42b): no guarda ni radica en el servidor. */
  previewForm?: IIPForm;
  /** Reinicia el estado completo de la vista previa. */
  onResetPreview?: () => void;
}

const posKey = (id: string) => `iip_wizard_pos_${id}`;
const readPos = (id: string) => {
  try {
    return Number(localStorage.getItem(posKey(id))) || 0;
  } catch {
    return 0;
  }
};

const Centered: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-iip-bg p-6 text-center text-iip-ink">{children}</div>
);

export const GuidedDiagnostic: React.FC<Props> = ({
  assignment,
  onExit,
  onSelectionSaved,
  onProgressChanged,
  previewForm,
  onResetPreview,
}) => {
  const { activeForm: appActiveForm, setActiveFormById, isLoadingData } = useApp();
  const ctx = useFormSubmission();
  const { answers, cardEntries, localUpdatedAt, selectedComponentIds, setSelectedComponentIds } = ctx;

  const isPreview = Boolean(previewForm);
  const rawForm = previewForm ?? appActiveForm;
  const ready = previewForm ? true : appActiveForm.id === assignment.form_id;
  const [synced, setSynced] = useState(false);
  const [stage, setStage] = useState<WizardStage>('info');
  const [index, setIndex] = useState(0);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveConflict, setSaveConflict] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [showAnswers, setShowAnswers] = useState(false);
  const [previewNoticeDismissed, setPreviewNoticeDismissed] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const scope = !isPreview && assignment.resource_role_code === 'editor'
      ? assignment.responsible_indicator_ids ?? []
      : null;
    ctx.setSubmissionIndicatorScope(scope);
    return () => ctx.setSubmissionIndicatorScope(null);
  }, [assignment.resource_role_code, assignment.responsible_indicator_ids, ctx.setSubmissionIndicatorScope, isPreview]);

  useEffect(() => {
    if (!helpOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setHelpOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [helpOpen]);
  const { user } = useAuth();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const latest = useRef({ localUpdatedAt });
  latest.current = { localUpdatedAt };

  // 1) Activar el formulario asignado (omitido en modo prueba).
  useEffect(() => {
    if (isPreview) return;
    setSynced(false);
    setActiveFormById(assignment.form_id);
  }, [isPreview, assignment.form_id, setActiveFormById]);

  // 2) Cuando está cargado: aplicar la selección guardada y decidir la etapa inicial.
  useEffect(() => {
    if (!ready || synced) return;
    if (isPreview) {
      setSelectedComponentIds(null);
      setStage('info');
      setIndex(0);
      setSynced(true);
      return;
    }
    const valid = (assignment.selected_component_ids ?? []).filter((id) => rawForm.sections.some((c) => c.id === id));
    const hasResponsibilities = assignment.resource_role_code === 'editor' && (assignment.responsible_indicator_ids?.length ?? 0) > 0;
    setSelectedComponentIds(valid.length ? valid : null);
    setStage(assignment.status === 'submitted' ? 'done' : valid.length || hasResponsibilities ? 'fill' : 'info');
    setIndex(readPos(assignment.id));
    setSynced(true);
  }, [ready, synced, isPreview, assignment, rawForm, setSelectedComponentIds]);

  // 3) Borrador del servidor: gana si no hay fecha de sincronización local o si el servidor es más reciente.
  useEffect(() => {
    if (isPreview || !synced || assignment.status === 'pending' || !assignment.submission_id) return;
    let alive = true;
    setRestoring(true);
    coreService
      .getSubmission(assignment.submission_id)
      .then((sub) => {
        if (!alive) return;
        const localTs = latest.current.localUpdatedAt ? Date.parse(latest.current.localUpdatedAt) : NaN;
        const serverTs = sub.submitted_at ? Date.parse(sub.submitted_at) : NaN;
        const serverIsNewer = Number.isNaN(localTs) || (!Number.isNaN(serverTs) && serverTs > localTs);
        if (serverIsNewer) ctx.loadSubmissionForReview(sub);
      })
      .catch(() => undefined) // sin borrador remoto se empieza limpio
      .finally(() => alive && setRestoring(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPreview, synced, assignment.id]);

  // 4) Aviso antes de salir si hay cambios sin confirmar en el servidor (HU-37; omitido en modo prueba).
  useEffect(() => {
    if (isPreview || !ctx.hasUnsavedChanges || ctx.submitSuccess || stage === 'done') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [ctx.hasUnsavedChanges, ctx.submitSuccess, stage]);

  const isScopedEditor = !isPreview && assignment.resource_role_code === 'editor';
  const assignedIndicatorIds = assignment.responsible_indicator_ids ?? [];
  const refs = useMemo(() => {
    const all = buildIndicatorRefs(rawForm, selectedComponentIds);
    return isScopedEditor ? all.filter((ref) => assignedIndicatorIds.includes(ref.indicator.id)) : all;
  }, [rawForm, selectedComponentIds, isScopedEditor, assignedIndicatorIds]);
  const allRefs = useMemo(() => {
    const all = buildIndicatorRefs(rawForm, null);
    return isScopedEditor ? all.filter((ref) => assignedIndicatorIds.includes(ref.indicator.id)) : all;
  }, [rawForm, isScopedEditor, assignedIndicatorIds]);
  const state = useMemo(() => ({ answers, cardEntries }), [answers, cardEntries]);
  const formQuestions = useMemo(() => allQuestions(rawForm), [rawForm]);
  const overall = useMemo(() => progressOf(refs, state, formQuestions), [refs, state, formQuestions]);
  const safeIndex = Math.min(index, Math.max(refs.length - 1, 0));
  const current = refs[safeIndex];
  const hasSelection = !!selectedComponentIds?.length;

  const componentNumber = useCallback((id: string) => rawForm.sections.findIndex((c) => c.id === id) + 1, [rawForm]);

  /**
   * Va a un indicador. Con `showErrors` (desde la revisión) muestra de una vez lo que falta
   * o incumple las reglas, en vez de esperar a «Siguiente».
   */
  const go = useCallback(
    (i: number, showErrors = false, questionId?: string) => {
      const next = Math.max(0, Math.min(i, refs.length - 1));
      setIndex(next);
      const errs = showErrors && refs[next] ? validateIndicator(refs[next].indicator, state, allQuestions(ctx.activeForm)) : {};
      ctx.setFormErrors(errs);
      setStage('fill');
      if (!isPreview) {
        try {
          localStorage.setItem(posKey(assignment.id), String(next));
        } catch {
          /* sin almacenamiento local: solo no se recuerda la posición */
        }
      }
      if (questionId) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const el = document.getElementById(`${questionId}-wrap`);
            if (el) {
              el.scrollIntoView({ behavior: 'smooth', block: 'start' });
              const input = el.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, select, button');
              input?.focus({ preventScroll: true });
            } else {
              window.scrollTo({ top: 0 });
              headingRef.current?.focus();
            }
          })
        );
      } else {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (headingRef.current) {
              headingRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
              headingRef.current.focus({ preventScroll: true });
            } else {
              window.scrollTo({ top: 0 });
            }
          })
        );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refs, state, assignment.id]
  );

  const handleNext = () => {
    if (!current) return;
    if (isPreview) {
      ctx.setFormErrors({});
    } else {
      const errs = validateIndicator(current.indicator, state, allQuestions(ctx.activeForm));
      ctx.setFormErrors(errs);
      if (Object.keys(errs).length) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const invalid = document.querySelector<HTMLElement>('[aria-invalid="true"]');
            if (invalid) {
              invalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
              invalid.focus({ preventScroll: true });
            } else {
              document.querySelector<HTMLElement>('[role="alert"] a')?.focus();
            }
          })
        );
        return;
      }
    }
    if (safeIndex >= refs.length - 1) {
      setStage('review');
      window.scrollTo({ top: 0 });
    } else go(safeIndex + 1);
  };

  const handleSave = async () => {
    setSaveError(null);
    setSaveConflict(false);
    try {
      await ctx.saveDraft();
      onProgressChanged();
    } catch (e: any) {
      setSaveError(e?.message || 'No se pudo guardar el borrador.');
      setSaveConflict(e?.status === 409);
    }
  };

  const reloadLatestDraft = async () => {
    try {
      const rows = await coreService.listSubmissions();
      const latest = rows
        .filter((row) => row.form_id === assignment.form_id && row.actor_id === assignment.actor_id && row.status_code === 'draft')
        .sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at))[0];
      if (!latest) throw new Error('No se encontró un borrador actual para recargar.');
      ctx.loadSubmissionForReview(await coreService.getSubmission(latest.id));
      onProgressChanged();
      setSaveError(null);
      setSaveConflict(false);
    } catch (e: any) {
      setSaveError(e?.message || 'No se pudo recargar la versión actual.');
    }
  };

  const navigateToStage = async (next: WizardStage) => {
    if (next === 'done' || next === effectiveStage) return;
    setSaveError(null);
    if (!isPreview && ctx.hasUnsavedChanges) {
      try {
        await ctx.saveDraft();
        onProgressChanged();
      } catch (e: any) {
        setSaveError(e?.message || 'No se pudo guardar el borrador. Permanece en esta etapa e inténtelo de nuevo.');
        setSaveConflict(e?.status === 409);
        return;
      }
    }
    setStage(next);
    window.scrollTo({ top: 0 });
  };

  const confirmSelection = async (ids: string[]) => {
    if (!isPreview) {
      await coreService.selectAssignmentComponents(assignment.id, ids);
      onSelectionSaved(assignment.id, ids);
    }
    setSelectedComponentIds(ids);
    const nextRefs = buildIndicatorRefs(rawForm, ids);
    const keep = current ? nextRefs.findIndex((r) => r.indicator.id === current.indicator.id) : -1;
    setIndex(keep >= 0 ? keep : 0);
    setStage('fill');
    window.scrollTo({ top: 0 });
  };

  // ---- Estados de carga / error ----
  if (!ready || !synced) {
    if (!ready && !isLoadingData)
      return (
        <Centered>
          <AlertCircle className="h-10 w-10 text-rose-600" />
          <p className="font-semibold">No se pudo cargar el formulario asignado.</p>
          <button type="button" onClick={onExit} className="iip-focus rounded-xl bg-iip-yellow px-5 py-2.5 font-bold">Volver a mis formularios</button>
        </Centered>
      );
    return (
      <Centered>
        <Loader2 className="h-10 w-10 animate-spin text-iip-navy" />
        <p className="font-semibold">Cargando formulario…</p>
      </Centered>
    );
  }

  const effectiveStage: WizardStage = ctx.submitSuccess ? 'done' : stage;

  return (
    <div className={isPreview ? 'flex min-h-[calc(100vh-3.5rem)] flex-col bg-iip-bg font-sans text-iip-ink' : 'flex min-h-screen flex-col bg-iip-bg font-sans text-iip-ink'}>
      {isPreview ? (
        !previewNoticeDismissed ? (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950 sm:px-6">
            <div className="mx-auto flex max-w-[1500px] items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                <Eye className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
                <span>Modo de prueba: las respuestas y archivos que ingrese aquí son solo de simulación y no se guardan ni se envían.</span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewNoticeDismissed(true)}
                aria-label="Cerrar aviso de modo de prueba"
                title="Cerrar aviso"
                className="rounded-lg p-1 text-amber-800 hover:bg-amber-200/70 shrink-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null
      ) : (
        <WizardHeader onExit={onExit} dueDate={assignment.due_date} status={effectiveStage === 'done' ? 'submitted' : assignment.status} />
      )}
      <Stepper current={effectiveStage} onNavigate={navigateToStage} disabledStages={isScopedEditor ? ['info', 'components'] : []} />

      <main className="mx-auto w-full min-w-0 max-w-[1500px] flex-1 px-4 py-4 pb-28 sm:px-6">
        {restoring && (
          <p role="status" className="mb-3 flex items-center gap-2 text-sm text-iip-muted"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Recuperando su borrador…</p>
        )}
        {saveError && effectiveStage !== 'fill' && (
          <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">{saveError}</p>
        )}

        {effectiveStage === 'info' && <GeneralInfoStep assignment={assignment} form={rawForm} onContinue={() => setStage('components')} />}

        {effectiveStage === 'components' && (
          <>
            <ComponentSelectionStep components={rawForm.sections} initialSelected={selectedComponentIds ?? []} state={state} onConfirm={confirmSelection} />
            {!isPreview && assignment.resource_role_code === 'owner' && (
              <div className="mx-auto w-full max-w-5xl">
                <AssignmentResponsibilities assignmentId={assignment.id} form={rawForm} selectedComponentIds={selectedComponentIds} state={state} />
              </div>
            )}
          </>
        )}

        {effectiveStage === 'fill' &&
          (current ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)]">
              <ComponentSidebar refs={refs} current={current} state={state} allFormQuestions={formQuestions} componentNumber={componentNumber} onGo={go} />

              <section aria-labelledby="indicator-title" className="min-w-0 rounded-3xl border border-iip-line bg-white p-5 shadow-sm sm:p-7">
                <div
                  data-testid="wizard-sticky-breadcrumb"
                  className={`sticky z-10 -mx-5 -mt-5 mb-5 flex flex-wrap items-center justify-between gap-2 rounded-t-3xl border-b border-iip-line bg-white/95 px-5 py-3 backdrop-blur sm:-mx-7 sm:-mt-7 sm:px-7 ${
                    isPreview ? 'top-[94px] sm:top-[56px]' : 'top-0'
                  }`}
                >
                  <nav aria-label="Ubicación actual" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
                    {!isPreview && !isScopedEditor && <button type="button" onClick={() => void navigateToStage('components')} className="iip-focus mr-2 rounded-lg border border-iip-line px-2.5 py-1 text-xs font-bold text-iip-navy hover:bg-iip-yellow-50">Volver al resumen</button>}
                    <span className="rounded-lg bg-iip-navy px-2 py-0.5 text-xs font-extrabold text-white shrink-0">
                      C{componentNumber(current.component.id)}
                    </span>
                    <span className="truncate max-w-[14rem] font-semibold text-iip-muted sm:max-w-xs" title={current.component.label}>
                      {current.component.label}
                    </span>
                    <span className="text-slate-400" aria-hidden="true">›</span>
                    <span className="rounded-lg bg-iip-yellow px-2.5 py-0.5 text-xs font-extrabold text-iip-ink shrink-0">
                      Variable {(current.component.children ?? []).findIndex((v) => v.id === current.variable.id) + 1}
                    </span>
                    <span className="truncate max-w-[16rem] font-bold text-iip-ink sm:max-w-sm" title={current.variable.label}>
                      {current.variable.label}
                    </span>
                  </nav>

                  <button
                    type="button"
                    data-testid="toggle-help-drawer"
                    aria-expanded={helpOpen}
                    aria-controls="help-drawer"
                    onClick={() => setHelpOpen(true)}
                    className="iip-focus inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-iip-line bg-iip-bg px-3 py-1.5 text-xs font-bold text-iip-navy hover:bg-iip-yellow-50"
                  >
                    <HelpCircle className="h-4 w-4" aria-hidden="true" />
                    <span>Ayuda</span>
                  </button>
                </div>

                <h3 id="indicator-title" ref={headingRef} tabIndex={-1} className={`${isPreview ? 'scroll-mt-56 sm:scroll-mt-36' : 'scroll-mt-24'} scroll-mb-28 text-lg font-extrabold leading-snug outline-none sm:text-xl`}>
                  Indicador {allRefs.findIndex((r) => r.indicator.id === current.indicator.id) + 1}. {current.indicator.label}
                </h3>
                {isScopedEditor && <p className="mt-2 text-xs font-semibold text-iip-navy">Responsable asignado: {user?.contact_person || user?.username || 'su cuenta'}</p>}
                {current.indicator.description && <p className="mt-2 text-[15px] leading-relaxed text-iip-muted">{current.indicator.description}</p>}

                <div className="mt-6">
                  <IndicatorForm key={current.indicator.id} indicator={current.indicator} />
                </div>
              </section>

              {helpOpen && (
                <div
                  id="help-drawer"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Ayuda contextual"
                  onKeyDown={(e) => e.key === 'Escape' && setHelpOpen(false)}
                  onClick={(e) => e.target === e.currentTarget && setHelpOpen(false)}
                  className="fixed inset-0 z-50 flex justify-end bg-iip-ink/50 backdrop-blur-[1px]"
                >
                  <div className="h-full w-full max-w-md overflow-y-auto bg-iip-bg p-4 shadow-2xl sm:p-5">
                    <HelpPanel
                      component={current.component}
                      variable={current.variable}
                      indicator={current.indicator}
                      onClose={() => setHelpOpen(false)}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="rounded-2xl bg-white p-6 text-center text-iip-muted">Los componentes elegidos no tienen indicadores por responder.</p>
          ))}

        {effectiveStage === 'review' && (
          <ReviewStep
            refs={refs}
            allRefs={allRefs}
            state={state}
            allFormQuestions={formQuestions}
            componentNumber={componentNumber}
            isPreview={isPreview}
            canSubmit={!isScopedEditor}
            onEdit={(i, qId) => go(i, true, qId)}
            onSelectComponents={isScopedEditor ? undefined : () => setStage('components')}
            onBack={() => go(safeIndex)}
            onSubmit={() => setShowReviewModal(true)}
          />
        )}

        {effectiveStage === 'done' && (
          <section className="mx-auto max-w-2xl rounded-3xl border border-iip-line bg-white p-8 text-center shadow-sm" aria-live="polite">
            <CheckCircle2 className="mx-auto h-16 w-16 text-iip-green" aria-hidden="true" />
            <h2 className="mt-4 text-2xl font-extrabold">
              {isPreview ? '¡Simulación completada!' : ctx.submitSuccess ? '¡Formulario enviado!' : 'Este formulario ya fue enviado'}
            </h2>
            <p className="mt-2 text-[15px] text-iip-muted">
              {isPreview
                ? 'Este envío es solo de prueba; no se guardaron respuestas ni archivos.'
                : ctx.submitSuccess
                  ? 'La información de su entidad quedó registrada en la plataforma del Índice de Innovación Pública.'
                  : 'Su entidad ya radicó este formulario; no es posible modificarlo.'}
            </p>
            {ctx.lastSubmittedId && (
              <p className="mt-3 font-mono text-xs text-iip-muted">
                {isPreview ? 'Radicado: MODO-PRUEBA (simulado)' : `Radicado: RAD-${ctx.lastSubmittedId.slice(0, 8).toUpperCase()}`}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowAnswers(true)}
              disabled={restoring}
              className="iip-focus flex items-center gap-2 rounded-xl bg-iip-navy px-6 py-3 text-[15px] font-extrabold text-white hover:bg-iip-navy-700 disabled:opacity-60"
            >
              {restoring ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <FileText className="h-5 w-5" aria-hidden="true" />}
              Ver todas las respuestas
            </button>
            {isPreview ? (
              <button
                type="button"
                onClick={() => {
                  ctx.resetFormState();
                  onResetPreview?.();
                }}
                className="iip-focus rounded-xl bg-iip-yellow px-6 py-3 text-[15px] font-extrabold hover:bg-iip-yellow-600"
              >
                Reiniciar prueba
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (ctx.submitSuccess) {
                    ctx.resetFormState();
                    onProgressChanged();
                  }
                  onExit();
                }}
                className="iip-focus rounded-xl bg-iip-yellow px-6 py-3 text-[15px] font-extrabold hover:bg-iip-yellow-600"
              >
                Volver a mis formularios
              </button>
            )}
            </div>
            {!ctx.submitSuccess && !isPreview && <ReopenSection assignment={assignment} onChanged={onProgressChanged} />}
          </section>
        )}
      </main>

      {effectiveStage === 'fill' && current && (
        <WizardFooter
          position={safeIndex + 1}
          total={refs.length}
          progress={overall}
          isFirst={safeIndex === 0}
          isLast={safeIndex === refs.length - 1}
          isPreview={isPreview}
          isSaving={ctx.isSavingDraft}
          hasUnsavedChanges={ctx.hasUnsavedChanges}
          savedAt={ctx.lastDraftSavedAt}
          saveError={saveError}
          saveConflict={saveConflict}
          onPrev={() => go(safeIndex - 1)}
          onNext={handleNext}
          onSave={handleSave}
          onReloadCurrent={reloadLatestDraft}
        />
      )}

      {showAnswers && (
        <AnswersReport form={rawForm} selectedIds={selectedComponentIds} state={state} entityLabel={isPreview ? (assignment.actor_label || 'Entidad de prueba (Vista previa)') : (user?.actor_label || assignment.actor_label || 'Entidad pública')} onClose={() => setShowAnswers(false)} />
      )}

      <SubmissionReviewModal
        isOpen={showReviewModal}
        onClose={() => setShowReviewModal(false)}
        onSuccess={() => setShowReviewModal(false)}
        previewForm={previewForm}
      />
    </div>
  );
};
