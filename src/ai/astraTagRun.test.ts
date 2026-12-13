import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASTRA_CANDIDATES, localShownTags, runAstraForNode } from './astraTagRun';
import { ASTRA_MODEL, AstraDailyLimitError, AstraSignedOutError } from './astraTagCheck';
import { astraPrimaryRequestBody } from './astraPrimaryRequest';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import { loadAstraState, refreshAstraStorage, useAstraTags, type AstraMode } from '../store/astraTags';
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
  const session = { available: true, signedIn: true, limit: 200, remaining: 5 };
  const savedKey = 'dge:astra-tags:v1';
  const storage = new Map<string, string>();
  const stored = () => loadAstraState(storage.get(savedKey) ?? null);
  const enable = (mode: AstraMode, localShort = false) => {
    const state = useAstraTags.getState();
    state.setMode(mode);
    state.setLocalShort(localShort);
    state.setConsent('on');
  };
  const send = vi.fn();
  const json = (body: object, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  const direct = (labels: string[], remaining = 4) => json({ labels, model: ASTRA_MODEL, remaining });
  const review = (extras: Record<string, number> = {}) => json({ checked: {}, extras, model: ASTRA_MODEL, remaining: 4 });
  let node: DocNode;
  const posted = () => {
    expect(send).toHaveBeenCalledWith('/api/astra', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    }));
    const { body, headers } = send.mock.calls[0][1];
    expect(new Headers(headers).has('Authorization')).toBe(false);
    expect(body).not.toContain(node.title);
    expect(body).not.toContain(node.audio!.recognition!.audioFingerprint);
    return JSON.parse(body);
  };
  beforeEach(async () => {
    vi.stubGlobal('fetch', send);
    send.mockImplementation(() => review());
    const blob = new Blob(['example']);
    node = recording(await sha256Hex(await blob.arrayBuffer()));
    mocks.original.mockResolvedValue({ hash: node.id, blob, name: node.title });
    mocks.read.mockResolvedValue(new Float32Array(80));
    useGraphStore.getState().addNodes([node]);
    useGraphStore.getState().setPhase('ready');
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    useSettingsStore.setState({ offlineMode: false, musicAnalysisMode: 'full' });
    refreshAstraStorage();
    useAstraTags.setState({ ...loadAstraState(null), session, storageIssue: false });
    enable('review');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    mocks.airgap.AIRGAP = false;
    mocks.duration = 8;
    useGraphStore.getState().reset();
    useSettingsStore.setState({ offlineMode: true });
    useAstraTags.setState({ ...loadAstraState(null), session: null, storageIssue: false });
  });

  it.each([{ primary: [] }, { primary: ['piano', 'voice'] }])('uses the anonymous direct prompt and returns unscored labels $primary', async ({ primary }) => {
    enable('primary');
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, confirmedInstruments: ['flute'] } }]]));
    send.mockResolvedValueOnce(direct(primary));
    const result = await runAstraForNode(node);
    expect(result).toEqual({ checked: {}, extras: {}, primary, model: ASTRA_MODEL, at: expect.any(Number),
      audioFingerprint: node.audio!.recognition!.audioFingerprint });
    expect(mocks.read).toHaveBeenCalledWith(0, 30 + 1 / 44100, 44100);
    const body = posted();
    const wav = body.audio;
    expect(Buffer.from(wav, 'base64').readUInt32LE(24)).toEqual(44100);
    expect(body).toEqual(astraPrimaryRequestBody(wav));
    expect(Object.keys(body).sort()).toEqual(['action', 'audio', 'mode', 'prompt', 'vocabulary']);
    expect(JSON.stringify(body)).not.toContain('private_piano');
    expect(JSON.stringify(body)).not.toContain('flute');
  });

  it('labels the full catalog answer with its own prompt and sends only anonymous audio', async () => {
    enable('catalog');
    const catalog = ['supersaw', 'woody', 'typing'];
    send.mockResolvedValueOnce(direct(catalog));
    const result = await runAstraForNode(node);
    expect(result.catalog).toEqual(catalog);
    expect(result.primary).toBeUndefined();
    expect(mocks.read).toHaveBeenCalledWith(0, 30 + 1 / 44100, 44100);
    const body = posted();
    expect(body).toEqual(astraPrimaryRequestBody(body.audio, true));
    expect(Object.keys(body).sort()).toEqual(['action', 'audio', 'mode', 'prompt', 'vocabulary']);
    expect(JSON.stringify(body)).not.toContain('private_piano');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid direct answer without sending a review request', async () => {
    enable('primary');
    send.mockResolvedValueOnce(direct(['unknown']));
    await expect(runAstraForNode(node)).rejects.toThrow('Keeping local tags');
    expect(stored().results[node.id]?.attempted).toBe(true);
    await expect(runAstraForNode(node, undefined, 'automatic')).rejects.toThrow('already checked');
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([null, { available: false, signedIn: false }, { available: true, signedIn: false }])(
    'requires an available signed-in session before reading a file (%j)', async current => {
      useAstraTags.setState({ session: current });
      await expect(runAstraForNode(node)).rejects.toThrow('disabled');
      expect(mocks.original).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(['primary', 'catalog', 'review'] as const)('saves the last allowed %s answer without persisting quota', async mode => {
    enable(mode);
    useAstraTags.getState().setSession({ ...session, remaining: 1 });
    send.mockResolvedValueOnce(mode === 'review'
      ? json({ model: ASTRA_MODEL, checked: { piano: .8 }, extras: {}, limit: 100, remaining: 0 })
      : direct(['piano'], 0));
    const result = await runAstraForNode(node, undefined, 'automatic');
    useAstraTags.getState().saveResult(node.id, result);
    expect(useAstraTags.getState().session).toEqual({ ...session, limit: mode === 'review' ? 100 : 200, remaining: 0 });
    expect(stored().results[node.id]).toMatchObject(mode === 'review' ? { checked: { piano: .8 } } : { [mode]: ['piano'] });
    expect(storage.get(savedKey)).not.toMatch(/"(?:session|remaining|signedIn|limit)"/);
    await expect(runAstraForNode(node)).rejects.toBeInstanceOf(AstraDailyLimitError);
    expect(mocks.original).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([[400, 'Unknown action.'], [400, 'The tag list or prompt is not valid.'], [413, 'That clip is too large.']] as const)(
    'releases a fresh reservation for a known pre-dispatch refusal %i %s', async (status, error) => {
      enable('primary');
      send.mockResolvedValueOnce(json({ error }, status));
      await expect(runAstraForNode(node)).rejects.toThrow(/server rejected the upload format/);
      expect(stored().results[node.id]).toBeUndefined();
      expect(send).toHaveBeenCalledOnce();
    },
  );

  const refusals = [
    { status: 401, error: 'Sign in to use Astra.', type: AstraSignedOutError },
    { status: 429, error: "Astra's daily limit of 200 files is used up. It resets at midnight UTC.", type: AstraDailyLimitError },
  ];
  it.each(refusals)('releases an unbilled reservation on HTTP $status and allows a later eligible run', async ({ status, error, type }) => {
    enable('primary');
    send.mockImplementationOnce(() => {
      expect(stored().results[node.id]?.attempted).toBe(true);
      return json({ error }, status);
    });
    await expect(runAstraForNode(node, undefined, 'automatic')).rejects.toBeInstanceOf(type);
    expect(useAstraTags.getState().session).toMatchObject(status === 401
      ? { available: true, signedIn: false } : { signedIn: true, remaining: 0 });
    expect(stored().results[node.id]).toBeUndefined();
    expect(useAstraTags.getState().results[node.id]).toBeUndefined();
    await expect(runAstraForNode(node)).rejects.toThrow(/disabled|daily limit/);
    expect(send).toHaveBeenCalledOnce();
    useAstraTags.getState().setSession(session);
    useAstraTags.getState().setConsent('on');
    send.mockResolvedValueOnce(direct([]));
    await expect(runAstraForNode(node, undefined, 'automatic')).resolves.toMatchObject({ primary: [] });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(refusals)('keeps a previous paid answer on a refused manual retry (HTTP $status)', async ({ status, error, type }) => {
    const old = { at: 1, checked: { piano: .9 }, extras: {}, model: ASTRA_MODEL };
    useAstraTags.getState().saveResult(node.id, old);
    send.mockResolvedValueOnce(json({ error }, status));
    await expect(runAstraForNode(node)).rejects.toBeInstanceOf(type);
    expect(useAstraTags.getState().results[node.id]).toEqual(old);
    expect(stored().results[node.id]).toEqual(old);
  });

  it('never erases a different tab’s completed answer when releasing an unbilled slot', async () => {
    const answer = { at: 1, model: ASTRA_MODEL, checked: { piano: .75 }, extras: {} };
    send.mockImplementationOnce(() => {
      storage.set(savedKey, JSON.stringify({ ...stored(), results: { [node.id]: answer } }));
      return json({ error: "Astra's daily limit is used up." }, 429);
    });
    await expect(runAstraForNode(node)).rejects.toBeInstanceOf(AstraDailyLimitError);
    expect(useAstraTags.getState().results[node.id]).toEqual(answer);
    expect(stored().results[node.id]).toEqual(answer);
  });

  it('leaves the reservation intact on an ambiguous server rate limit', async () => {
    send.mockResolvedValueOnce(json({ error: 'Astra is busy. Try again in a minute.' }, 429));
    await expect(runAstraForNode(node)).rejects.toThrow('busy');
    expect(useAstraTags.getState().session).toEqual(session);
    expect(stored().results[node.id]?.attempted).toBe(true);
    await expect(runAstraForNode(node, undefined, 'automatic')).rejects.toThrow('already checked');
    expect(send).toHaveBeenCalledOnce();
  });

  it('reserves the file before posting and requires an explicit recheck after an interrupted answer', async () => {
    send.mockImplementationOnce(() => {
      expect(stored().results.track).toMatchObject({ invalid: true, attempted: true });
      throw new Error('Connection lost after dispatch');
    });
    await expect(runAstraForNode(node, undefined, 'automatic')).rejects.toThrow('Connection lost');
    useAstraTags.setState(stored());
    await expect(runAstraForNode(node, undefined, 'automatic')).rejects.toThrow('already checked');
    expect(send).toHaveBeenCalledOnce();
    await expect(runAstraForNode(node)).resolves.toMatchObject({ model: ASTRA_MODEL });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(['manual', 'automatic'] as const)('stops %s uploads before POST when a reservation exceeds browser storage', async intent => {
    let disk = JSON.stringify({ consent: 'on', mode: 'review', localShort: false, results: {} });
    const capacity = disk.length;
    vi.stubGlobal('localStorage', { getItem: () => disk, setItem: (_: string, value: string) => {
      if (value.length > capacity) throw new Error('QuotaExceededError');
      disk = value;
    } });
    await expect(runAstraForNode(node, undefined, intent)).rejects.toThrow('browser could not save');
    expect(useAstraTags.getState()).toMatchObject({ consent: 'off', storageIssue: true });
    expect(useAstraTags.getState().results.track).toBeUndefined();
    expect(loadAstraState(disk)).toMatchObject({ consent: 'off', results: {} });
    await expect(runAstraForNode(node)).rejects.toThrow('disabled');
    expect(send).not.toHaveBeenCalled();
  });

  it('checks disk for an opt-out during decoding before its storage event is delivered', async () => {
    mocks.read.mockImplementationOnce(() => {
      storage.set(savedKey, JSON.stringify({ consent: 'off', mode: 'review' }));
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node)).rejects.toThrow('disabled');
    expect(send).not.toHaveBeenCalled();
  });

  it('adopts only the offline restriction from another tab before its storage event', async () => {
    const otherSettings = JSON.stringify({ offlineMode: true, musicAnalysisMode: 'fast' });
    mocks.read.mockImplementationOnce(() => {
      storage.set('knowledge-nebula-settings', otherSettings);
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node)).rejects.toThrow('disabled');
    expect(useSettingsStore.getState()).toMatchObject({ offlineMode: true, musicAnalysisMode: 'full' });
    expect(storage.get('knowledge-nebula-settings')).toBe(otherSettings);
    expect(useAstraTags.getState().results[node.id]).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses a duplicate upload while another tab owns the file lock', async () => {
    const request = vi.fn((_key, _options, callback) => callback(null));
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(runAstraForNode(node)).rejects.toThrow('another tab');
    expect(request).toHaveBeenCalledWith('dge:astra:track', { ifAvailable: true }, expect.any(Function));
    expect(send).not.toHaveBeenCalled();
  });

  it('locks identical primary audio across paths and rechecks its slot before dispatch', async () => {
    const fingerprint = node.audio!.recognition!.audioFingerprint;
    enable('primary');
    const request = vi.fn((name, _options, callback) => {
      if (name === 'dge-astra-tag') useAstraTags.getState().saveResult('other-path', {
        audioFingerprint: fingerprint, primary: [], model: ASTRA_MODEL, at: 1, checked: {}, extras: {},
      });
      return callback({});
    });
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(runAstraForNode(node, undefined, 'automatic')).rejects.toThrow('already checked');
    expect(request).toHaveBeenCalledWith('dge:astra:' + fingerprint, { ifAvailable: true }, expect.any(Function));
    expect(request).toHaveBeenCalledWith('dge-astra-tag', { signal: expect.any(AbortSignal) }, expect.any(Function));
    expect(send).not.toHaveBeenCalled();
  });

  it('cancels a pending session lock without reserving or posting audio', async () => {
    enable('catalog');
    let queued!: (signal: AbortSignal) => void;
    const waiting = new Promise<AbortSignal>(resolve => { queued = resolve; });
    const request = vi.fn((name, options, acquire) => {
      if (name !== 'dge-astra-tag') return acquire({});
      const signal: AbortSignal = options.signal;
      queued(signal);
      return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    vi.stubGlobal('navigator', { locks: { request } });
    const controller = new AbortController();
    const result = runAstraForNode(node, controller.signal, 'automatic');
    const signal = await waiting;
    expect(signal.aborted).toBe(false);
    expect(stored().results[node.id]).toBeUndefined();
    controller.abort();
    await expect(result).rejects.toThrow(/cancelled|aborted/i);
    expect(signal.aborted).toBe(true);
    expect(stored().results[node.id]).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['consent', 'offline', 'session', 'quota', 'file', 'reviews'])('rechecks %s after acquiring the shared session lock', async change => {
    const request = vi.fn((name, _options, acquire) => {
      if (name === 'dge-astra-tag') {
        if (change === 'consent') storage.set(savedKey, JSON.stringify({ mode: 'review', consent: 'off' }));
        if (change === 'offline') storage.set('knowledge-nebula-settings', JSON.stringify({ offlineMode: true }));
        if (change === 'session') useAstraTags.getState().setSession({ available: true, signedIn: false });
        if (change === 'quota') useAstraTags.getState().setSession({ ...session, remaining: 0 });
        if (change === 'file') useGraphStore.getState().removeNodes([node.id]);
        if (change === 'reviews') {
          const audio = { ...node.audio!, confirmedDjTags: { source: [], production: [], character: [] } };
          useGraphStore.getState().patchNodes(new Map([[node.id, { audio }]]));
        }
      }
      return acquire({});
    });
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(runAstraForNode(node)).rejects.toThrow(/disabled|changed|daily limit/);
    expect(request.mock.calls.map(call => call[0])).toEqual(['dge:astra:track', 'dge-astra-tag']);
    expect(send).not.toHaveBeenCalled();
    expect(stored().results[node.id]).toBeUndefined();
  });

  it.each(['duration', 'samples'])('rechecks decoded %s when short clips become local while queued', async bound => {
    enable('primary');
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: 10 } }]]));
    mocks.duration = bound === 'duration' ? 9.999 : 10;
    mocks.read.mockResolvedValueOnce(new Float32Array(bound === 'samples' ? 440999 : 441000));
    const request = vi.fn((name, _options, acquire) => {
      if (name === 'dge-astra-tag') useAstraTags.getState().setLocalShort(true);
      return acquire({});
    });
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(runAstraForNode(node)).rejects.toThrow(/outside the selected/);
    expect(send).not.toHaveBeenCalled();
    expect(stored().results[node.id]).toBeUndefined();
  });

  it('accepts an unchanged answer if an unrelated import starts while the provider is listening', async () => {
    send.mockImplementationOnce(() => {
      useGraphStore.getState().setPhase('parsing');
      return review({ voice: .9 });
    });
    await expect(runAstraForNode(node, undefined, 'automatic')).resolves.toMatchObject({ extras: { voice: 0.9 } });
    expect(send).toHaveBeenCalledOnce();
  });

  it('drops a late direct answer if the user switched to review while it was in flight', async () => {
    enable('primary');
    send.mockImplementationOnce(() => {
      useAstraTags.setState({ mode: 'review' });
      return direct([]);
    });
    await expect(runAstraForNode(node)).rejects.toThrow('disabled');
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps selected short sounds and full songs local, and allows a separate excerpt review', async () => {
    enable('primary', true);
    await expect(runAstraForNode(node)).rejects.toThrow('not ready');
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: 45 } }]]));
    await expect(runAstraForNode(node)).rejects.toThrow('not ready');
    expect(mocks.original).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    enable('review');
    const verdict = await runAstraForNode(node);
    expect(verdict.primary).toBeUndefined();
    expect(mocks.read).toHaveBeenCalledWith(0, 30, 16000);
  });

  it.each([0, 31])('checks original duration (%s) when a stored analysis claims the song is a sample', async duration => {
    enable('primary');
    mocks.duration = duration;
    await expect(runAstraForNode(node)).rejects.toThrow('duration');
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['primary', 'catalog'] as const)('rejects truncated %s recordings before charging, accepting exactly 30 seconds', async mode => {
    enable(mode);
    mocks.duration = 30;
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: mocks.duration } }]]));
    let frames = 30 * 44100 + 1;
    mocks.read.mockImplementation((_start: number, seconds: number, rate: number) =>
      new Float32Array(Math.min(frames, Math.round(seconds * rate))));
    await expect(runAstraForNode(node)).rejects.toThrow('decoded audio');
    expect(send).not.toHaveBeenCalled();
    expect(useAstraTags.getState().results[node.id]).toBeUndefined();

    frames--;
    send.mockResolvedValueOnce(direct([]));
    expect((await runAstraForNode(node))[mode]).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(2);
  });

  it('keeps a short decode local even when the container duration crosses the threshold', async () => {
    enable('primary', true);
    mocks.duration = 10.01;
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...node.audio!, durationSeconds: mocks.duration } }]]));
    mocks.read.mockResolvedValueOnce(new Float32Array(441000 - 1));
    await expect(runAstraForNode(node)).rejects.toThrow('decoded audio');
    expect(send).not.toHaveBeenCalled();
    expect(useAstraTags.getState().results.track).toBeUndefined();
  });

  it.each(['mode', 'localShort'])('rechecks %s after decoding with no automatic route change', async change => {
    enable('primary');
    mocks.read.mockImplementationOnce(() => {
      useAstraTags.setState(change === 'mode' ? { mode: 'review' } : { localShort: true });
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node)).rejects.toThrow(/disabled|not ready/);
    expect(send).not.toHaveBeenCalled();
  });

  it('shares one request across the queue and inspector even when one caller leaves', async () => {
    const panel = new AbortController();
    const manual = runAstraForNode(node, panel.signal);
    const automatic = runAstraForNode(node, undefined, 'automatic');
    panel.abort();
    await expect(manual).rejects.toMatchObject({ name: 'AbortError' });
    await expect(automatic).resolves.toMatchObject({ audioFingerprint: node.audio!.recognition!.audioFingerprint });
    expect(mocks.original).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    await runAstraForNode(node);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('cancels the shared upload before sending when all callers leave', async () => {
    const a = new AbortController(), b = new AbortController();
    const promises = [a, b].map(c => runAstraForNode(node, c.signal));
    a.abort(); b.abort();
    const results = await Promise.allSettled(promises);
    expect(results.every(r => r.status === 'rejected')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses air-gapped builds and missing consent before reading any bytes', async () => {
    mocks.airgap.AIRGAP = true;
    await expect(runAstraForNode(node)).rejects.toThrow('disabled');
    mocks.airgap.AIRGAP = false;
    useAstraTags.setState({ consent: 'unset' });
    await expect(runAstraForNode(node)).rejects.toThrow('disabled');
    expect(mocks.original).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['consent', 'offline', 'session', 'removed', 'changed'])('rechecks %s after decoding and before uploading', async change => {
    mocks.read.mockImplementationOnce(() => {
      if (change === 'consent') useAstraTags.setState({ consent: 'off' });
      if (change === 'offline') useSettingsStore.setState({ offlineMode: true });
      if (change === 'session') useAstraTags.getState().setSession({ available: true, signedIn: false });
      if (change === 'removed') useGraphStore.getState().removeNodes([node.id]);
      if (change === 'changed') useGraphStore.getState().patchNodes(new Map([[node.id,
        { audio: { ...node.audio!, recognition: createRecognition(8, 'full', 'new') } }]]));
      return new Float32Array(80);
    });
    await expect(runAstraForNode(node)).rejects.toThrow(/disabled|changed/);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects missing originals and stale file references before decoding', async () => {
    mocks.original.mockResolvedValueOnce(null).mockResolvedValueOnce({ hash: 'different', blob: new Blob(['example']) });
    await expect(runAstraForNode(node)).rejects.toThrow('original audio file');
    await expect(runAstraForNode(node)).rejects.toThrow('original audio file');
    expect(mocks.read).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('never sends mismatched audio bytes or returns a late answer for a removed file', async () => {
    mocks.original.mockResolvedValueOnce({ hash: node.id, blob: new Blob(['other']), name: node.title });
    await expect(runAstraForNode(node)).rejects.toThrow('does not match');
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(() => {
      useGraphStore.getState().removeNodes([node.id]);
      return review();
    });
    await expect(runAstraForNode(node)).rejects.toThrow('changed');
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
    await runAstraForNode(node);
    const body = posted();
    expect(body).toEqual({ action: 'tag', tags: ['voice'], candidates: expect.any(Array), audio: expect.any(String) });
    expect(Buffer.from(body.audio, 'base64').readUInt32LE(24)).toBe(16000);
    expect(body.candidates.length).toBeGreaterThan(10);
    for (const word of ['piano', 'guitar', 'hi-hat', 'voice']) expect(body.candidates).not.toContain(word);
    useGraphStore.getState().patchNodes(new Map([[node.id, { audio: { ...audio, confirmedDjTags: { source: [], production: [], character: [] } } }]]));
    expect(localShownTags(useGraphStore.getState().nodes[0].audio!, node)).toEqual([]);
  });
});
