import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { FormQuestion } from '../../types';
import { questionFields } from '../../utils/formTree';
import {
  parseQuestionHelp,
  QuestionExample,
  QuestionHelpData,
  serializeQuestionHelp,
} from '../../utils/questionHelp';

interface QuestionHelpEditorProps {
  question: FormQuestion;
  onChange: (helpText: string) => void;
  inputCls: string;
  labelCls: string;
}

/**
 * Editor estructurado de ayuda de pregunta para el FormBuilder:
 * - Enfoque (qué busca evaluar la pregunta)
 * - Microayuda operativa (instrucción corta)
 * - Ejemplos de respuesta estructurados por filas Campo: Valor, con autocompletado desde los campos de la pregunta
 */
export const QuestionHelpEditor: React.FC<QuestionHelpEditorProps> = ({
  question,
  onChange,
  inputCls,
  labelCls,
}) => {
  const [draft, setDraft] = useState<QuestionHelpData>(() => parseQuestionHelp(question.help_text));
  const lastEmittedRef = useRef<string>(question.help_text ?? '');
  const prevQuestionIdRef = useRef<string>(question.id);

  useEffect(() => {
    const incoming = question.help_text ?? '';
    if (prevQuestionIdRef.current !== question.id || incoming !== lastEmittedRef.current) {
      prevQuestionIdRef.current = question.id;
      lastEmittedRef.current = incoming;
      setDraft(parseQuestionHelp(incoming));
    }
  }, [question.id, question.help_text]);

  const commit = (next: QuestionHelpData) => {
    setDraft(next);
    const serialized = serializeQuestionHelp(next);
    lastEmittedRef.current = serialized;
    onChange(serialized);
  };

  const fields = questionFields(question);
  const hasStructuredFields = fields.length > 1 || question.card_template.is_repeatable;

  const buildTemplateRows = () =>
    hasStructuredFields
      ? fields
          .filter((f) => f.label?.trim())
          .map((f) => ({
            label: f.label.trim(),
            value: '',
          }))
      : [{ label: '', value: '' }];

  const addExample = () => {
    const rows = buildTemplateRows();
    commit({
      ...draft,
      examples: [...draft.examples, { rows: rows.length > 0 ? rows : [{ label: '', value: '' }] }],
    });
  };

  const removeExample = (exIdx: number) => {
    commit({
      ...draft,
      examples: draft.examples.filter((_, i) => i !== exIdx),
    });
  };

  const updateExample = (exIdx: number, updater: (ex: QuestionExample) => QuestionExample) => {
    commit({
      ...draft,
      examples: draft.examples.map((ex, i) => (i === exIdx ? updater(ex) : ex)),
    });
  };

  const applyTemplateToExample = (exIdx: number) => {
    const templateRows = buildTemplateRows();
    if (templateRows.length === 0) return;
    updateExample(exIdx, (ex) => {
      const existingByLabel = new Map(
        ex.rows.filter((r) => r.label).map((r) => [r.label!.toLowerCase(), r.value]),
      );
      return {
        rows: templateRows.map((tr) => ({
          label: tr.label,
          value: tr.label ? existingByLabel.get(tr.label.toLowerCase()) ?? '' : '',
        })),
      };
    });
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
      <div>
        <label className={labelCls}>Enfoque de la pregunta</label>
        <textarea
          rows={2}
          className={`${inputCls} max-h-40 min-h-[54px] overflow-y-auto resize-y`}
          value={draft.enfoque}
          onChange={(e) => commit({ ...draft, enfoque: e.target.value })}
          placeholder="Explique qué busca evaluar esta pregunta (aparece primero bajo el enunciado)"
        />
      </div>

      <div>
        <label className={labelCls}>Microayuda operativa (opcional)</label>
        <input
          type="text"
          className={inputCls}
          value={draft.microHelp}
          onChange={(e) => commit({ ...draft, microHelp: e.target.value })}
          placeholder="Ej: Seleccione todas las que apliquen, Discrimine por año..."
        />
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`${labelCls} mb-0 flex items-center gap-1.5`}>
            <BookOpen className="h-3.5 w-3.5 text-slate-500" />
            Ejemplos de respuesta ({draft.examples.length})
          </span>
          <button
            type="button"
            onClick={addExample}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            <Plus className="h-3 w-3" />
            Agregar ejemplo
          </button>
        </div>

        {draft.examples.length === 0 ? (
          <p className="text-[11px] text-slate-400">
            Sin ejemplos. Al agregar uno{hasStructuredFields ? ', se precargan los campos de la pregunta.' : '.'}
          </p>
        ) : (
          <div className="space-y-2">
            {draft.examples.map((ex, exIdx) => (
              <div key={exIdx} className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                    Ejemplo {exIdx + 1}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {hasStructuredFields && (
                      <button
                        type="button"
                        onClick={() => applyTemplateToExample(exIdx)}
                        title="Completar filas con los campos actuales de la pregunta"
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                      >
                        <Sparkles className="h-3 w-3 text-indigo-500" />
                        Usar campos
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => removeExample(exIdx)}
                      title="Eliminar ejemplo"
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {ex.rows.map((row, rIdx) => {
                    const matchedField = row.label
                      ? fields.find((f) => f.label.trim().toLowerCase() === row.label!.toLowerCase())
                      : undefined;
                    return (
                      <div key={rIdx} className="grid grid-cols-1 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] gap-1.5 items-center">
                        <input
                          type="text"
                          className={`${inputCls} py-1 text-xs`}
                          value={row.label ?? ''}
                          onChange={(e) =>
                            updateExample(exIdx, (cur) => ({
                              rows: cur.rows.map((r, j) => (j === rIdx ? { ...r, label: e.target.value } : r)),
                            }))
                          }
                          placeholder="Campo (opcional)"
                        />
                        <input
                          type="text"
                          className={`${inputCls} py-1 text-xs`}
                          value={row.value}
                          onChange={(e) =>
                            updateExample(exIdx, (cur) => ({
                              rows: cur.rows.map((r, j) => (j === rIdx ? { ...r, value: e.target.value } : r)),
                            }))
                          }
                          placeholder={
                            matchedField?.is_required
                              ? 'Valor de ejemplo (campo obligatorio)'
                              : 'Valor de ejemplo'
                          }
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateExample(exIdx, (cur) => ({
                              rows: cur.rows.filter((_, j) => j !== rIdx),
                            }))
                          }
                          title="Quitar fila"
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 justify-self-end"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    updateExample(exIdx, (cur) => ({
                      rows: [...cur.rows, { label: '', value: '' }],
                    }))
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-800"
                >
                  <Plus className="h-3 w-3" />
                  Agregar fila
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
