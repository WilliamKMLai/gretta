/**
 * Reads and writes the active document's knowledge-base binding (ADR-020).
 *
 * The binding is stored in the .docx through `Office.context.document.settings`
 * (behind the office service — rule zero), so it survives copy/rename/move and
 * travels with the file. Any set of documents that should draw on the same
 * material binds to the same collection, and because the binding is part of the
 * file, a template that carries one passes it to every document created from it;
 * an unrelated document keeps its own binding, or none. In browser dev mode the
 * office mock keeps it in memory.
 */
import { useCallback, useEffect } from 'react';
import { getServices } from '../../app/services';
import {
  KB_BINDING_KEY,
  LEGACY_KB_BINDING_KEY,
  useKnowledgeBaseStore,
} from './knowledgebase.store';

function parseIds(raw: string | null): string[] {
  if (raw === null || raw.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

let inflight: { office: unknown; token: object; promise: Promise<string[]> } | null = null;

/**
 * Idempotently hydrates the open document's KB collection binding from Office
 * document settings. Safe to call at app boot, from `KbBindingChip`, and before
 * RAG retrieval in `useGeneration`: concurrent callers share one read per
 * Office host, and settled bindings return immediately.
 */
export async function ensureDocumentBinding(): Promise<string[]> {
  const current = useKnowledgeBaseStore.getState();
  if (current.bindingLoaded) return current.boundCollectionIds;

  const office = getServices().office;
  if (inflight?.office === office) return inflight.promise;

  const token = {};
  const promise = (async (): Promise<string[]> => {
    try {
      let raw = await office.getDocumentSetting(KB_BINDING_KEY);
      // A document bound by the pre-rebrand build (ADR-024).
      raw ??= await office.getDocumentSetting(LEGACY_KB_BINDING_KEY);
      const ids = parseIds(raw);
      if (getServices().office === office) {
        const store = useKnowledgeBaseStore.getState();
        if (!store.bindingLoaded) {
          const unchanged =
            ids.length === store.boundCollectionIds.length &&
            ids.every((id, index) => id === store.boundCollectionIds[index]);
          if (!unchanged) {
            store.setBinding(ids);
          }
          store.markBindingLoaded();
        }
        return useKnowledgeBaseStore.getState().boundCollectionIds;
      }
      return ids;
    } catch {
      if (getServices().office === office) {
        useKnowledgeBaseStore.getState().markBindingLoaded();
      }
      return useKnowledgeBaseStore.getState().boundCollectionIds;
    } finally {
      if (inflight?.token === token) inflight = null;
    }
  })();

  inflight = { office, token, promise };
  return promise;
}

export interface UseDocumentBindingResult {
  boundCollectionIds: string[];
  bindingLoaded: boolean;
  /** Adds or removes one collection from the open document's binding. */
  toggleCollection: (id: string, bound: boolean) => Promise<void>;
}

export function useDocumentBinding(): UseDocumentBindingResult {
  const boundCollectionIds = useKnowledgeBaseStore((state) => state.boundCollectionIds);
  const bindingLoaded = useKnowledgeBaseStore((state) => state.bindingLoaded);

  useEffect(() => {
    if (!bindingLoaded) {
      void ensureDocumentBinding();
    }
  }, [bindingLoaded]);

  const toggleCollection = useCallback(async (id: string, bound: boolean): Promise<void> => {
    const current = useKnowledgeBaseStore.getState().boundCollectionIds;
    const next = bound ? [...new Set([...current, id])] : current.filter((value) => value !== id);
    const store = useKnowledgeBaseStore.getState();
    store.setBinding(next);
    store.markBindingLoaded();
    await getServices().office.setDocumentSetting(
      KB_BINDING_KEY,
      next.length === 0 ? null : JSON.stringify(next),
    );
  }, []);

  return { boundCollectionIds, bindingLoaded, toggleCollection };
}
