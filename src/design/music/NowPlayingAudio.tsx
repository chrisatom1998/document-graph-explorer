import { useEffect, useRef, useState } from 'react';
import { getOriginal } from '../../persistence/originals';
import { mimeForFilename } from '../../util/fileMime';
import { useGraphStore } from '../../store/graphStore';
import { useUiStore } from '../../store/uiStore';
import { resetPlayer, usePlayerStore } from './player';

/** How long the playing clip may be missing from the graph before playback is dropped. */
export const CLIP_GONE_GRACE_MS = 1000;

function playbackFailed(id: string, message: string) {
  if (usePlayerStore.getState().currentId !== id) return;
  resetPlayer();
  useUiStore.getState().pushToast(message, 'warning');
}

function requestPlay(el: HTMLAudioElement, id: string) {
  void el.play().catch(error => {
    // Pausing or switching samples can cancel a pending play request.
    if (error?.name === 'AbortError' || !el.isConnected || usePlayerStore.getState().currentId !== id) return;
    if (error?.name === 'NotAllowedError') {
      // A browser can require a fresh gesture after the asynchronous file read.
      // Clear the pending play but keep the loaded element ready for that click.
      usePlayerStore.setState({ playing: false, command: null });
      useUiStore.getState().pushToast('Your browser paused playback. Press Play to start this sound.', 'warning');
      return;
    }
    playbackFailed(id, 'Could not play this sound. Open its full details for playback options.');
  });
}

/** The one audio element behind every play button and now-playing bar in the music designs. */
export default function NowPlayingAudio() {
  const currentId = usePlayerStore(s => s.currentId);
  const command = usePlayerStore(s => s.command);
  const volume = usePlayerStore(s => s.volume);
  const repeat = usePlayerStore(s => s.repeat);
  const audio = useRef<HTMLAudioElement>(null);
  const [source, setSource] = useState<{ id: string; url: string } | null>(null);
  // Never replay the old file while the next one is being read from storage.
  const url = source?.id === currentId ? source.url : null;
  const wantsPlay = useRef(false);
  const inGraph = useGraphStore(s => !currentId || s.nodeIndex[currentId] !== undefined);

  // Switching or clearing the workspace removes the clip: stop instead of playing on with no usable pause control.
  // A re-import empties the graph for a moment and brings the same clip back, so wait before forgetting it.
  useEffect(() => {
    if (inGraph) return;
    const timer = window.setTimeout(resetPlayer, CLIP_GONE_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [inGraph]);

  // One sound at a time: the inspector's own players pause this one when they start.
  useEffect(() => {
    const onPlay = (event: Event) => {
      if (!(event.target instanceof HTMLMediaElement) || event.target === audio.current) return;
      wantsPlay.current = false;
      audio.current?.pause();
    };
    document.addEventListener('play', onPlay, true);
    return () => document.removeEventListener('play', onPlay, true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    setSource(null);
    if (!currentId) return;
    void getOriginal(currentId).then(record => {
      if (cancelled) return;
      if (!record) {
        playbackFailed(currentId, 'Audio is not saved here. Add the original file again to play it.');
        return;
      }
      objectUrl = URL.createObjectURL(record.blob.slice(0, record.blob.size, mimeForFilename(record.name)));
      setSource({ id: currentId, url: objectUrl });
    }).catch(() => {
      if (!cancelled) playbackFailed(currentId, 'Could not load audio. Add the original file again.');
    });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [currentId]);

  useEffect(() => {
    const el = audio.current;
    return () => el?.pause();
  }, [url]);

  useEffect(() => {
    const el = audio.current;
    if (!command || !currentId) { wantsPlay.current = false; return; }
    if (el && Number.isFinite(el.duration) && command.at !== undefined) {
      el.currentTime = command.at * el.duration;
    }
    if (command.kind === 'play') {
      wantsPlay.current = true;
      if (el && url) requestPlay(el, currentId);
    } else if (command.kind === 'pause') {
      wantsPlay.current = false;
      el?.pause();
    }
  }, [command, currentId, url]);

  useEffect(() => { if (audio.current) audio.current.volume = volume; }, [volume, url]);

  if (!currentId || !url) return null;
  return (
    <audio
      ref={audio}
      src={url}
      loop={repeat}
      preload="auto"
      onLoadedMetadata={event => {
        const duration = event.currentTarget.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;
        // Play/pause can supersede the seek command while storage is still
        // loading. Preserve the chosen point until the duration is known.
        const { progress } = usePlayerStore.getState();
        if (progress > 0) event.currentTarget.currentTime = progress * duration;
        usePlayerStore.setState({ duration });
      }}
      onCanPlay={event => { if (wantsPlay.current && event.currentTarget.paused) requestPlay(event.currentTarget, currentId); }}
      onError={() => playbackFailed(currentId, 'Could not play this sound. Open its full details for playback options.')}
      onPlay={event => {
        const self = event.currentTarget;
        document.querySelectorAll('audio').forEach(other => { if (other !== self) other.pause(); });
        usePlayerStore.setState({ playing: true });
      }}
      onPause={() => usePlayerStore.setState({ playing: false })}
      onEnded={() => { wantsPlay.current = false; usePlayerStore.setState({ playing: false, progress: 0 }); }}
      onTimeUpdate={event => {
        const el = event.currentTarget;
        if (!Number.isFinite(el.duration) || el.duration <= 0) return;
        const next = Math.min(1, Math.max(0, el.currentTime / el.duration));
        if (usePlayerStore.getState().progress !== next) {
          usePlayerStore.setState({ progress: next });
        }
      }}
    />
  );
}
