// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../../model/types';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import { getOriginal, holdOriginalForPlayback } from '../../persistence/originals';

vi.mock('../../persistence/originals', async importOriginal => ({
  ...await importOriginal<typeof import('../../persistence/originals')>(),
  getOriginal: vi.fn(async (id: string) => ({ name: `${id}.wav`, blob: new Blob(['x']) })),
}));

import NowPlayingAudio, { CLIP_GONE_GRACE_MS } from './NowPlayingAudio';
import { playClip, resetPlayer, seekTo, skip, togglePlayback, usePlayerStore } from './player';
import { Scrubber, useClipPeaks } from './parts';

const node = (id: string, fileType: DocNode['fileType']): DocNode => ({
  id, kind: 'document', title: id, fileType, topics: [], entities: [], keywords: [],
  wordCount: 1, cluster: 0, degree: 0, status: 'ok',
});

describe('shared player', () => {
  const pause = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => 'blob:clip');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
    useGraphStore.getState().reset();
    useGraphStore.getState().addNodes([node('notes', 'pdf'), node('kick', 'audio'), node('snare', 'audio')]);
    useUiStore.setState({ selectedId: null, toasts: [] });
    resetPlayer();
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('plays a sample, not the selected document, from the footer button', () => {
    useUiStore.setState({ selectedId: 'notes' });
    togglePlayback();
    expect(usePlayerStore.getState().currentId).toBe('kick');
  });

  it('starts from the selected sample when one is selected', () => {
    useUiStore.setState({ selectedId: 'snare' });
    togglePlayback();
    expect(usePlayerStore.getState().currentId).toBe('snare');
  });

  it('keeps the waveform source through tag and cluster updates but reloads for another clip', async () => {
    const clip = node('kick', 'audio');
    const view = render(<Scrubber node={clip} color="#fff" />);
    await waitFor(() => expect(getOriginal).toHaveBeenCalledWith('kick'));
    view.rerender(<Scrubber node={{ ...clip, cluster: 4 }} color="#fff" />);
    view.rerender(<Scrubber node={{ ...clip, audio: {
      version: 2, durationSeconds: 1, analyzedSeconds: 1, instruments: [], notes: [],
    } }} color="#fff" />);
    expect(getOriginal).toHaveBeenCalledOnce();
    view.rerender(<Scrubber node={node('snare', 'audio')} color="#fff" />);
    await waitFor(() => expect(getOriginal).toHaveBeenCalledTimes(2));
    expect(getOriginal).toHaveBeenLastCalledWith('snare');
  });

  it('recovers a missing waveform when the original is re-added to the same mounted row', async () => {
    vi.mocked(getOriginal).mockResolvedValueOnce(undefined);
    const decode = vi.fn(async () => ({ getChannelData: () => new Float32Array(100).fill(0.5) }));
    vi.stubGlobal('AudioContext', class {
      decodeAudioData = decode;
      async close() {}
    });
    const clip = node('kick', 'audio');
    function supplyOriginal(id: string) {
      const release = holdOriginalForPlayback(id, { name: `${id}.wav`, blob: new Blob(['audio']) });
      release();
    }
    try {
      const { result, rerender } = renderHook((row: DocNode) => useClipPeaks(row), { initialProps: clip });
      await waitFor(() => expect(getOriginal).toHaveBeenCalledWith('kick'));
      expect(result.current.real).toBe(false);
      await act(async () => supplyOriginal('snare'));
      expect(result.current.real).toBe(false);
      await act(async () => supplyOriginal('kick'));
      await waitFor(() => expect(result.current.real).toBe(true));
      rerender({ ...clip, cluster: 2 });
      await act(async () => supplyOriginal('kick'));
      expect(getOriginal).toHaveBeenCalledOnce();
      expect(decode).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it('starts a new waveform at the clicked position and seeks a paused one without restarting it', async () => {
    const { container, getByRole } = render(<><NowPlayingAudio /><Scrubber node={node('kick', 'audio')} color="#fff" /></>);
    const scrub = getByRole('button', { name: 'Seek in kick' });
    vi.spyOn(scrub, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 200, 30));
    fireEvent.click(scrub, { clientX: 140 });
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull());
    const el = container.querySelector('audio')!;
    Object.defineProperty(el, 'duration', { value: 8 });
    fireEvent.loadedMetadata(el);
    expect(el.currentTime).toBeCloseTo(5.2);
    expect(el.play).toHaveBeenCalledOnce();
    fireEvent.play(el);
    act(() => playClip('kick'));
    fireEvent.pause(el);
    fireEvent.click(scrub, { clientX: 60 });
    expect(el.currentTime).toBe(2);
    expect(el.play).toHaveBeenCalledOnce();
    expect(usePlayerStore.getState().playing).toBe(false);
  });

  it('keeps a loaded clip and its seek point for a direct retry when the browser blocks playback', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('Gesture required', 'NotAllowedError'));
    const { container } = render(<NowPlayingAudio />);
    act(() => seekTo('snare', 0.65));
    await waitFor(() => expect(useUiStore.getState().toasts.at(-1)?.message).toMatch(/press play/i));
    const el = container.querySelector('audio')!;
    expect(usePlayerStore.getState()).toMatchObject({ currentId: 'snare', playing: false, progress: 0.65 });
    Object.defineProperty(el, 'duration', { value: 8 });
    fireEvent.loadedMetadata(el);
    fireEvent.canPlay(el);
    expect(el.play).toHaveBeenCalledOnce();
    act(() => togglePlayback());
    expect(container.querySelector('audio')).toBe(el);
    expect(el.currentTime).toBeCloseTo(5.2);
    expect(getOriginal).toHaveBeenCalledOnce();
    expect(el.play).toHaveBeenCalledTimes(2);
    fireEvent.play(el);
    expect(usePlayerStore.getState().playing).toBe(true);
  });

  it('stops the previous clip and explains when a graph has no original audio', async () => {
    const { container } = render(<NowPlayingAudio />);
    act(() => playClip('kick'));
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull());
    const first = container.querySelector('audio')!;
    fireEvent.play(first);
    vi.mocked(getOriginal).mockResolvedValueOnce(undefined);
    act(() => seekTo('snare', 0.3));
    await waitFor(() => expect(usePlayerStore.getState()).toMatchObject({ currentId: null, playing: false }));
    expect(first.play).toHaveBeenCalledOnce();
    expect(pause.mock.contexts).toContain(first);
    expect(useUiStore.getState().toasts.at(-1)?.message).toMatch(/Add the original file/);
    expect(container.querySelector('audio')).toBeNull();
    act(() => playClip('snare'));
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull());
    expect(usePlayerStore.getState().currentId).toBe('snare');
  });

  it('keeps the latest waveform position if Play is pressed before metadata arrives', async () => {
    const { container } = render(<NowPlayingAudio />);
    act(() => seekTo('snare', 0.4));
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull());
    const el = container.querySelector('audio')!;
    act(() => seekTo('snare', 0.65));
    act(() => togglePlayback());
    Object.defineProperty(el, 'duration', { value: 8 });
    fireEvent.loadedMetadata(el);
    expect(el.currentTime).toBeCloseTo(5.2);
  });

  it('steps from the first visible sample before playback has started', () => {
    skip(1);
    expect(usePlayerStore.getState().currentId).toBe('snare');
    expect(useUiStore.getState().selectedId).toBe('snare');
    resetPlayer();
    useUiStore.setState({ selectedId: 'notes' });
    skip(-1);
    expect(usePlayerStore.getState().currentId).toBe('snare');
  });

  it('can step through audio without moving the map or its camera', () => {
    useUiStore.setState({ selectedId: 'kick', cameraCommand: null });
    skip(1, { previewFrom: 'kick' });
    expect(usePlayerStore.getState().currentId).toBe('snare');
    expect(useUiStore.getState()).toMatchObject({ selectedId: 'kick', cameraCommand: null });
  });

  it('stops and forgets the clip when it leaves the workspace', async () => {
    const { container } = render(<NowPlayingAudio />);
    act(() => playClip('kick'));
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull());

    act(() => useGraphStore.getState().reset());

    await waitFor(() => expect(usePlayerStore.getState()).toMatchObject({ currentId: null, playing: false, command: null }), { timeout: CLIP_GONE_GRACE_MS + 2000 });
    await waitFor(() => expect(container.querySelector('audio')).toBeNull());
  });

  it('keeps the clip when a re-import brings it straight back', async () => {
    const { container } = render(<NowPlayingAudio />);
    act(() => playClip('kick'));
    await waitFor(() => expect(container.querySelector('audio')).not.toBeNull());

    act(() => useGraphStore.getState().reset());
    act(() => useGraphStore.getState().addNodes([node('kick', 'audio')]));
    await new Promise(resolve => setTimeout(resolve, CLIP_GONE_GRACE_MS + 300));

    expect(usePlayerStore.getState().currentId).toBe('kick');
  });

  it('pauses when another player on the page starts', async () => {
    const { container } = render(<><NowPlayingAudio /><audio data-testid="inspector" /></>);
    act(() => playClip('kick'));
    await waitFor(() => expect(container.querySelector('audio[src]')).not.toBeNull());
    pause.mockClear();

    fireEvent.play(container.querySelector('[data-testid="inspector"]')!);

    expect(pause.mock.contexts).toEqual([container.querySelector('audio[src]')]);
  });
});
