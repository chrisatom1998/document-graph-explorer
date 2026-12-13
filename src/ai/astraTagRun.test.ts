import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_CANDIDATES, localShownTags, runAstraForNode } from './astraTagRun';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { useAstraTags } from '../store/astraTags';
import { createRecognition } from '../audio/recognition';
import type { MusicAnalysis } from '../audio/musicTypes';
import { sha256Hex } from '../pipeline/hash';
import type { DocNode } from '../model/types';

const mocks = vi.hoisted(() => ({
  original: vi.fn(), read: vi.fn(), close: vi.fn(), airgap: { AIRGAP: false },
}));
vi.mock('../airgap', () => mocks.airgap);
vi.mock('../persistence/originals', () => ({ getOriginal: mocks.original }));
vi.mock('../audio/decodeMusic', () => ({
  openMusicDecoder: async () => ({ read: mocks.read, close: mocks.close }),
}));

describe('ASTRA_CANDIDATES', () => {
  it('leaves out hidden tags (group-qualified keys)', () => {
    expect(ASTRA_CANDIDATES).not.toContain('cowbell');
    expect(ASTRA_CANDIDATES).not.toContain('oboe');
    expect(ASTRA_CANDIDATES).not.toContain('wobbling');
    expect(ASTRA_CANDIDATES.length).toBeGreaterThan(50);
    expect(new Set(ASTRA_CANDIDATES).size).toBe(ASTRA_CANDIDATES.length);
  });
});

describe('Astra request safeguards', () => {
  const key = 'test-only';
  const send = vi.fn();
  let node: DocNode;
  beforeEach(async () => {
    vi.stubGlobal('fetch', send);
    send.mockResolvedValue({ ok: true, json: async () => ({ output_text: '{"checked":{},"extras":{}}' }) });
    const blob = new Blob(['example']);
    node = { id: 'track', title: 'private_piano.wav', fileType: 'audio',
      audio: { version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [],
        recognition: createRecognition(8, 'full', await sha256Hex(await blob.arrayBuffer())) } } as DocNode;
    mocks.original.mockResolvedValue({ hash: node.id, blob, name: node.title });
    mocks.read.mockResolvedValue(new Float32Array(80));
    useGraphStore.getState().addNodes([node]);
    useGraphStore.getState().setPhase('ready');
    useSettingsStore.setState({ openRouterKey: key, offlineMode: false });
    useAstraTags.setState({ consent: 'on' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    mocks.airgap.AIRGAP = false;
    useGraphStore.getState().reset();
    useSettingsStore.setState({ openRouterKey: '', offlineMode: true });
    useAstraTags.setState({ consent: 'unset', results: {} });
  });

  it('shares one request across the queue and inspector even when one caller leaves', async () => {
    const panel = new AbortController();
    const manual = runAstraForNode(node, key, panel.signal);
    const automatic = runAstraForNode(node, key);
    panel.abort();
    await expect(manual).rejects.toMatchObject({ name: 'AbortError' });
    await expect(automatic).resolves.toMatchObject({ audioFingerprint: node.audio!.recognition!.audioFingerprint });
    expect(mocks.original).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    await runAstraForNode(node, key);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('cancels the shared upload before sending when all callers leave', async () => {
    const a = new AbortController(), b = new AbortController();
    const promises = [a, b].map(c => runAstraForNode(node, key, c.signal));
    a.abort(); b.abort();
    const results = await Promise.allSettled(promises);
    expect(results.every(r => r.status === 'rejected')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses air-gapped builds and missing consent before reading any bytes', async () => {
    mocks.airgap.AIRGAP = true;
    await expect(runAstraForNode(node, key)).rejects.toThrow('disabled');
    mocks.airgap.AIRGAP = false;
    useAstraTags.setState({ consent: 'unset' });
    await expect(runAstraForNode(node, key)).rejects.toThrow('disabled');
    expect(mocks.original).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['consent', 'offline', 'key', 'removed', 'changed'])('rechecks %s after decoding and before uploading', async change => {
    mocks.read.mockImplementationOnce(() => {
      if (change === 'consent') useAstraTags.setState({ consent: 'off' });
      if (change === 'offline') useSettingsStore.setState({ offlineMode: true });
      if (change === 'key') useSettingsStore.setState({ openRouterKey: 'new' });
      if (change === 'removed') useGraphStore.getState().removeNodes([node.id]);
      if (change === 'changed') useGraphStore.getState().patchNodes(new Map([[node.id,
        { audio: { ...node.audio!, recognition: createRecognition(8, 'full', 'new') } }]]));
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow(/disabled|changed/);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it('never sends mismatched audio bytes or returns a late answer for a removed file', async () => {
    mocks.original.mockResolvedValueOnce({ hash: node.id, blob: new Blob(['other']), name: node.title });
    await expect(runAstraForNode(node, key)).rejects.toThrow('does not match');
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(() => {
      useGraphStore.getState().removeNodes([node.id]);
      return { ok: true, json: async () => ({ output_text: '{"checked":{}}' }) };
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow('changed');
  });

  it('honors removed filename hints, reviews and new edits in both lists without sending the filename', async () => {
    expect(localShownTags(node.audio!, node)).toContain('piano');
    const at = '2026-12-13T00:00:00Z';
    const audio: MusicAnalysis = { ...node.audio!, soundTagFixes: [
      { dimension: 'source', label: 'piano', action: 'remove', at },
      { dimension: 'source', label: 'voice', action: 'keep', at },
    ], soundReviews: [{ labelId: 'guitar', dimension: 'source', scope: 'track', decision: 'rejected', evidenceRunId: 'r', at }] };
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio }]]));
    expect(localShownTags(audio, node)).toEqual(['voice']);
    await runAstraForNode(node, key);
    const prompt = JSON.parse(send.mock.calls[0][1].body).input[0].content[0].text;
    expect(prompt).toContain('["voice"]');
    for (const word of ['"piano"', '"guitar"', 'private']) expect(prompt).not.toContain(word);
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...audio, confirmedDjTags: { source: [], production: [], character: [] } } }]]));
    expect(localShownTags(useGraphStore.getState().nodes[0].audio!, node)).toEqual([]);
  });
});
