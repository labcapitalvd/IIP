import React, { useState } from 'react';
import { BookOpen, ChevronDown, HelpCircle } from 'lucide-react';
import { parseQuestionHelp } from '../../../utils/questionHelp';

interface QuestionHelpProps {
  helpText?: string | null;
}

/**
 * Renderiza la ayuda de una pregunta:
 * 1. Microayuda operativa (* instrucción breve), siempre visible si existe.
 * 2. Panel colapsable principal con el Enfoque de la pregunta.
 * 3. Dentro del panel (solo visible al desplegar la ayuda), cada ejemplo es un acordeón individual colapsable.
 */
export const QuestionHelp: React.FC<QuestionHelpProps> = ({ helpText }) => {
  const [helpOpen, setHelpOpen] = useState(false);
  const [openExamples, setOpenExamples] = useState<Set<number>>(() => new Set());
  const { enfoque, microHelp, examples } = parseQuestionHelp(helpText);

  if (!enfoque && !microHelp && examples.length === 0) return null;

  const hasExpandableHelp = Boolean(enfoque) || examples.length > 0;
  const toggleLabel =
    enfoque && examples.length > 0
      ? `Ver enfoque y ejemplos (${examples.length})`
      : enfoque
        ? 'Ver enfoque de la pregunta'
        : examples.length === 1
          ? 'Ver ejemplo de respuesta'
          : `Ver ejemplos de respuesta (${examples.length})`;

  const toggleExample = (idx: number) => {
    setOpenExamples((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <div className="mt-2 space-y-2">
      {microHelp && (
        <p className="text-xs font-medium text-iip-navy-700">
          <span aria-hidden="true">* </span>
          {microHelp}
        </p>
      )}

      {hasExpandableHelp && (
        <div className="rounded-xl border border-iip-navy-100 bg-iip-navy-50/40">
          <button
            type="button"
            aria-expanded={helpOpen}
            onClick={() => setHelpOpen((prev) => !prev)}
            className="iip-focus flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-left text-xs font-semibold text-iip-navy-800 transition-colors hover:bg-iip-navy-50/80"
          >
            <span className="flex items-center gap-2">
              <HelpCircle className="h-3.5 w-3.5 shrink-0 text-iip-navy-600" aria-hidden="true" />
              {toggleLabel}
            </span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-iip-navy-600 transition-transform duration-200 ${helpOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          {helpOpen && (
            <div className="space-y-2.5 border-t border-iip-navy-100 px-3.5 py-3">
              {enfoque && (
                <div className="text-sm leading-relaxed text-iip-navy-900">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-iip-navy-700">Enfoque:</p>
                  <p className="mt-0.5 whitespace-pre-line">{enfoque}</p>
                </div>
              )}

              {examples.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {examples.map((ex, idx) => {
                    const isOpen = openExamples.has(idx);
                    return (
                      <div key={idx} className="rounded-lg border border-slate-200 bg-white">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => toggleExample(idx)}
                          className="iip-focus flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50"
                        >
                          <span className="flex items-center gap-1.5">
                            <BookOpen className="h-3.5 w-3.5 shrink-0 text-iip-navy-600" aria-hidden="true" />
                            Ejemplo {idx + 1}
                          </span>
                          <ChevronDown
                            className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
                            aria-hidden="true"
                          />
                        </button>

                        {isOpen && (
                          <div className="border-t border-slate-100 px-3 py-2.5 text-xs text-slate-700">
                            <dl className="space-y-1">
                              {(() => {
                                let inGroup = false;
                                return ex.rows.map((row, rIdx) => {
                                  if (row.label && !row.value) {
                                    inGroup = true;
                                    return (
                                      <div key={rIdx} className="leading-relaxed">
                                        <dt className="font-semibold text-slate-900">{row.label}:</dt>
                                      </div>
                                    );
                                  }
                                  if (row.label && row.value) {
                                    inGroup = false;
                                    return (
                                      <div key={rIdx} className="leading-relaxed">
                                        <dt className="inline font-semibold text-slate-900">{row.label}: </dt>
                                        <dd className="inline whitespace-pre-line text-slate-700">{row.value}</dd>
                                      </div>
                                    );
                                  }
                                  return (
                                    <div key={rIdx} className={`leading-relaxed ${inGroup ? 'pl-3' : ''}`}>
                                      <dd className="whitespace-pre-line text-slate-700">{row.value}</dd>
                                    </div>
                                  );
                                });
                              })()}
                            </dl>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
