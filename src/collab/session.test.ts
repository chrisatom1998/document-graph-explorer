import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

vi.mock('../airgap', () => ({
  AIRGAP: false,
  AIRGAP_MESSAGE: 'AIRGAP_TEST_MSG',
}));

vi.mock('y-webrtc', () => {
  class WebrtcProvider {
    awareness = {
      setLocalState() {},
      on() {},
      getStates() {
        return new Map();
      },
      clientID: 1,
    };
    destroy() {}
    peerOpts: unknown;
    constructor(_room: string, _doc: unknown, opts: { peerOpts?: unknown }) {
      this.peerOpts = opts.peerOpts;
    }
  }
  return { WebrtcProvider };
});

import { useSettingsStore } from '../store/settingsStore';
import {
  COLLAB_FRAGMENT_PREFIX,
  COLLAB_OFFLINE_MESSAGE,
  COLLAB_PEER_OPTS,
  MIN_SESSION_KEY_LENGTH,
  buildCollabInvite,
  createAnnotationMap,
  createCollabSession,
  hydrateAnnotationMap,
  parseCollabInvite,
  sanitizeCollabToken,
  snapshotAnnotationMap,
} from './session';

const VALID_KEY = 'super-secret-key-01';

afterEach(() => {
  vi.clearAllMocks();
});

describe('collaboration invites', () => {
  it('builds and parses a valid room invite', () => {
    const invite = buildCollabInvite('design-team', VALID_KEY);
    expect(invite).toBe(`${COLLAB_FRAGMENT_PREFIX}${encodeURIComponent('design-team')}.` + encodeURIComponent(VALID_KEY));
    expect(parseCollabInvite(invite)).toEqual({
      roomId: 'design-team',
      sessionKey: VALID_KEY,
    });
  });

  it('sanitizes malformed room names and keys', () => {
    expect(sanitizeCollabToken('  room/with:bad?chars  ')).toBe('roomwithbadchars');
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}room/with:bad?chars.${'a'.repeat(200)}`)).toEqual({
      roomId: 'roomwithbadchars',
      sessionKey: 'a'.repeat(64),
    });
  });

  it('returns null for unrelated or malformed fragments', () => {
    expect(parseCollabInvite('#settings')).toBeNull();
    expect(parseCollabInvite('#collab=v1.')).toBeNull();
    expect(parseCollabInvite('https://example.test/#graph=v1.abc')).toBeNull();
  });

  it('sanitizes dots out of room and key before encoding the invite', () => {
    const invite = buildCollabInvite('team.alpha', 'secret.key.12345678');
    expect(invite).toBe(`${COLLAB_FRAGMENT_PREFIX}teamalpha.secretkey12345678`);
    expect(parseCollabInvite(invite)).toEqual({
      roomId: 'teamalpha',
      sessionKey: 'secretkey12345678',
    });
  });

  it('returns null for invalid encoding or tokens that sanitize empty', () => {
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}%E0%A4%A.${VALID_KEY}`)).toBeNull();
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}room.%E0%A4%A`)).toBeNull();
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}!!!.@@@`)).toBeNull();
  });

  it('rejects session keys shorter than the minimum entropy length', () => {
    const shortKey = 'a'.repeat(MIN_SESSION_KEY_LENGTH - 1);
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}room-1.x`)).toBeNull();
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}room-1.${shortKey}`)).toBeNull();
    // Sanitization strips punctuation before checking minimum length
    expect(parseCollabInvite(`${COLLAB_FRAGMENT_PREFIX}room-1.a!b!c!d!e!f!g!h!i!`)).toBeNull();
    expect(() => buildCollabInvite('room-1', shortKey)).toThrow(/at least 16 characters/i);
    expect(() => createCollabSession({ roomId: 'room-1', sessionKey: shortKey })).toThrow(
      /at least 16 characters/i,
    );
  });
});

describe('annotation sync map', () => {
  it('hydrates and snapshots annotation state', () => {
    const doc = new Y.Doc();
    const map = createAnnotationMap(doc);
    hydrateAnnotationMap(map, {
      'doc-1': { note: 'hello', tags: ['alpha', 'beta'], pinned: true, updatedAt: 5 },
      'doc-2': { note: '', tags: [], pinned: false, updatedAt: 6 },
    });

    expect(snapshotAnnotationMap(map)).toEqual({
      'doc-1': { note: 'hello', tags: ['alpha', 'beta'], pinned: true, updatedAt: 5 },
      'doc-2': { note: '', tags: [], pinned: false, updatedAt: 6 },
    });
    doc.destroy();
  });
});

describe('collab runtime', () => {
  it('creates a session with a room and key', () => {
    const session = createCollabSession({ roomId: 'room-1', sessionKey: VALID_KEY });
    expect(session.roomId).toBe('room-1');
    expect(session.sessionKey).toBe(VALID_KEY);
    session.provider?.destroy();
    session.doc.destroy();
  });

  it('disables default public STUN by passing empty iceServers', () => {
    const session = createCollabSession({ roomId: 'room-stun', sessionKey: VALID_KEY });
    expect(COLLAB_PEER_OPTS.config.iceServers).toEqual([]);
    const provider = session.provider as { peerOpts?: { config?: { iceServers?: unknown } } } | null;
    expect(provider?.peerOpts?.config?.iceServers).toEqual([]);
    session.provider?.destroy();
    session.doc.destroy();
  });

  it('refuses to create a session while offline mode is on', () => {
    useSettingsStore.getState().setOfflineMode(true);
    try {
      expect(() => createCollabSession({ roomId: 'room-off', sessionKey: VALID_KEY })).toThrow(
        COLLAB_OFFLINE_MESSAGE,
      );
      expect(COLLAB_OFFLINE_MESSAGE).not.toMatch(/\bAI\b/i);
    } finally {
      useSettingsStore.getState().setOfflineMode(false);
    }
  });
});
