import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_CANDIDATES, localShownTags, runAstraForNode } from './astraTagRun';
import { ASTRA_MODEL } from './astraTagCheck';
import { astraPrimaryRequestBody } from './astraPrimaryRequest';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { loadAstraState, refreshAstraStorage, useAstraTags } from '../store/astraTags';
import { createRecognition } from '../audio/recognition';
import type { MusicAnalysis } from '../audio/musicTypes';
import { sha256Hex } from '../pipeline/hash';
import type { DocNode } from '../model/types';

const mocks = vi.hoisted(() => ({
  original: vi.fn(), read: vi.fn(), close: vi.fn(), airgap: { AIRGAP: false }, duration: 8,
}));
vi.mock('../airgap', () => mocks.airgap);
vi.mock('../persistence/originals', () => ({ getOriginal: mocks.original }));
vi.mock('../audio/decodeMusic', () => ({
  openMusicDecoder: async () => ({ read: mocks.read, close: mocks.close, durationSeconds: mocks.duration }),
}));

function recording(fingerprint: string): DocNode {
  return {
    id: 'track', title: 'private_piano.wav', kind: 'document', fileType: 'audio', status: 'ok',
    topics: [], entities: [], keywords: [], wordCount: 0, cluster: 0, degree: 0,
    audio: { version: 2, durationSeconds: 8, analyzedSeconds: 8, instruments: [], notes: [],
      recognition: createRecognition(8, 'full', fingerprint) },
  };
}

describe('ASTRA_CANDIDATES', () => {
  it('leaves out hidden tags (group-qualified keys)', () => {
    expect(ASTRA_CANDIDATES).not.toContain('cowbell');
    expect(ASTRA_CANDIDATES).not.toContain('oboe');
    expect(ASTRA_CANDIDATES).not.toContain('wobbling');
    expect(ASTRA_CANDIDATES).not.toContain('warm');
    expect(ASTRA_CANDIDATES).not.toContain('reverse effect');
    expect(ASTRA_CANDIDATES.length).toBeGreaterThan(50);
    expect(new Set(ASTRA_CANDIDATES).size).toBe(ASTRA_CANDIDATES.length);
  });
});

describe('Astra request safeguards', () => {
  const key = 'test-only';
  const send = vi.fn();
  const review = (output_text: string) => ({ ok: true, json: async () => ({ status: 'completed', model: ASTRA_MODEL, output_text }) });
  let node: DocNode;
  beforeEach(async () => {
    vi.stubGlobal('fetch', send);
    send.mockResolvedValue(review('{"checked":{},"extras":{}}'));
    const blob = new Blob(['example']);
    node = recording(await sha256Hex(await blob.arrayBuffer()));
    mocks.original.mockResolvedValue({ hash: node.id, blob, name: node.title });
    mocks.read.mockResolvedValue(new Float32Array(80));
    useGraphStore.getState().addNodes([node]);
    useGraphStore.getState().setPhase('ready');
    useSettingsStore.setState({ openRouterKey: key, offlineMode: false });
    let disk: string | null = null;
    vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => { disk = value; } });
    refreshAstraStorage();
    useAstraTags.setState({ consent: 'on', mode: 'review', localShort: false, storageIssue: false });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    mocks.airgap.AIRGAP = false;
    mocks.duration = 8;
    useGraphStore.getState().reset();
    useSettingsStore.setState({ openRouterKey: '', offlineMode: true });
    useAstraTags.setState({ consent: 'unset', mode: 'primary', localShort: false, results: {} });
  });

  it.each([{ primary: [] }, { primary: ['piano', 'voice'] }])('uses the anonymous direct prompt and returns unscored labels $primary', async ({ primary }) => {
    useAstraTags.setState({ mode: 'primary' });
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, confirmedInstruments: ['flute'] } }]]));
    send.mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'completed', model: ASTRA_MODEL,
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ A0001: primary }) }] }] }) });
    const result = await runAstraForNode(node, key);
    expect(result).toEqual({ checked: {}, extras: {}, primary, model: ASTRA_MODEL, at: expect.any(Number),
      audioFingerprint: node.audio!.recognition!.audioFingerprint });
    expect(mocks.read).toHaveBeenCalledWith(0, 30 + 1 / 44100, 44100);
    const body = JSON.parse(send.mock.calls[0][1].body);
    const wav = body.input[0].content[2].input_audio.data;
    expect(Buffer.from(wav, 'base64').readUInt32LE(24)).toEqual(44100);
    expect(body).toEqual(astraPrimaryRequestBody(wav));
    expect(JSON.stringify(body)).not.toContain('private_piano');
    expect(JSON.stringify(body)).not.toContain('flute');
  });

  it('labels the full catalog answer with its own prompt and sends only anonymous audio', async () => {
    useAstraTags.setState({ mode: 'catalog' });
    const catalog = ['supersaw', 'woody', 'typing'];
    send.mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'completed', model: ASTRA_MODEL,
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ A0001: catalog }) }] }] }) });
    const result = await runAstraForNode(node, key);
    expect(result.catalog).toEqual(catalog);
    expect(result.primary).toBeUndefined();
    expect(mocks.read).toHaveBeenCalledWith(0, 30 + 1 / 44100, 44100);
    const body = JSON.parse(send.mock.calls[0][1].body);
    expect(body).toEqual(astraPrimaryRequestBody(body.input[0].content[2].input_audio.data, true));
    expect(JSON.stringify(body)).not.toContain('private_piano');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid direct answer without sending a review request', async () => {
    useAstraTags.setState({ mode: 'primary' });
    send.mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'completed', model: ASTRA_MODEL,
      output_text: '{"A0001":["unknown"]}' }) });
    await expect(runAstraForNode(node, key)).rejects.toThrow('Keeping local tags');
    expect(send).toHaveBeenCalledOnce();
  });

  it('reserves the file before posting and requires an explicit recheck after an interrupted answer', async () => {
    let disk: string | null = null;
    vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => { disk = value; } });
    useAstraTags.getState().setConsent('on');
    send.mockImplementationOnce(() => {
      expect(loadAstraState(disk).results.track).toMatchObject({ invalid: true, attempted: true });
      throw new Error('Connection lost after dispatch');
    });
    await expect(runAstraForNode(node, key, undefined, 'automatic')).rejects.toThrow('Connection lost');
    useAstraTags.setState(loadAstraState(disk));
    await expect(runAstraForNode(node, key, undefined, 'automatic')).rejects.toThrow('already checked');
    expect(send).toHaveBeenCalledOnce();
    await expect(runAstraForNode(node, key)).resolves.toMatchObject({ model: ASTRA_MODEL });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(['manual', 'automatic'] as const)('stops %s uploads before POST when a reservation exceeds quota', async intent => {
    let disk = JSON.stringify({ consent: 'on', mode: 'review', localShort: false, results: {} });
    const capacity = disk.length;
    vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => {
      if (value.length > capacity) throw new Error('QuotaExceededError');
      disk = value;
    } });
    await expect(runAstraForNode(node, key, undefined, intent)).rejects.toThrow('browser could not save');
    expect(useAstraTags.getState()).toMatchObject({ consent: 'off', storageIssue: true });
    expect(useAstraTags.getState().results.track).toBeUndefined();
    expect(loadAstraState(disk)).toMatchObject({ consent: 'off', results: {} });
    await expect(runAstraForNode(node, key)).rejects.toThrow('disabled');
    expect(send).not.toHaveBeenCalled();
  });

  it('checks disk for an opt-out during decoding before its storage event is delivered', async () => {
    let disk: string | null = null;
    vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => { disk = value; } });
    useAstraTags.getState().setConsent('on');
    mocks.read.mockImplementationOnce(() => {
      disk = JSON.stringify({ consent: 'off', mode: 'review' });
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow('disabled');
    expect(send).not.toHaveBeenCalled();
  });

  it('honors a different tab going offline while decoding, before the storage event', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, value: string) => storage.set(k, value) });
    useAstraTags.getState().setConsent('on');
    const otherSettings = JSON.stringify({ offlineMode: true, openRouterKey: 'from-another-tab' });
    mocks.read.mockImplementationOnce(() => {
      storage.set('knowledge-nebula-settings', otherSettings);
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow('disabled');
    expect(useSettingsStore.getState()).toMatchObject({ offlineMode: true, openRouterKey: key });
    expect(storage.get('knowledge-nebula-settings')).toBe(otherSettings);
    expect(useAstraTags.getState().results[node.id]).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses a duplicate upload while another tab owns the file lock', async () => {
    const request = vi.fn((_key, _options, callback) => callback(null));
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(runAstraForNode(node, key)).rejects.toThrow('another tab');
    expect(request).toHaveBeenCalledWith('dge:astra:track', { ifAvailable: true }, expect.any(Function));
    expect(send).not.toHaveBeenCalled();
  });

  it('locks identical primary audio across paths and rechecks its slot before dispatch', async () => {
    const fingerprint = node.audio!.recognition!.audioFingerprint;
    useAstraTags.setState({ mode: 'primary' });
    const request = vi.fn((_key, _options, callback) => {
      useAstraTags.getState().saveResult('other-path', {
        audioFingerprint: fingerprint, primary: [], model: ASTRA_MODEL, at: 1, checked: {}, extras: {},
      });
      return callback({});
    });
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(runAstraForNode(node, key, undefined, 'automatic')).rejects.toThrow('already checked');
    expect(request).toHaveBeenCalledWith('dge:astra:' + fingerprint, { ifAvailable: true }, expect.any(Function));
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts an unchanged answer if an unrelated import starts while the provider is listening', async () => {
    send.mockImplementationOnce(() => {
      useGraphStore.getState().setPhase('parsing');
      return review('{"checked":{},"extras":{"voice":0.9}}');
    });
    await expect(runAstraForNode(node, key, undefined, 'automatic')).resolves.toMatchObject({ extras: { voice: 0.9 } });
    expect(send).toHaveBeenCalledOnce();
  });

  it('drops a late direct answer if the user switched to review while it was in flight', async () => {
    useAstraTags.setState({ mode: 'primary' });
    send.mockImplementationOnce(() => {
      useAstraTags.setState({ mode: 'review' });
      return { ok: true, json: async () => ({ status: 'completed', model: ASTRA_MODEL, output_text: '{"A0001":[]}' }) };
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow('disabled');
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps selected short sounds and full songs local, and allows a separate excerpt review', async () => {
    useAstraTags.setState({ mode: 'primary', localShort: true });
    await expect(runAstraForNode(node, key)).rejects.toThrow('not ready');
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: 45 } }]]));
    await expect(runAstraForNode(node, key)).rejects.toThrow('not ready');
    expect(mocks.original).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    useAstraTags.setState({ mode: 'review' });
    const verdict = await runAstraForNode(node, key);
    expect(verdict.primary).toBeUndefined();
    expect(mocks.read).toHaveBeenCalledWith(0, 30, 16000);
  });

  it.each([0, 31])('checks original duration (%s) when a stored analysis claims the song is a sample', async duration => {
    useAstraTags.setState({ mode: 'primary' });
    mocks.duration = duration;
    await expect(runAstraForNode(node, key)).rejects.toThrow('duration');
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['primary', 'catalog'] as const)('rejects truncated %s recordings before charging, accepting exactly 30 seconds', async mode => {
    useAstraTags.setState({ mode });
    mocks.duration = 30;
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: mocks.duration } }]]));
    let frames = 30 * 44100 + 1;
    mocks.read.mockImplementation((_start: number, seconds: number, rate: number) =>
      new Float32Array(Math.min(frames, Math.round(seconds * rate))));
    await expect(runAstraForNode(node, key)).rejects.toThrow('decoded audio');
    expect(send).not.toHaveBeenCalled();
    expect(useAstraTags.getState().results[node.id]).toBeUndefined();

    frames--;
    send.mockResolvedValueOnce(review('{"A0001":[]}'));
    expect((await runAstraForNode(node, key))[mode]).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(2);
  });

  it('keeps a short decode local even when the container duration crosses the threshold', async () => {
    useAstraTags.setState({ mode: 'primary', localShort: true });
    mocks.duration = 10.01;
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: mocks.duration } }]]));
    mocks.read.mockResolvedValueOnce(new Float32Array(441000 - 1));
    await expect(runAstraForNode(node, key)).rejects.toThrow('decoded audio');
    expect(send).not.toHaveBeenCalled();
    expect(useAstraTags.getState().results.track).toBeUndefined();
  });

  it.each(['mode', 'localShort'])('rechecks %s after decoding with no automatic route change', async change => {
    useAstraTags.setState({ mode: 'primary' });
    mocks.read.mockImplementationOnce(() => {
      useAstraTags.setState(change === 'mode' ? { mode: 'review' } : { localShort: true });
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow(/disabled|not ready/);
    expect(send).not.toHaveBeenCalled();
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
      return review('{"checked":{},"extras":{}}');
    });
    await expect(runAstraForNode(node, key)).rejects.toThrow('changed');
  });

  it('honors removed filename hints, reviews and new edits in both lists without sending the filename', async () => {
    expect(localShownTags(node.audio!, node)).toContain('piano');
    const at = '2026-12-13T00:00:00Z';
    const audio: MusicAnalysis = { ...node.audio!, soundTagFixes: [
      { dimension: 'source', label: 'piano', action: 'remove', at },
      { dimension: 'source', label: 'voice', action: 'keep', at },
    ], soundReviews: [
      { labelId: 'guitar', dimension: 'source', scope: 'track', decision: 'rejected', evidenceRunId: 'r', at },
      { labelId: 'hi-hat', dimension: 'source', scope: 'track', decision: 'rejected', evidenceRunId: 'r', at },
    ] };
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio }]]));
    expect(localShownTags(audio, node)).toEqual(['voice']);
    await runAstraForNode(node, key);
    const prompt = JSON.parse(send.mock.calls[0][1].body).input[0].content[0].text;
    expect(prompt).toContain('["voice"]');
    for (const word of ['"piano"', '"guitar"', '"hi-hat"', 'private']) expect(prompt).not.toContain(word);
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...audio, confirmedDjTags: { source: [], production: [], character: [] } } }]]));
    expect(localShownTags(useGraphStore.getState().nodes[0].audio!, node)).toEqual([]);
  });
});
