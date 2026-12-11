import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Loader2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { coreService } from '../../services/coreService';
import { IIPForm } from '../../types';
import { FormEditorRoute, ROUTES, formEditRoute, navigate } from '../../utils/router';
import { FormBuilderModal } from './FormBuilderModal';

interface FormEditorPageProps {
  route: FormEditorRoute;
}

/**
 * Página dedicada a pantalla completa para crear o editar un formulario,
 * con selector Edición / Chequeo / Vista previa y sincronización entre pestañas.
 */
export const FormEditorPage: React.FC<FormEditorPageProps> = ({ route }) => {
  const { forms, isLoadingData, saveFormDefinition, setActiveFormById } = useApp();
  const [loadedForm, setLoadedForm] = useState<IIPForm | null>(null);
  const [loading, setLoading] = useState(route.mode === 'edit');
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const formId = route.mode === 'edit' ? route.formId : undefined;

  useEffect(() => {
    if (route.mode === 'new') {
      setLoadedForm(null);
      setLoading(false);
      setBlockedReason(null);
      setLoadError(null);
      return;
    }

    let alive = true;
    const localCandidate = forms.find((f) => f.id === route.formId) ?? null;

    const load = async () => {
      setLoading(true);
      setBlockedReason(null);
      setLoadError(null);

      // Si es borrador local aún no sincronizado, abrirlo directo desde AppContext.
      if (localCandidate && !localCandidate.is_synced_to_backend) {
        if (!alive) return;
        setLoadedForm(localCandidate);
        setLoading(false);
        return;
      }

      try {
        const fetched = await coreService.getForm(route.formId);
        if (!alive) return;
        const status = await coreService.getFormStatus(fetched.code).catch(() => null);
        if (!alive) return;
        if (status?.has_submissions) {
          setBlockedReason('Este formulario ya tiene respuestas registradas, por lo que no se puede modificar.');
          setLoading(false);
          return;
        }
        if (status?.edition_closed_at) {
          setBlockedReason(
            'La edición de este formulario está cerrada. Si aún no tiene datos históricos cargados, puede reabrirla en «Cargas históricas».'
          );
          setLoading(false);
          return;
        }
        setLoadedForm(fetched);
      } catch (err: any) {
        if (!alive) return;
        if (localCandidate) {
          setLoadedForm(localCandidate);
        } else if (!isLoadingData) {
          setLoadError(err?.message || 'No se pudo cargar el formulario solicitado.');
        }
      } finally {
        if (alive) setLoading(false);
      }
    };

    void load();
    return () => {
      alive = false;
    };
  }, [route.mode, formId, isLoadingData]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleBack = () => navigate(ROUTES.admin.forms);

  if (loading || (route.mode === 'edit' && !loadedForm && !blockedReason && !loadError && isLoadingData)) {
    return (
      <div className="min-h-screen bg-slate-100 flex flex-col items-center justify-center gap-3 text-slate-700">
        <Loader2 className="w-10 h-10 text-amber-500 animate-spin" />
        <p className="text-sm font-bold">Cargando diseñador de formularios…</p>
      </div>
    );
  }

  if (blockedReason || loadError) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white rounded-3xl border border-slate-200 p-8 shadow-sm space-y-4 text-center">
          <AlertCircle className="w-12 h-12 text-rose-600 mx-auto" />
          <h2 className="text-lg font-extrabold text-slate-900">
            {blockedReason ? 'Edición no disponible' : 'No se pudo abrir el formulario'}
          </h2>
          <p className="text-sm text-slate-600">{blockedReason || loadError}</p>
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 px-5 py-2.5 text-xs font-extrabold text-slate-950"
          >
            <ArrowLeft className="w-4 h-4" /> Volver a Formularios
          </button>
        </div>
      </div>
    );
  }

  return (
    <FormBuilderModal
      asPage
      isOpen
      editorKey={route.mode === 'new' ? 'new' : route.formId}
      initialForm={route.mode === 'new' ? null : loadedForm}
      onClose={handleBack}
      onSave={async (form) => {
        const saved = await saveFormDefinition(form);
        setActiveFormById(saved.id);
        return saved;
      }}
      onSaved={(saved) => {
        setLoadedForm(saved);
        if (route.mode === 'new' && saved.id) {
          navigate(formEditRoute(saved.id), { replace: true });
        }
      }}
    />
  );
};
