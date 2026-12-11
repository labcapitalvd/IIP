import { useCallback, useEffect, useRef, useState } from 'react';
import { FormSection, IIPForm } from '../types';

export const FORMS_CATALOG_CHANNEL = 'iip_forms_catalog';
export const FORMS_CATALOG_PING_KEY = 'iip_forms_catalog_ping';

export interface EditorDraftPayload {
  label: string;
  code: string;
  description: string;
  year: number;
  version: string;
  isActive: boolean;
  sections: FormSection[];
}

type SyncMessage =
  | { type: 'HELLO'; tabId: string; sentAt: number }
  | {
      type: 'STATE_SYNC';
      tabId: string;
      rev: number;
      draft: EditorDraftPayload;
      base: IIPForm | null;
      isSaving: boolean;
    }
  | { type: 'DRAFT_UPDATE'; tabId: string; rev: number; draft: EditorDraftPayload }
  | { type: 'SAVING'; tabId: string; isSaving: boolean }
  | { type: 'SAVED'; tabId: string; rev: number; savedForm: IIPForm }
  | { type: 'BYE'; tabId: string };

interface UseFormEditorSyncOptions {
  editorKey: string;
  ready: boolean;
  getDraft: () => EditorDraftPayload;
  getBase: () => IIPForm | null;
  getIsSaving: () => boolean;
  onRemoteDraft: (draft: EditorDraftPayload) => void;
  onRemoteBase: (base: IIPForm | null) => void;
  onRemoteSaving: (saving: boolean) => void;
  onRemoteSaved: (savedForm: IIPForm) => void;
}

const makeTabId = () => `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Sincroniza en vivo el borrador de un formulario abierto en múltiples pestañas
 * usando BroadcastChannel + respaldo por evento `storage` (100 % cliente, sin WS/SSE).
 */
export function useFormEditorSync({
  editorKey,
  ready,
  getDraft,
  getBase,
  getIsSaving,
  onRemoteDraft,
  onRemoteBase,
  onRemoteSaving,
  onRemoteSaved,
}: UseFormEditorSyncOptions) {
  const tabIdRef = useRef<string>(makeTabId());
  const revRef = useRef<number>(0);
  const peersRef = useRef<Set<string>>(new Set());
  const channelRef = useRef<BroadcastChannel | null>(null);
  const debounceRef = useRef<number | null>(null);

  const [peerCount, setPeerCount] = useState(0);
  const [remoteSaving, setRemoteSaving] = useState(false);

  const latest = useRef({
    ready,
    getDraft,
    getBase,
    getIsSaving,
    onRemoteDraft,
    onRemoteBase,
    onRemoteSaving,
    onRemoteSaved,
  });
  latest.current = {
    ready,
    getDraft,
    getBase,
    getIsSaving,
    onRemoteDraft,
    onRemoteBase,
    onRemoteSaving,
    onRemoteSaved,
  };

  const storageKey = `iip_form_editor_sync_${editorKey}`;

  const post = useCallback(
    (msg: SyncMessage, writeStorage = false) => {
      try {
        channelRef.current?.postMessage(msg);
      } catch {
        /* canal cerrado o no soportado */
      }
      if (writeStorage) {
        try {
          localStorage.setItem(storageKey, JSON.stringify({ ...msg, ts: Date.now() }));
        } catch {
          /* cuota llena */
        }
      }
    },
    [storageKey]
  );

  useEffect(() => {
    const tabId = tabIdRef.current;
    const channelName = `iip_form_editor_${editorKey}`;
    const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null;
    channelRef.current = bc;
    peersRef.current.clear();
    setPeerCount(0);
    setRemoteSaving(false);

    const handleMsg = (msg: SyncMessage | null | undefined) => {
      if (!msg || !msg.tabId || msg.tabId === tabId) return;

      if (msg.type === 'BYE') {
        peersRef.current.delete(msg.tabId);
        setPeerCount(peersRef.current.size);
        setRemoteSaving(false);
        return;
      }

      if (!peersRef.current.has(msg.tabId)) {
        peersRef.current.add(msg.tabId);
        setPeerCount(peersRef.current.size);
      }

      if (msg.type === 'HELLO') {
        if (latest.current.ready) {
          post({
            type: 'STATE_SYNC',
            tabId,
            rev: revRef.current,
            draft: latest.current.getDraft(),
            base: latest.current.getBase(),
            isSaving: latest.current.getIsSaving(),
          });
        }
        return;
      }

      if (msg.type === 'STATE_SYNC') {
        if (msg.rev >= revRef.current) {
          revRef.current = msg.rev;
          latest.current.onRemoteBase(msg.base);
          latest.current.onRemoteDraft(msg.draft);
        }
        setRemoteSaving(Boolean(msg.isSaving));
        latest.current.onRemoteSaving(Boolean(msg.isSaving));
        return;
      }

      if (msg.type === 'DRAFT_UPDATE') {
        if (msg.rev >= revRef.current) {
          revRef.current = msg.rev;
          latest.current.onRemoteDraft(msg.draft);
        }
        return;
      }

      if (msg.type === 'SAVING') {
        setRemoteSaving(msg.isSaving);
        latest.current.onRemoteSaving(msg.isSaving);
        return;
      }

      if (msg.type === 'SAVED') {
        revRef.current = Math.max(revRef.current, msg.rev);
        setRemoteSaving(false);
        latest.current.onRemoteSaving(false);
        latest.current.onRemoteSaved(msg.savedForm);
      }
    };

    if (bc) {
      bc.onmessage = (e) => handleMsg(e.data as SyncMessage);
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key !== storageKey || !e.newValue) return;
      try {
        handleMsg(JSON.parse(e.newValue) as SyncMessage);
      } catch {
        /* payload ignorado */
      }
    };
    window.addEventListener('storage', onStorage);

    const onUnload = () => post({ type: 'BYE', tabId }, true);
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);

    post({ type: 'HELLO', tabId, sentAt: Date.now() }, true);

    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
      post({ type: 'BYE', tabId }, true);
      bc?.close();
      channelRef.current = null;
    };
  }, [editorKey, post, storageKey]);

  const broadcastDraft = useCallback(
    (nextDraft: EditorDraftPayload) => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        revRef.current += 1;
        post({ type: 'DRAFT_UPDATE', tabId: tabIdRef.current, rev: revRef.current, draft: nextDraft }, true);
      }, 90);
    },
    [post]
  );

  const broadcastSaving = useCallback(
    (saving: boolean) => {
      post({ type: 'SAVING', tabId: tabIdRef.current, isSaving: saving }, true);
    },
    [post]
  );

  const broadcastSaved = useCallback(
    (savedForm: IIPForm) => {
      revRef.current += 1;
      post({ type: 'SAVED', tabId: tabIdRef.current, rev: revRef.current, savedForm }, true);
      try {
        const catBc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(FORMS_CATALOG_CHANNEL) : null;
        catBc?.postMessage({ type: 'FORM_SAVED', formId: savedForm.id, at: Date.now() });
        catBc?.close();
      } catch {
        /* sin BroadcastChannel */
      }
      try {
        localStorage.setItem(FORMS_CATALOG_PING_KEY, String(Date.now()));
      } catch {
        /* cuota */
      }
    },
    [post]
  );

  return { peerCount, remoteSaving, broadcastDraft, broadcastSaving, broadcastSaved };
}

/** Permite a `FormsManager` refrescar automáticamente el catálogo cuando otra pestaña guarda un formulario. */
export function useFormsCatalogSync(onRefresh: () => void) {
  const latestRefresh = useRef(onRefresh);
  latestRefresh.current = onRefresh;

  useEffect(() => {
    const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(FORMS_CATALOG_CHANNEL) : null;
    if (bc) {
      bc.onmessage = (e) => {
        if (e.data?.type === 'FORM_SAVED') latestRefresh.current();
      };
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === FORMS_CATALOG_PING_KEY) latestRefresh.current();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      bc?.close();
    };
  }, []);
}
