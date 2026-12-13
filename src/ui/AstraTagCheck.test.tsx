// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocNode } from '../model/types';
import { AstraSignedOutError } from '../ai/astraTagCheck';
import { loadAstraState, useAstraTags } from '../store/astraTags';
import { useGraphStore } from '../store/graphStore';
import { useSettingsStore } from '../store/settingsStore';
import AstraTagCheck, { AstraSettings } from './AstraTagCheck';

const run = vi.hoisted(() => vi.fn());
vi.mock('../ai/astraTagRun', () => ({ runAstraForNode: run }));
const file = (durationSeconds: number, id = 'test') => ({
  id, title: id, fileType: 'audio', audio: { durationSeconds, recognition: { audioFingerprint: id } },
} as DocNode);
const method = () => screen.getByRole('combobox', { name: 'Astra tagging method' });
const short = () => screen.getByRole('checkbox', { name: 'Keep clips under 10 seconds local' });
const enable = () => screen.getByRole('button', { name: /Use Astra for tags|Turn Astra on/ });
const session = { available: true, signedIn: true, limit: 200, remaining: 200 };
const saved = { at: 1, model: 'astra', checked: {}, extras: {} };

beforeEach(() => {
  useGraphStore.getState().setPhase('ready');
  useSettingsStore.setState({ offlineMode: false });
  useAstraTags.setState({ ...loadAstraState(null), session, storageIssue: false });
});
afterEach(() => {
  cleanup();
  run.mockReset();
  useGraphStore.getState().reset();
  useSettingsStore.setState({ offlineMode: true });
  useAstraTags.setState({ ...loadAstraState(null), session: null, storageIssue: false });
  vi.unstubAllGlobals();
  localStorage.removeItem('dge:astra-tags:v1');
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});
const surface = (place: string) => place === 'settings' ? <AstraSettings /> : <AstraTagCheck node={file(12)} />;

it.each(['clip', 'settings'])('stays hidden without an Astra server and never asks offline in %s', async place => {
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }));
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.setState({ session: null });
  const view = render(surface(place));
  await waitFor(() => expect(useAstraTags.getState().session).toEqual({ available: false, signedIn: false }));
  expect(view.container).toBeEmptyDOMElement();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/astra', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }));
  cleanup();
  useAstraTags.setState({ session: null });
  useSettingsStore.setState({ offlineMode: true });
  expect(render(surface(place)).container).toBeEmptyDOMElement();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each(['clip', 'settings'])('can revoke an earlier grant locally after an offline reload in %s', place => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  useSettingsStore.setState({ offlineMode: true });
  for (const status of [null, { available: false, signedIn: false }, { available: true, signedIn: false }]) {
    useAstraTags.setState({ session: status });
    useAstraTags.getState().setConsent('on');
    const view = render(surface(place));
    fireEvent.click(screen.getByRole('button', { name: 'Turn Astra off' }));
    expect(useAstraTags.getState().consent).toBe('off');
    expect(loadAstraState(localStorage.getItem('dge:astra-tags:v1')).consent).toBe('off');
    view.unmount();
  }
  expect(request).not.toHaveBeenCalled();
});

it.each(['clip', 'settings'])('signs in once per attempt in %s without storing the key or granting tag consent', async place => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(json({ available: true, signedIn: false }))
    .mockResolvedValueOnce(json({ error: 'OpenAI rejected that API key. Check it and try again.' }, 401))
    .mockResolvedValueOnce(json(session));
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.setState({ session: null });
  render(surface(place));
  const input = await screen.findByLabelText('OpenAI API key for Astra');
  expect(input).toHaveAttribute('type', 'password');
  expect(input).toHaveAccessibleDescription(/encrypted cookie.*Signing in sends no audio/);
  expect(screen.queryByText('Use Astra for tags')).toBeNull();
  fireEvent.change(input, { target: { value: 'sk-wrong-key-wrong-key-wrong-key' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/rejected that API key/);
  expect(input).toHaveValue('');
  const key = 'sk-proj-MyOwnSecretKey0123456789abcdef';
  fireEvent.change(input, { target: { value: key } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('button', { name: 'Use Astra for tags' });
  expect(screen.getByRole('button', { name: 'Keep tags on this device' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(fetchMock).toHaveBeenLastCalledWith('/api/astra', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', body: JSON.stringify({ action: 'signin', key }),
  }));
  expect(JSON.stringify({ ...localStorage })).not.toContain(key);
  expect(JSON.stringify(useAstraTags.getState())).not.toContain(key);
  expect(useAstraTags.getState().consent).toBe('unset');
  expect(run).not.toHaveBeenCalled();
});

it('never transfers an expired grant to a newly signed-in account', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json(session)));
  useAstraTags.setState({ session: { available: true, signedIn: false }, consent: 'on' });
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.change(screen.getByLabelText('OpenAI API key for Astra'), { target: { value: 'sk-test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('button', { name: 'Turn Astra on' });
  expect(useAstraTags.getState().consent).toBe('off');
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it('pauses another tab’s saved grant before and during a key change', async () => {
  const key = 'dge:astra-tags:v1';
  const grant = () => localStorage.setItem(key, JSON.stringify({ consent: 'on', mode: 'primary', results: {} }));
  const permission = () => loadAstraState(localStorage.getItem(key)).consent;
  useAstraTags.setState({ session: { available: true, signedIn: false }, consent: 'unset' });
  grant();
  const fetchMock = vi.fn(() => {
    expect(permission()).toBe('off');
    grant();
    return Promise.resolve(json(session));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.change(screen.getByLabelText('OpenAI API key for Astra'), { target: { value: 'sk-test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('button', { name: 'Turn Astra on' });
  expect(permission()).toBe('off');
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});

it('turns Astra off first and warns when sign-out cannot reach the server', async () => {
  useAstraTags.setState({ consent: 'on' });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(json({ available: true, signedIn: false })));
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/may still be signed in/);
  expect(useAstraTags.getState().consent).toBe('off');
  expect(JSON.parse(localStorage.getItem('dge:astra-tags:v1') ?? '{}')).toMatchObject({ consent: 'off' });
  expect(useAstraTags.getState().session?.signedIn).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await screen.findByLabelText('OpenAI API key for Astra');
  expect(useAstraTags.getState().consent).toBe('off');
});

it('turns off locally without a server request if sign-out is requested offline', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  useAstraTags.setState({ consent: 'on' });
  useSettingsStore.setState({ offlineMode: true });
  render(<AstraSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/may still be signed in/);
  expect(useAstraTags.getState().consent).toBe('off');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('asks for sign-in again if a manual request finds an expired session', async () => {
  useAstraTags.setState({ consent: 'on' });
  run.mockRejectedValueOnce(new AstraSignedOutError('Sign in again.'));
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra now/ }));
  await screen.findByLabelText('OpenAI API key for Astra');
  expect(useAstraTags.getState()).toMatchObject({ consent: 'off', session: { signedIn: false }, results: {} });
});

it('keeps the last successful check when it uses up the daily allowance', async () => {
  const clip = file(12);
  useAstraTags.setState({ session: { ...session, remaining: 1 } });
  useGraphStore.getState().addNodes([clip, file(4, 'other')]);
  render(<AstraTagCheck node={clip} />);
  expect(enable()).toHaveAccessibleDescription(/1 left today.*2 files are eligible, about \$0\.18 total/);
  fireEvent.click(enable());
  let respond!: (result: typeof saved) => void;
  run.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra now/ }));
  act(() => useAstraTags.getState().setSession({ ...session, remaining: 0 }));
  const result = { ...saved, audioFingerprint: 'test', primary: ['siren'] };
  await act(async () => respond(result));
  expect(run.mock.calls[0][1].aborted).toBe(false);
  expect(useAstraTags.getState().results.test).toEqual(result);
  expect(screen.getByText(/Today’s limit is used up/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Ask Astra again/ })).toBeDisabled();
});

it('requires separate consent and discloses the catalog cost without expanding the eligible clips', () => {
  useGraphStore.getState().addNodes([file(3), file(10, 'ten'), file(31, 'long')]);
  render(<AstraSettings />);
  fireEvent.click(enable());
  fireEvent.change(method(), { target: { value: 'catalog' } });
  expect(useAstraTags.getState().consent).toBe('off');
  expect(enable()).toHaveAccessibleDescription(/audio for clips up to 30 seconds.*21¢ per file.*172 sound tags.*2 files are ready now/);
  expect(screen.queryByRole('checkbox', { name: /44 benchmark/ })).toBeNull();
  fireEvent.click(short());
  expect(enable()).toHaveAccessibleDescription(/1 file is ready now/);
  fireEvent.click(enable());
  fireEvent.click(short());
  expect(useAstraTags.getState().consent).toBe('off');
});

it.each(['settings', 'clip'])('discloses scope and cost before opt-in in %s and keeps each method opt-in', surface => {
  const clip = file(3);
  useGraphStore.getState().addNodes([clip, file(10, 'ten'), file(31, 'long')]);
  render(surface === 'settings' ? <AstraSettings /> : <AstraTagCheck node={clip}/>);
  expect(method()).toHaveValue('primary');
  expect(short()).not.toBeChecked();
  const full = screen.getByRole('checkbox', { name: 'Use Astra for the 44 benchmark labels' });
  expect(full).not.toBeChecked();
  expect(enable()).toHaveAccessibleDescription(/drums and siren.*up to 2\.25 seconds.*water ambience/);
  expect(enable()).toHaveAccessibleDescription(/site’s server sends OpenAI gpt-6\.3-astra only the audio.*10¢ per file.*Local tagging is free.*future uploads.*5,000.*2 files are ready now/);
  fireEvent.click(short());
  expect(enable()).not.toHaveAccessibleDescription(/water ambience/);
  expect(enable()).toHaveAccessibleDescription(/1 file is ready now/);
  fireEvent.click(enable());
  fireEvent.click(full);
  expect(screen.getByRole('button', { name: 'Turn Astra off' })).toHaveAccessibleDescription(/44 of the 172 catalog labels/);
  expect(useAstraTags.getState().allLabels).toBe(true);
  expect(loadAstraState(localStorage.getItem('dge:astra-tags:v1')).allLabels).toBe(true);
  expect(useAstraTags.getState()).toMatchObject({ consent: 'on', mode: 'primary', localShort: true });
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  fireEvent.change(method(), { target: { value: 'review' } });
  expect(useAstraTags.getState().consent).toBe('off');
  expect(enable()).toHaveAccessibleDescription(/first 30 seconds.*local tag names.*file and folder names.*2¢ per file.*3 files are ready now/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it('keeps long files local until explicit review and allows opting out while offline', () => {
  useAstraTags.setState({ consent: 'on' });
  render(<AstraTagCheck node={file(300)} />);
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  fireEvent.change(method(), { target: { value: 'review' } });
  fireEvent.click(enable());
  expect(screen.getByRole('button', { name: /Ask Astra now/ })).toBeEnabled();
  act(() => useSettingsStore.setState({ offlineMode: true }));
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Turn Astra off' }));
  expect(enable()).toBeDisabled();
  expect(run).not.toHaveBeenCalled();
});

it('keeps a submitted recheck while an unrelated import suspends new checks', async () => {
  useAstraTags.setState({ consent: 'on', results: { test: { ...saved, audioFingerprint: 'test', primary: [] } } });
  let respond!: (value: typeof saved) => void;
  run.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra again/ }));
  act(() => useGraphStore.getState().setPhase('parsing'));
  expect(run.mock.calls[0][1].aborted).toBe(false);
  const answer = { ...saved, audioFingerprint: 'test', primary: ['siren'] };
  await act(async () => respond(answer));
  expect(useAstraTags.getState().results.test).toEqual(answer);
});

it('requires a deliberate paid recheck to replace an answer for different audio or mode', async () => {
  const old = { ...saved, checked: { voice: 1 }, audioFingerprint: 'previous' };
  useAstraTags.setState({ consent: 'on', mode: 'primary', results: { test: old } });
  run.mockResolvedValueOnce({ ...saved, primary: [], audioFingerprint: 'test' });
  render(<AstraTagCheck node={file(12)} />);
  expect(screen.getByText(/saved answer uses different audio/)).toBeVisible();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra again \(about .*¢\)/ }));
  await waitFor(() => expect(useAstraTags.getState().results.test.primary).toEqual([]));
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: 'test' }), expect.any(AbortSignal));
  expect(screen.queryByText(/saved answer uses different audio/)).toBeNull();
});

it('explains that retrying an interrupted request may incur a second charge', () => {
  const attempted = { ...saved, attempted: true as const, invalid: true as const };
  useAstraTags.setState({ consent: 'on', results: { test: attempted } });
  render(<AstraTagCheck node={file(12)} />);
  expect(screen.getByText(/asking again may cost extra/)).toBeVisible();
  expect(screen.getByRole('button', { name: /Ask Astra again/ })).toBeEnabled();
  expect(run).not.toHaveBeenCalled();
});

it.each(['mode', 'offline', 'session'])('aborts a manual check on a %s change and ignores late replies', async change => {
  useAstraTags.setState({ consent: 'on' });
  let respond!: (result: typeof saved) => void;
  run.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
  render(<AstraTagCheck node={file(12)} />);
  fireEvent.click(screen.getByRole('button', { name: /Ask Astra now/ }));
  if (change === 'mode') fireEvent.change(method(), { target: { value: 'review' } });
  if (change === 'offline') act(() => useSettingsStore.setState({ offlineMode: true }));
  if (change === 'session') act(() => useAstraTags.getState().setSession({ available: true, signedIn: false }));
  expect(run.mock.calls[0][1].aborted).toBe(true);
  await act(async () => respond(saved));
  expect(useAstraTags.getState().results.test).toBeUndefined();
});

it('disables sending without a signed-in session and never starts before analysis is ready', () => {
  useAstraTags.setState({ consent: 'on' });
  useAstraTags.setState({ session: { available: true, signedIn: false } });
  const clip = file(12);
  const view = render(<AstraTagCheck node={clip} />);
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  act(() => {
    useAstraTags.setState({ session });
    useGraphStore.getState().setPhase('idle');
  });
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  view.rerender(<AstraTagCheck node={{ ...clip, audio: { ...clip.audio!, stage: 'preview' } }} />);
  act(() => useGraphStore.getState().setPhase('ready'));
  expect(screen.queryByRole('button', { name: /Ask Astra now/ })).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
