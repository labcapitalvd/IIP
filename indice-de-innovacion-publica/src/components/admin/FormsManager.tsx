import React, { useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import {
  Layers,
  Code2,
  Download,
  Upload,
  Copy,
  Check,
  Send,
  Building2,
  Sparkles,
  Cpu,
  Rocket,
  ChevronDown,
  ChevronRight,
  Info,
  CheckCircle2,
  AlertCircle,
  FileCode,
  Plus,
  Edit,
  Copy as CopyIcon,
  Trash2,
  FileText,
  Sliders,
  CheckCircle,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { IIPForm } from '../../types';
import { useFormsCatalogSync } from '../../hooks/useFormEditorSync';
import { coreService } from '../../services/coreService';
import { FORM_NEW_ROUTE, formEditRoute } from '../../utils/router';
import { FormTreeView } from './FormTreeView';
import {
  countIndicators,
  countQuestions,
  countVariables,
  formWeight,
  formatWeight,
  normalizeCodes,
  toCreateFormRequest,
  weightIsComplete,
} from '../../utils/formTree';

interface FormsManagerProps {
  onGoToAssign?: (formId: string) => void;
}

export const FormsManager: React.FC<FormsManagerProps> = ({ onGoToAssign }) => {
  const {
    forms,
    activeForm,
    setActiveFormById,
    saveFormDefinition,
    deleteForm,
    duplicateForm,
    refreshData,
  } = useApp();

  useFormsCatalogSync(() => {
    void refreshData();
  });

  const [activeTab, setActiveTab] = useState<'visual' | 'json'>('visual');
  // El esquema JSON no se expone para la vigencia 2026.
  const HIDE_JSON_YEAR = 2026;
  const showJson = activeForm.year !== HIDE_JSON_YEAR;
  const currentTab = showJson ? activeTab : 'visual';
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    [activeForm.sections[0]?.id || '']: true,
  });
  const [copied, setCopied] = useState(false);
  const [isCheckingEdit, setIsCheckingEdit] = useState(false);
  const [isPosting, setIsPosting] = useState(false);
  const [isImportingJson, setIsImportingJson] = useState(false);
  const [postResult, setPostResult] = useState<{ success: boolean; message: string } | null>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);

  const isCreateRequestPayload = (raw: any): boolean => {
    const firstQ = raw?.sections?.[0]?.children?.[0]?.children?.[0]?.questions?.[0];
    return Boolean(firstQ && ('is_loop' in firstQ || 'helper' in firstQ));
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPostResult(null);
    let parsed: any;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setPostResult({ success: false, message: 'El archivo seleccionado no es un JSON válido.' });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.code || !parsed.label || !Array.isArray(parsed.sections)) {
      setPostResult({
        success: false,
        message: 'El JSON no tiene la estructura esperada de formulario (requiere code, label y sections).',
      });
      return;
    }

    const code = String(parsed.code).trim().toUpperCase();
    const rawId = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : null;
    const byId = rawId ? forms.find((f) => f.id === rawId) : undefined;
    const byCode = forms.find((f) => f.code.trim().toUpperCase() === code);

    if (byId && byCode && byCode.id !== byId.id) {
      setPostResult({
        success: false,
        message: `Conflicto de código: el ID ${byId.id} ya existe, pero el código ${code} pertenece a otro formulario (${byCode.id}).`,
      });
      return;
    }

    const target = byId ?? byCode;
    setIsImportingJson(true);
    try {
      if (target) {
        const status = await coreService.getFormStatus(target.code).catch(() => null);
        if (status?.has_submissions) {
          setPostResult({
            success: false,
            message: `No se puede sobrescribir «${target.label}» (${target.code}) porque ya tiene respuestas registradas.`,
          });
          return;
        }
        if (status?.edition_closed_at) {
          setPostResult({
            success: false,
            message: `La edición de «${target.label}» (${target.code}) está cerrada.`,
          });
          return;
        }
        const matchMsg = byId
          ? `Se encontró el formulario existente por ID (${target.id} • ${target.code}).`
          : `No coincidió ningún ID${rawId ? ` (${rawId})` : ''}, pero ya existe un formulario con código ${target.code} (${target.id}).`;
        if (!confirm(`${matchMsg}\n\n¿Desea sobrescribir completamente «${target.label}» con este JSON?`)) {
          return;
        }
      }

      const rawPayload = isCreateRequestPayload(parsed)
        ? parsed
        : toCreateFormRequest(normalizeCodes(parsed as IIPForm));

      let savedId: string;
      if (target) {
        const res = await coreService.updateFormRaw(target.id, rawPayload);
        savedId = res.id || target.id;
      } else {
        const res = await coreService.createFormRaw(rawPayload);
        savedId = res.id;
      }

      await refreshData();
      setActiveFormById(savedId);
      setPostResult({
        success: true,
        message: target
          ? `Formulario «${parsed.label}» (${code}) actualizado correctamente (ID: ${savedId}).`
          : `Formulario «${parsed.label}» (${code}) importado y creado correctamente (ID: ${savedId}).`,
      });
    } catch (err: any) {
      setPostResult({
        success: false,
        message: err?.message || 'Error al importar el JSON en el servidor.',
      });
    } finally {
      setIsImportingJson(false);
    }
  };

  const toggleSection = (id: string) => {
    setExpandedSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyJson = () => {
    navigator.clipboard.writeText(JSON.stringify(activeForm, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadJson = (form: IIPForm) => {
    const dataStr =
      'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(form, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `IIP_Form_Schema_${form.code}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handlePostToBackend = async () => {
    setIsPosting(true);
    setPostResult(null);
    try {
      await saveFormDefinition(activeForm);
      setPostResult({
        success: true,
        message: `Formulario "${activeForm.label}" guardado y sincronizado con el servidor.`,
      });
    } catch (err: any) {
      setPostResult({
        success: false,
        message: err?.message || 'Error al registrar el formulario en el backend.',
      });
    } finally {
      setIsPosting(false);
    }
  };

  const openInEditorTab = (url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleOpenEditModal = async (form: IIPForm) => {
    if (isCheckingEdit) return;
    let targetId = form.id;
    if (form.is_synced_to_backend) {
      setIsCheckingEdit(true);
      try {
        const status = await coreService.getFormStatus(form.code);
        if (status?.has_submissions) {
          alert('Este formulario ya tiene respuestas, por lo que no se puede modificar.');
          return;
        }
        if (status?.edition_closed_at) {
          alert(
            'La edición de este formulario está cerrada, por lo que no se puede modificar. ' +
              'Si aún no tiene datos históricos cargados, puede reabrirla en «Cargas históricas».'
          );
          return;
        }
        if (status?.id) targetId = status.id;
      } catch (err: any) {
        alert(err?.message || 'No se pudo verificar si el formulario tiene respuestas.');
        return;
      } finally {
        setIsCheckingEdit(false);
      }
    }
    openInEditorTab(formEditRoute(targetId));
  };

  const handleDeleteForm = async (form: IIPForm) => {
    const extraWarning = form.is_synced_to_backend
      ? ' Se eliminará del servidor junto con sus asignaciones. Esta acción no se puede deshacer.'
      : '';
    if (confirm(`¿Está seguro de eliminar el formulario "${form.label}"?${extraWarning}`)) {
      try {
        await deleteForm(form.id);
      } catch (err: any) {
        alert(err?.message || 'No se pudo eliminar el formulario.');
      }
    }
  };

  const handleDuplicateForm = async (form: IIPForm) => {
    try {
      await duplicateForm(form.id);
    } catch (err: any) {
      alert(
        `${err?.message || 'No se pudo guardar la copia en el servidor.'} La copia quedó como borrador local: edítela y guárdela.`
      );
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {isCheckingEdit && (
        <div className="fixed inset-0 z-40 bg-white/70 backdrop-blur-[2px] flex flex-col items-center justify-center gap-3 cursor-wait">
          <Loader2 className="w-10 h-10 text-amber-500 animate-spin" />
          <p className="text-sm font-bold text-slate-800">Cargando la última versión del formulario…</p>
        </div>
      )}
      {/* Header with LabCapital Brand & Primary Action */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-amber-600 uppercase tracking-wider bg-amber-50 px-2.5 py-0.5 rounded-full border border-amber-200">
              Administración • LabCapital
            </span>
            <span className="text-[10px] px-2 py-0.5 rounded font-mono bg-slate-100 text-slate-600">
              POST / PUT /forms
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 mt-1">
            Gestor y Creador de Formularios IIP
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Cree, diseñe y gestione los instrumentos de recolección distritales con dimensiones, preguntas, tipos de campos y ponderaciones.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={jsonInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportJsonFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => jsonInputRef.current?.click()}
            disabled={isImportingJson}
            className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs rounded-xl border border-slate-200 shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            {isImportingJson ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
            ) : (
              <Upload className="w-3.5 h-3.5 text-amber-600" />
            )}
            <span>Importar JSON</span>
          </button>

          <a
            href={FORM_NEW_ROUTE}
            target="_blank"
            rel="noopener noreferrer"
            className="px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>Crear Nuevo Formulario</span>
          </a>

          <button
            onClick={handlePostToBackend}
            disabled={isPosting}
            className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            {isPosting ? (
              <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span>Sincronizar con API</span>
          </button>
        </div>
      </div>

      {postResult && (
        <div
          className={`p-4 rounded-2xl border text-xs flex items-center gap-2 animate-in fade-in ${
            postResult.success
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {postResult.success ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{postResult.message}</span>
        </div>
      )}

      {/* Available Forms Carousel / Grid */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
            <FileText className="w-4 h-4 text-amber-500" />
            <span>Formularios en el Sistema ({forms.length})</span>
          </h3>
          <span className="text-xs text-slate-400">Seleccione un formulario para ver y editar su estructura</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {forms.map((form) => {
            const isSelected = form.id === activeForm.id;
            const totalQuestions = countQuestions(form);

            return (
              <div
                key={form.id}
                onClick={() => setActiveFormById(form.id)}
                className={`p-5 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between space-y-4 ${
                  isSelected
                    ? 'bg-amber-50/40 border-amber-400 ring-2 ring-amber-400/20 shadow-md'
                    : 'bg-white border-slate-200 hover:border-slate-300 hover:shadow-xs'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 bg-slate-900 text-amber-400 rounded break-all">
                      {form.code}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {form.is_active ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full flex items-center gap-1">
                          <CheckCircle className="w-3 h-3" />
                          <span>Activo</span>
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 bg-slate-100 text-slate-500 rounded-full">
                          Inactivo
                        </span>
                      )}
                    </div>
                  </div>

                  <h4 className="font-bold text-slate-900 text-sm leading-snug">{form.label}</h4>
                  <p className="text-xs text-slate-500 line-clamp-2">{form.description}</p>

                  {(
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                        form.is_synced_to_backend
                          ? 'bg-sky-50 text-sky-700 border border-sky-200'
                          : 'bg-slate-50 text-slate-400 border border-slate-200'
                      }`}
                      title={
                        form.is_synced_to_backend
                          ? 'Ya existe en el servidor. Al guardar se actualiza (PUT) mientras no tenga respuestas.'
                          : 'Todavía no se ha enviado al servidor.'
                      }
                    >
                      {form.is_synced_to_backend ? '● Sincronizado con backend' : '○ Solo local'}
                    </span>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-900">Vigencia {form.year}</div>
                    <div className="text-[11px] text-slate-400">
                      {form.sections.length} componentes • {countVariables(form)} variables • {countIndicators(form)} indicadores • {totalQuestions} preguntas • pesos {formatWeight(formWeight(form))}/100{weightIsComplete(formWeight(form)) ? '' : ' ⚠'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEditModal(form);
                      }}
                      className="p-1.5 rounded-lg text-slate-600 hover:text-amber-700 hover:bg-amber-100/60 transition-colors"
                      title="Editar estructura"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDuplicateForm(form);
                      }}
                      className="p-1.5 rounded-lg text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 transition-colors"
                      title="Duplicar formulario"
                    >
                      <CopyIcon className="w-4 h-4" />
                    </button>
                    {form.year !== HIDE_JSON_YEAR && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDownloadJson(form);
                        }}
                        className="p-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        title="Descargar esquema JSON"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    )}
                    {forms.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteForm(form);
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                        title="Eliminar formulario"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected Form Inspector / Hierarchy View */}
      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        {/* Selected Form Header */}
        <div className="bg-slate-900 text-white p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
              <span>Formulario Seleccionado</span>
              <span>•</span>
              <span className="font-mono">{activeForm.code}</span>
              <span>•</span>
              <span>Versión {activeForm.version}</span>
              {(
                <>
                  <span>•</span>
                  <span
                    className={activeForm.is_synced_to_backend ? 'text-sky-400' : 'text-slate-500'}
                    title={
                      activeForm.is_synced_to_backend
                        ? 'Ya existe en el servidor. Al guardar se actualiza (PUT) mientras no tenga respuestas.'
                        : 'Todavía no se ha enviado al servidor.'
                    }
                  >
                    {activeForm.is_synced_to_backend ? '● Sincronizado con backend' : '○ Solo local'}
                  </span>
                </>
              )}
            </div>
            <h3 className="text-lg sm:text-xl font-bold text-white">{activeForm.label}</h3>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => handleOpenEditModal(activeForm)}
              className="px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
            >
              <Edit className="w-3.5 h-3.5" />
              <span>Editar en Diseñador</span>
            </button>

            {onGoToAssign && (
              <button
                onClick={() => onGoToAssign(activeForm.id)}
                className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs rounded-xl border border-slate-700 transition-colors flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5 text-amber-400" />
                <span>Asignar a Entidades</span>
              </button>
            )}
          </div>
        </div>

        {/* View Toggle Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50/70 px-6 pt-3">
          <button
            onClick={() => setActiveTab('visual')}
            className={`py-2.5 px-4 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors ${
              currentTab === 'visual'
                ? 'border-amber-500 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <Layers className="w-4 h-4 text-amber-500" />
            <span>Explorador de Variables, Indicadores y Preguntas</span>
          </button>
          {showJson && (
          <button
            onClick={() => setActiveTab('json')}
            className={`py-2.5 px-4 text-xs font-semibold flex items-center gap-2 border-b-2 transition-colors ${
              currentTab === 'json'
                ? 'border-amber-500 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <Code2 className="w-4 h-4 text-amber-500" />
            <span>Esquema JSON (POST/PUT /forms)</span>
          </button>
          )}
        </div>

        {/* Tab Content */}
        <div className="p-6">
          {currentTab === 'visual' ? (
            <div className="space-y-4">
              <FormTreeView form={activeForm} />
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between bg-slate-900 text-white p-3.5 rounded-t-2xl">
                <div className="flex items-center gap-2 text-xs">
                  <FileCode className="w-4 h-4 text-amber-400" />
                  <span className="font-mono">Payload JSON • POST/PUT /forms</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopyJson}
                    className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-white text-xs rounded-lg flex items-center gap-1.5 transition-colors"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-400" />
                    )}
                    <span>{copied ? 'Copiado' : 'Copiar JSON'}</span>
                  </button>
                  <button
                    onClick={() => handleDownloadJson(activeForm)}
                    className="px-3 py-1 bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold rounded-lg flex items-center gap-1.5 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar</span>
                  </button>
                </div>
              </div>

              <pre className="p-4 bg-slate-950 text-emerald-400 font-mono text-[11px] rounded-b-2xl overflow-x-auto max-h-[500px]">
                {JSON.stringify(activeForm, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
