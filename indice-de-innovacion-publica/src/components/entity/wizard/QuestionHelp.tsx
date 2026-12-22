import React, { useState } from 'react';
import { BookOpen, ChevronDown } from 'lucide-react';
import { parseQuestionHelp } from '../../../utils/questionHelp';

interface QuestionHelpProps {
  helpText?: string | null;
}

/**
 * Renderiza la ayuda de una pregunta en orden jerárquico:
 * 1. Enfoque (qué evalúa la pregunta)
 * 2. Microayuda operativa (* instrucción breve)
 * 3. Acordeón colapsable con ejemplos estructurados de respuesta
 */
export const QuestionHelp: React.FC<QuestionHelpProps> = ({ helpText }) => {
  const [open, setOpen] = useState(false);
  const { enfoque, microHelp, examples } = parseQuestionHelp(helpText);

  if (!enfoque && !microHelp && examples.length === 0) return null;

  return (
    <div className="mt-2 space-y-2">
      {enfoque && (
        <div className="rounded-xl border border-iip-navy-100 bg-iip-navy-50/40 px-3.5 py-2.5 text-sm leading-relaxed text-iip-navy-900">
          <p className="text-xs font-bold uppercase tracking-wide text-iip-navy-700">Enfoque:</p>
          <p className="mt-0.5 whitespace-pre-line">{enfoque}</p>
        </div>
      )}

      {microHelp && (
        <p className="text-xs font-medium text-iip-navy-700">
          <span aria-hidden="true">* </span>
          {microHelp}
        </p>
      )}

      {examples.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
            className="iip-focus flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-left text-xs font-semibold text-iip-navy-800 transition-colors hover:bg-slate-100/80"
          >
            <span className="flex items-center gap-2">
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-iip-navy-600" aria-hidden="true" />
              {examples.length === 1
                ? 'Ver ejemplo de respuesta'
                : `Ver ejemplos de respuesta (${examples.length})`}
            </span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-slate-500 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          {open && (
            <div className="space-y-2.5 border-t border-slate-200 px-3.5 py-3">
              {examples.map((ex, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-slate-200/80 bg-white px-3 py-2.5 text-xs text-slate-700 shadow-2xs"
                >
                  {examples.length > 1 && (
                    <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-iip-navy-700">
                      Ejemplo {idx + 1}
                    </p>
                  )}
                  <dl className="space-y-1">
                    {ex.rows.map((row, rIdx) => (
                      <div key={rIdx} className="leading-relaxed">
                        {row.label ? (
                          <>
                            <dt className="inline font-semibold text-slate-900">{row.label}: </dt>
                            <dd className="inline whitespace-pre-line text-slate-700">{row.value}</dd>
                          </>
                        ) : (
                          <dd className="whitespace-pre-line text-slate-700">{row.value}</dd>
                        )}
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
