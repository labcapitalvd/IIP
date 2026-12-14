import React from 'react';
import { AlertTriangle, Clock } from 'lucide-react';
import { EntityAssignment } from '../../types';
import { DueDateTone, getDueDateInfo } from '../../utils/dueDate';

interface Props {
  dueDate?: string | null;
  status?: EntityAssignment['status'];
  variant?: 'default' | 'header';
}

const DEFAULT_STYLES: Record<DueDateTone, string> = {
  normal: 'border-slate-200 bg-slate-100 text-slate-700',
  warning: 'border-amber-300 bg-amber-50 text-amber-800',
  urgent: 'border-rose-300 bg-rose-50 text-rose-800',
  expired: 'border-rose-300 bg-rose-100 text-rose-900',
};

const HEADER_STYLES: Record<DueDateTone, string> = {
  normal: 'border-white/25 bg-white/10 text-white',
  warning: 'border-amber-300/60 bg-amber-400/20 text-amber-100',
  urgent: 'border-rose-300/70 bg-rose-500/30 text-rose-100',
  expired: 'border-rose-300/80 bg-rose-600/40 text-white',
};

export const DueDateBadge: React.FC<Props> = ({ dueDate, status, variant = 'default' }) => {
  const info = getDueDateInfo(dueDate, status);
  if (!info) return null;

  const cls = variant === 'header' ? HEADER_STYLES[info.tone] : DEFAULT_STYLES[info.tone];
  const Icon = info.tone === 'expired' || info.tone === 'urgent' ? AlertTriangle : Clock;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${cls}`}
      data-due-tone={info.tone}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{info.label}</span>
    </span>
  );
};
