/**
 * Document-binding tests (ADR-020). The binding must live in the document via
 * the office seam, so that both patterns hold without any app-level state: one
 * document using its own collection, and any number of related documents
 * sharing a single collection.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockOfficeService } from '../../services/office';
import { getServices, setServices } from '../../app/services';
import {
  KB_BINDING_KEY,
  LEGACY_KB_BINDING_KEY,
  useKnowledgeBaseStore,
} from './knowledgebase.store';
import { ensureDocumentBinding, useDocumentBinding } from './useDocumentBinding';

beforeEach(() => {
  setServices({ office: new MockOfficeService({}) });
  useKnowledgeBaseStore.setState({ boundCollectionIds: [], bindingLoaded: false, progress: {} });
});

describe('ensureDocumentBinding', () => {
  it('hydrates bound collection ids imperatively before any KB view mounts', async () => {
    await getServices().office.setDocumentSetting(
      KB_BINDING_KEY,
      JSON.stringify(['refs', 'protocols']),
    );
    const ids = await ensureDocumentBinding();
    expect(ids).toEqual(['refs', 'protocols']);
    expect(useKnowledgeBaseStore.getState()).toMatchObject({
      boundCollectionIds: ['refs', 'protocols'],
      bindingLoaded: true,
    });
  });

  it('falls back to the pre-rebrand legacy binding key when current key is absent', async () => {
    await getServices().office.setDocumentSetting(
      LEGACY_KB_BINDING_KEY,
      JSON.stringify(['legacy-col']),
    );
    const ids = await ensureDocumentBinding();
    expect(ids).toEqual(['legacy-col']);
    expect(useKnowledgeBaseStore.getState().boundCollectionIds).toEqual(['legacy-col']);
  });

  it('deduplicates concurrent calls and skips re-reading once loaded', async () => {
    await getServices().office.setDocumentSetting(KB_BINDING_KEY, JSON.stringify(['refs']));
    const spy = vi.spyOn(getServices().office, 'getDocumentSetting');

    const [first, second] = await Promise.all([ensureDocumentBinding(), ensureDocumentBinding()]);
    expect(first).toEqual(['refs']);
    expect(second).toEqual(['refs']);
    expect(spy).toHaveBeenCalledTimes(1);

    await ensureDocumentBinding();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('swallows Office read errors without throwing and marks bindingLoaded', async () => {
    vi.spyOn(getServices().office, 'getDocumentSetting').mockRejectedValue(
      new Error('Office host unavailable'),
    );
    await expect(ensureDocumentBinding()).resolves.toEqual([]);
    expect(useKnowledgeBaseStore.getState().bindingLoaded).toBe(true);
  });
});

describe('useDocumentBinding', () => {
  it('starts unbound when the document carries no setting', async () => {
    const { result } = renderHook(() => useDocumentBinding());
    await waitFor(() => {
      expect(result.current.bindingLoaded).toBe(true);
    });
    expect(result.current.boundCollectionIds).toEqual([]);
  });

  it('reads an existing binding out of the document', async () => {
    await getServices().office.setDocumentSetting(KB_BINDING_KEY, JSON.stringify(['refs']));
    const { result } = renderHook(() => useDocumentBinding());
    await waitFor(() => {
      expect(result.current.boundCollectionIds).toEqual(['refs']);
    });
  });

  it('ignores a corrupt binding value instead of throwing', async () => {
    await getServices().office.setDocumentSetting(KB_BINDING_KEY, '{not json');
    const { result } = renderHook(() => useDocumentBinding());
    await waitFor(() => {
      expect(result.current.bindingLoaded).toBe(true);
    });
    expect(result.current.boundCollectionIds).toEqual([]);
  });

  it('persists a newly bound collection into the document', async () => {
    const { result } = renderHook(() => useDocumentBinding());
    await waitFor(() => {
      expect(result.current.bindingLoaded).toBe(true);
    });
    await act(async () => {
      await result.current.toggleCollection('refs', true);
    });
    expect(result.current.boundCollectionIds).toEqual(['refs']);
    expect(await getServices().office.getDocumentSetting(KB_BINDING_KEY)).toBe('["refs"]');
  });

  it('clears the document setting when the last collection is unbound', async () => {
    await getServices().office.setDocumentSetting(KB_BINDING_KEY, JSON.stringify(['refs']));
    const { result } = renderHook(() => useDocumentBinding());
    await waitFor(() => {
      expect(result.current.boundCollectionIds).toEqual(['refs']);
    });
    await act(async () => {
      await result.current.toggleCollection('refs', false);
    });
    expect(result.current.boundCollectionIds).toEqual([]);
    expect(await getServices().office.getDocumentSetting(KB_BINDING_KEY)).toBeNull();
  });

  it('does not duplicate an already-bound collection', async () => {
    const { result } = renderHook(() => useDocumentBinding());
    await waitFor(() => {
      expect(result.current.bindingLoaded).toBe(true);
    });
    await act(async () => {
      await result.current.toggleCollection('refs', true);
      await result.current.toggleCollection('refs', true);
    });
    expect(result.current.boundCollectionIds).toEqual(['refs']);
  });
});
