import { EntityAssignment } from '../types';

export const DUE_DATE_THRESHOLDS = {
  warningDays: 7,
  urgentDays: 1,
} as const;

export type DueDateTone = 'normal' | 'warning' | 'urgent' | 'expired';

export interface DueDateInfo {
  daysLeft: number;
  tone: DueDateTone;
  label: string;
}

const MS_PER_DAY = 86_400_000;

/** Convierte `YYYY-MM-DD` o ISO en fecha calendario local (sin desfase por zona horaria). */
export const parseDueDay = (iso?: string | null): Date | null => {
  if (!iso) return null;
  const datePart = iso.slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  if (match) {
    const [, y, m, d] = match;
    return new Date(Number(y), Number(m) - 1, Number(d));
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
};

/** Calcula días restantes, etiqueta y nivel de alerta para una fecha límite (HU-38). */
export const getDueDateInfo = (
  dueDate?: string | null,
  status?: EntityAssignment['status'],
  thresholds = DUE_DATE_THRESHOLDS,
  now: Date = new Date()
): DueDateInfo | null => {
  if (!dueDate || status === 'submitted') return null;
  const dueDay = parseDueDay(dueDate);
  if (!dueDay) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysLeft = Math.round((dueDay.getTime() - today.getTime()) / MS_PER_DAY);

  if (daysLeft < 0) {
    return { daysLeft, tone: 'expired', label: 'Vencido' };
  }
  if (daysLeft === 0) {
    return { daysLeft, tone: 'urgent', label: 'Vence hoy' };
  }
  if (daysLeft === 1) {
    return { daysLeft, tone: 'urgent', label: 'Queda 1 día' };
  }
  if (daysLeft <= thresholds.urgentDays) {
    return { daysLeft, tone: 'urgent', label: `Quedan ${daysLeft} días` };
  }
  if (daysLeft <= thresholds.warningDays) {
    return { daysLeft, tone: 'warning', label: `Quedan ${daysLeft} días` };
  }
  return { daysLeft, tone: 'normal', label: `Quedan ${daysLeft} días` };
};
