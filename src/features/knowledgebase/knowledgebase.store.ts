/**
 * Knowledge-base feature state (ADR-005 colocated store; ADR-020).
 *
 * Holds the ACTIVE DOCUMENT'S BINDING (which collections this .docx uses),
 * persisted inside the document itself via Office settings rather than app
 * storage — so it travels with the file.
 *
 * The collection list itself is server cache owned by TanStack Query
 * (`useKbCollections`); this store holds only what Query cannot.
 */
import { create } from 'zustand';
import type { CollectionStatus } from '../../types/knowledgebase';

/** Office document-settings key holding the bound collection ids. */
export const KB_BINDING_KEY = 'gretta:kbCollections';

/**
 * The key the pre-rebrand build wrote into documents (ADR-024). Bindings live
 * inside the .docx, so documents a user already bound would silently stop
 * retrieving after the rename. Read-only fallback: GRETTA adopts it and writes
 * the current key from then on. Delete for a clean break.
 */
export const LEGACY_KB_BINDING_KEY = 'wordllama:kbCollections';

export interface KnowledgeBaseState {
  /** Collections bound to the open document (from Office document settings). */
  boundCollectionIds: string[];
  /** True once the binding has been read from the document. */
  bindingLoaded: boolean;

  setBinding: (ids: string[]) => void;
  markBindingLoaded: () => void;
}

export const useKnowledgeBaseStore = create<KnowledgeBaseState>()((set) => ({
  boundCollectionIds: [],
  bindingLoaded: false,

  setBinding: (ids) => {
    set({ boundCollectionIds: [...new Set(ids)] });
  },
  markBindingLoaded: () => {
    set({ bindingLoaded: true });
  },
}));

/** Human-readable one-liner for a collection's current indexing state. */
export function describePhase(status: CollectionStatus): string {
  switch (status.phase) {
    case 'disabled':
      return 'No folders configured';
    case 'idle':
      return 'Waiting to index';
    case 'scanning':
      return 'Scanning folders…';
    case 'indexing':
      return 'Indexing…';
    case 'ollama-unreachable':
      return 'Paused — Ollama unreachable';
    case 'error':
      return status.message ?? 'Indexing error';
    case 'ready':
      return status.chunkCount === 0 ? 'Indexed, but nothing searchable yet' : 'Ready to search';
  }
}
