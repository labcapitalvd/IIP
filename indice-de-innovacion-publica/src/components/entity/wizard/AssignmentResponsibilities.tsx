import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2, Save, Users } from 'lucide-react';
import { AssignmentTeam, IIPForm } from '../../../types';
import { coreService } from '../../../services/coreService';
import { AnswerState, buildIndicatorRefs, indicatorProgress } from '../../../utils/guidedForm';
import { allQuestions } from '../../../utils/formTree';

interface Props {
  assignmentId: string;
  form: IIPForm;
  selectedComponentIds: string[] | null;
  state: AnswerState;
}

export const AssignmentResponsibilities: React.FC<Props> = ({ assignmentId, form, selectedComponentIds, state }) => {
  const [team, setTeam] = useState<AssignmentTeam | null>(null);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const indicators = useMemo(() => buildIndicatorRefs(form, selectedComponentIds), [form, selectedComponentIds]);
  const formQuestions = useMemo(() => allQuestions(form), [form]);

  useEffect(() => {
    let alive = true;
    coreService.getAssignmentTeam(assignmentId)
      .then((result) => {
        if (!alive) return;
        setTeam(result);
        setOwners(Object.fromEntries(result.responsibilities.map((row) => [row.indicator_id, row.user_id])));
      })
      .catch((e: any) => alive && setError(e?.message || 'No se pudieron cargar los integrantes de la entidad.'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [assignmentId]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await coreService.setAssignmentResponsibilities(
        assignmentId,
        Object.entries(owners)
          .filter(([indicatorId, userId]) => Boolean(userId) && indicators.some((ref) => ref.indicator.id === indicatorId))
          .map(([indicator_id, user_id]) => ({ indicator_id, user_id }))
      );
      setTeam(result);
      setOwners(Object.fromEntries(result.responsibilities.map((row) => [row.indicator_id, row.user_id])));
    } catch (e: any) {
      setError(e?.message || 'No se pudieron guardar las responsabilidades.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <p role="status" className="mt-6 flex items-center gap-2 text-sm text-iip-muted"><Loader2 className="h-4 w-4 animate-spin" /> Cargando responsables…</p>;

  return (
    <section aria-labelledby="responsibility-title" className="mt-8 border-t border-iip-line pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="responsibility-title" className="flex items-center gap-2 text-lg font-extrabold text-iip-ink"><Users className="h-5 w-5 text-iip-navy" /> Repartir indicadores entre editores</h3>
          <p className="mt-1 max-w-2xl text-sm text-iip-muted">Cada editor verá y podrá responder solo los indicadores que le asigne. Los cambios al borrador se protegen frente a ediciones simultáneas.</p>
        </div>
        <button type="button" onClick={save} disabled={busy || !team?.members.some((member) => member.resource_role_code === 'editor')} className="iip-focus inline-flex items-center gap-2 rounded-xl bg-iip-navy px-4 py-2 text-sm font-bold text-white hover:bg-iip-navy-700 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {busy ? 'Guardando…' : 'Guardar responsables'}
        </button>
      </div>

      {team?.members.some((member) => member.resource_role_code === 'editor') ? (
        <div className="mt-4 space-y-3">
          {indicators.map((ref) => (
            <label key={ref.indicator.id} className="grid gap-2 rounded-xl border border-iip-line p-3 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,20rem)] sm:items-center">
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-iip-muted">{ref.component.label} · {ref.variable.label}</span>
                <span className="block font-bold text-iip-ink">{ref.indicator.label}</span>
                {(() => {
                  const progress = indicatorProgress(ref.indicator, state, formQuestions);
                  const status = progress.complete ? 'Completo' : progress.answered > 0 ? 'En progreso' : 'Pendiente';
                  return <span className="mt-1 block text-xs text-iip-muted">Estado: {status}</span>;
                })()}
              </span>
              <select value={owners[ref.indicator.id] ?? ''} onChange={(event) => setOwners((prev) => ({ ...prev, [ref.indicator.id]: event.target.value }))} className="iip-focus rounded-lg border border-iip-line bg-white px-3 py-2 text-sm">
                <option value="">Sin responsable asignado</option>
                {team?.members.filter((member) => member.resource_role_code === 'editor').map((member) => (
                  <option key={member.user_id} value={member.user_id}>{member.user_name} · {member.user_email}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      ) : (
        <p className="mt-4 rounded-xl bg-iip-bg p-3 text-sm text-iip-muted">No hay cuentas activas con rol Editor para esta entidad.</p>
      )}

      {error && <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
    </section>
  );
};
