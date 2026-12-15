import React from 'react';
import { LogOut, UserCircle2 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { EntityAssignment } from '../../../types';
import { DueDateBadge } from '../../common/DueDateBadge';
import { IipLogo } from './IipLogo';

interface WizardHeaderProps {
  onExit: () => void;
  dueDate?: string | null;
  status?: EntityAssignment['status'];
}

export const WizardHeader: React.FC<WizardHeaderProps> = ({ onExit, dueDate, status }) => {
  const { user, logout, isLoading } = useAuth();
  return (
    <header className="relative overflow-hidden bg-iip-navy">
      <div className="pointer-events-none absolute inset-y-0 right-[22%] hidden w-10 -skew-x-[28deg] bg-iip-yellow md:block" aria-hidden="true" />
      <div className="relative mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:flex-nowrap sm:gap-4 sm:px-6 sm:py-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <button type="button" onClick={onExit} className="iip-focus shrink-0 rounded-lg" aria-label="Volver a mis formularios">
            <IipLogo />
          </button>
          <DueDateBadge dueDate={dueDate} status={status} variant="header" />
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-2 sm:gap-3">
          <UserCircle2 className="hidden h-10 w-10 shrink-0 text-white sm:block" aria-hidden="true" />
          <div className="min-w-0 max-w-[10.5rem] text-right sm:max-w-xs sm:text-left">
            <p className="truncate text-sm font-bold text-white sm:text-base">{user?.contact_person || user?.username}</p>
            <p className="truncate text-xs text-white/80 sm:text-sm">{user?.actor_label || 'Entidad pública'}</p>
          </div>
          <button
            type="button"
            onClick={() => logout()}
            disabled={isLoading}
            title="Cerrar sesión"
            aria-label="Cerrar sesión"
            className="iip-focus shrink-0 rounded-lg p-2 text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <LogOut className="h-5 w-5" />
          </button>
        </div>
      </div>
    </header>
  );
};
