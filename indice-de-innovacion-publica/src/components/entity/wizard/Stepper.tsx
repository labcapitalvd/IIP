import React from 'react';
import { Check } from 'lucide-react';

export type WizardStage = 'info' | 'components' | 'fill' | 'review' | 'done';

export const STAGES: { id: WizardStage; label: string }[] = [
  { id: 'info', label: 'Información general' },
  { id: 'components', label: 'Componentes' },
  { id: 'fill', label: 'Diligenciamiento' },
  { id: 'review', label: 'Revisión' },
  { id: 'done', label: 'Envío' },
];

interface StepperProps {
  current: WizardStage;
  onNavigate?: (stage: WizardStage) => void;
  disabledStages?: WizardStage[];
}

export const Stepper: React.FC<StepperProps> = ({ current, onNavigate, disabledStages = [] }) => {
  const currentIdx = STAGES.findIndex((s) => s.id === current);
  return (
    <nav aria-label="Etapas del diligenciamiento" className="bg-white px-4 pb-3 pt-4 sm:px-6">
      <ol className="mx-auto flex max-w-5xl items-start">
        {STAGES.map((s, i) => {
          const done = i < currentIdx;
          const active = i === currentIdx;
          return (
            <li
              key={s.id}
              aria-current={active ? 'step' : undefined}
              className="relative flex flex-1 flex-col items-center"
            >
              {i > 0 && (
                <span
                  className={`absolute right-1/2 top-[18px] h-0.5 w-full ${i <= currentIdx ? (i === currentIdx ? 'bg-iip-yellow' : 'bg-iip-green') : 'bg-slate-300'}`}
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                className={`relative z-10 flex flex-col items-center gap-1.5 select-none rounded-lg px-1 ${done && onNavigate ? 'cursor-pointer hover:text-iip-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-iip-navy' : 'cursor-default'}`}
                disabled={!done || current === 'done' || !onNavigate || disabledStages.includes(s.id)}
                onClick={() => onNavigate?.(s.id)}
                aria-label={done ? `Volver a ${s.label}` : s.label}
              >
                <span
                  className={`flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold ${
                    done ? 'bg-iip-green text-white' : active ? 'bg-iip-yellow text-iip-ink ring-4 ring-iip-yellow/30' : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  {done ? <Check className="h-5 w-5" aria-hidden="true" /> : i + 1}
                </span>
                <span className={`hidden text-center text-sm sm:block ${active ? 'font-bold text-iip-ink' : 'text-iip-muted'}`}>{s.label}</span>
                <span className="sr-only">
                  {s.label} ({done ? 'completado' : active ? 'paso actual' : 'pendiente'})
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mt-1 text-center text-xs font-semibold text-iip-muted">Etapa {currentIdx + 1} de {STAGES.length}</p>
      <p className="mt-1 text-center text-xs font-bold text-iip-ink sm:hidden">{STAGES[currentIdx].label}</p>
    </nav>
  );
};
