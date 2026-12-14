// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DocNode } from '../model/types';
import AstraTagCheck from './AstraTagCheck';
import { useAstraTags } from '../store/astraTags';
import { useSettingsStore } from '../store/settingsStore';

const node = { id: 'n1', title: 'Kick', path: 'kick.wav' } as DocNode;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => { useAstraTags.setState({ session: null, consent: 'unset', results: {} }); useSettingsStore.setState({ offlineMode: false }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('AstraTagCheck', () => {
  it('shows nothing where there is no Astra server, and never asks in offline mode', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })));
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<AstraTagCheck node={node} />);
    await waitFor(() => expect(useAstraTags.getState().session).toEqual({ available: false, signedIn: false }));
    expect(view.container.innerHTML).toBe('');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    cleanup();
    useAstraTags.setState({ session: null });
    useSettingsStore.setState({ offlineMode: true });
    render(<AstraTagCheck node={node} />);
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks for the person\'s own OpenAI key, sends it once, keeps it out of storage, then offers the opt-in', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ available: true, signedIn: false }))
      .mockResolvedValueOnce(json({ error: 'OpenAI rejected that API key. Check it and try again.' }, 401))
      .mockResolvedValueOnce(json({ available: true, signedIn: true, limit: 200, remaining: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AstraTagCheck node={node} />);
    const input = await screen.findByLabelText('OpenAI API key for Astra');
    expect(input.getAttribute('type')).toBe('password');
    expect(screen.queryByText('Use Astra for tags')).toBeNull();
    fireEvent.change(input, { target: { value: 'sk-wrong-key-wrong-key-wrong-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/rejected that API key/);
    fireEvent.change(input, { target: { value: 'sk-proj-MyOwnSecretKey0123456789abcdef' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('button', { name: 'Use Astra for tags' });
    expect(screen.getByRole('button', { name: 'Keep tags on this device' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(JSON.stringify({ ...localStorage })).not.toContain('MyOwnSecretKey');
    expect(JSON.stringify(useAstraTags.getState())).not.toContain('MyOwnSecretKey');
  });
  it('turns Astra off and says so when sign-out cannot reach the server', async () => {
    useAstraTags.setState({ session: { available: true, signedIn: true, limit: 200, remaining: 5 }, consent: 'on' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(json({ available: true, signedIn: false })));
    render(<AstraTagCheck node={node} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/may still be signed in/);
    expect(useAstraTags.getState().consent).toBe('off');
    expect(JSON.parse(localStorage.getItem('dge:astra-tags:v1') ?? '{}')).toMatchObject({ consent: 'off' });
    expect(useAstraTags.getState().session?.signedIn).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByLabelText('OpenAI API key for Astra');
    expect(useAstraTags.getState().consent).toBe('off');
  });

  it('works in Settings with no sound selected: sign in and turn Astra on, without the per-file button', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => Promise.resolve(init?.method === 'POST'
      ? json({ available: true, signedIn: true, limit: 200, remaining: 200 })
      : json({ available: true, signedIn: false })));
    vi.stubGlobal('fetch', fetchMock);
    render(<AstraTagCheck />);
    fireEvent.change(await screen.findByLabelText('OpenAI API key for Astra'), { target: { value: 'sk-proj-abcdefghijklmnopqrstuvwxyz' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use Astra for tags' }));
    expect(useAstraTags.getState().consent).toBe('on');
    expect(screen.queryByRole('button', { name: /Ask Astra/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});
