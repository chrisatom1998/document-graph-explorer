// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useCorpusStore } from './corpusStore';
import { clearRuntimeStores } from './runtimeStores';
import { useCrate } from './useCrate';

afterEach(() => {
  cleanup();
  useCorpusStore.getState().reset();
  clearRuntimeStores();
  localStorage.clear();
});

it('shares the crate between views, then clears temporary lists when replacing an import', () => {
  useCorpusStore.getState().setEphemeral('Imported graph', 'imported');
  const library = renderHook(() => useCrate());
  const assistant = renderHook(() => useCrate());
  const favorites = renderHook(() => useCrate('favorites'));
  act(() => { library.result.current.toggle('clip'); });
  expect(assistant.result.current.ids).toEqual(['clip']);
  expect(favorites.result.current.ids).toEqual([]);
  act(() => { favorites.result.current.toggle('clip'); });
  act(() => {
    clearRuntimeStores();
    useCorpusStore.getState().setEphemeral('Imported graph', 'imported');
  });
  expect(assistant.result.current.ids).toEqual([]);
  expect(favorites.result.current.ids).toEqual([]);
  expect(localStorage.length).toBe(0);
});

it('retains the saved local crate when switching collections', () => {
  useCorpusStore.getState().setLocalState([], 'library-one');
  const library = renderHook(() => useCrate());
  act(() => { library.result.current.toggle('local'); });
  expect(localStorage.getItem('dge:dj-crate:library-one')).toEqual('["local"]');
  act(() => {
    clearRuntimeStores();
    useCorpusStore.getState().setLocalState([], 'library-two');
  });
  expect(library.result.current.ids).toEqual([]);
  act(() => useCorpusStore.getState().setLocalState([], 'library-one'));
  expect(library.result.current.ids).toEqual(['local']);
});
