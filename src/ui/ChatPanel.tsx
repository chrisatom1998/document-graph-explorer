import VoiceQuery from './VoiceQuery';
import { openSampleAssistant } from '../store/sampleAssistantStore';
/**
 * Chat-with-data panel: floating bubble in lower-left that expands into
 * a chat interface. Uses RAG over all uploaded documents.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import ChatMarkdown from '../chat/ChatMarkdown';
import { corpusChatStarters } from '../chat/chatStarters';
import { cancelChat, sendChatMessage } from '../chat/ragChat';
import { AIRGAP } from '../airgap';
import { computeOrphans } from '../graph/insights';
import { useChatStore, type ChatMessage, type ChatSource } from '../store/chatStore';
import { useGraphStore } from '../store/graphStore';
import { useMusicJobs } from '../store/musicJobs';
import { useChatScopeStore } from '../store/chatScopeStore';
import { useSettingsStore } from '../store/settingsStore';
import { useUiStore } from '../store/uiStore';
import { focusNode } from './focusNode';
import { openDocument } from './openDocument';
import { chatTranscriptMarkdown } from '../persistence/chatHistory';
import CloseButton from './CloseButton';

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Square "stop" icon shown on the send button while a reply is streaming. */
function IconStop() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14">
      <rect x="3" y="3" width="14" height="14" rx="2" />
    </svg>
  );
}

function SourceChips({ sources, onSourceClick }: { sources: ChatSource[]; onSourceClick: (source: ChatSource) => void }) {
  // nodeIndex lookup, not a rebuilt Map: this renders per streaming delta,
  // and a 4k-doc corpus would pay a 4k-entry Map construction each time.
  const nodes = useGraphStore((s) => s.nodes);
  const nodeIndex = useGraphStore((s) => s.nodeIndex);

  const audioSources = sources.filter(source => nodes[nodeIndex[source.docId]]?.fileType === 'audio');
  return (
    <div className="chat-sources">
      {sources.length > 0 && <button type="button" className="copilot-show-matches" onClick={() => {
        const ui = useUiStore.getState();
        ui.setSelected(null);
        ui.setSearchResults(sources.map(source => source.docId), 'showMe');
        ui.sendCamera('fitAll');
      }}>{audioSources.length ? 'Show samples in graph' : 'Show results in graph'}</button>}
      {sources.map((source) => {
        const node = nodes[nodeIndex[source.docId]];
        const title = node?.title ?? source.docId.slice(0, 12);
        const pct = Math.round(source.score * 100);
        const passage = source.chunkIndex === undefined ? '' : `, passage ${source.chunkIndex + 1}`;
        // Sibling buttons, not nested (nested <button> is invalid HTML): the
        // chip flies to the node, the paired icon opens the document itself.
        return (
          <span
            key={`${source.docId}:${source.chunkIndex === undefined ? 'metadata' : source.chunkIndex}`}
            className="chat-source"
          >
            <button
              type="button"
              className="chat-source-chip"
              title={node?.fileType === 'audio' ? source.snippet : `${pct}% match${passage} — ${source.snippet}`}
              onClick={() => onSourceClick(source)}
            >
              {node?.fileType === 'audio' ? '♫' : '📄'} {title.length > 30 ? title.slice(0, 28) + '…' : title}{source.chunkIndex === undefined ? '' : ` · ${source.chunkIndex + 1}`}
            </button>
            <button
              type="button"
              className="chat-source-chip chat-source-chip--open"
              title="Open the source document — the original file if it was kept, otherwise a formatted text view"
              aria-label={`Open ${title}`}
              onClick={() => void openDocument(source.docId)}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                width="12"
                height="12"
              >
                <path d="M9 2h5v5" />
                <path d="M14 2 L7 9" />
                <path d="M12 9v4.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9a.5.5 0 0 1 .5-.5H7" />
              </svg>
            </button>
          </span>
        );
      })}
    </div>
  );
}

// memo: streaming updates replace ONE message object per delta; every other
// bubble keeps its identity and must not re-render (or re-parse its markdown).
/** Within this many px of the bottom still counts as "following along". */
const STICK_THRESHOLD_PX = 48;

const MessageBubble = memo(function MessageBubble({
  msg,
  onSourceClick,
}: {
  msg: ChatMessage;
  onSourceClick: (source: ChatSource) => void;
}) {
  const isUser = msg.role === 'user';
  const isSystem = msg.role === 'system';
  const isAssistant = msg.role === 'assistant';

  return (
    <div className={`chat-message chat-message--${msg.role}`}>
      <div
        className={`chat-bubble chat-bubble--${msg.role}${msg.isError ? ' chat-bubble--error' : ''}`}
        // A failed answer is the only bubble a user could mistake for a real
        // one — announce it and tint it instead of styling it like an answer.
        role={msg.isError ? 'alert' : undefined}
      >
        {isAssistant ? <ChatMarkdown text={msg.text} /> : <p className="chat-bubble__text">{msg.text}</p>}
        {msg.sources && msg.sources.length > 0 && (
          <SourceChips sources={msg.sources} onSourceClick={onSourceClick} />
        )}
      </div>
      <span className="chat-message__time">
        {isSystem ? '⚠' : isUser ? 'You' : 'AI'} · {formatTime(msg.timestamp)}
      </span>
    </div>
  );
});

export default function ChatPanel() {
  const isOpen = useChatStore((s) => s.isOpen);
  const setIsOpen = useChatStore((s) => s.setIsOpen);
  const messages = useChatStore((s) => s.messages);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const hasNodes = useGraphStore((s) => s.nodes.length > 0);
  const nodes = useGraphStore((s) => s.nodes);
  const nodeIndex = useGraphStore((s) => s.nodeIndex);
  const edges = useGraphStore((s) => s.edges);
  const phase = useGraphStore((s) => s.phase);
  const hasMusicJobs = useMusicJobs((s) => Object.keys(s.jobs).length > 0);
  const processing = (phase !== 'idle' && phase !== 'ready') || hasMusicJobs;
  const clusterNames = useGraphStore((s) => s.clusterNames);
  const localClusterNames = useGraphStore((s) => s.localClusterNames);
  const selectedId = useUiStore(s => s.selectedId);
  const [allFilesMode, setAllFilesMode] = useState(false);
  const audioCount = nodes.filter(n => n.fileType === 'audio').length;
  const musicMode = audioCount > 0 && !allFilesMode;
  const selectedSample = nodes.find(n => n.id === selectedId && n.fileType === 'audio');
  const docCount = nodes.filter((n) => n.kind === 'document').length;
  const pathEndpoints = useUiStore((s) => s.pathEndpoints);
  const chatProvider = useSettingsStore((s) => s.chatProvider);
  const chatScope = useChatScopeStore((s) => s.chatScope);
  const setChatScope = useChatScopeStore((s) => s.setChatScope);
  const openRouterKey = useSettingsStore((s) => s.openRouterKey);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const localMode =
    AIRGAP ||
    offlineMode ||
    chatProvider === 'local' ||
    (chatProvider === 'openrouter' && openRouterKey.trim() === '');

  const starters = useMemo(() => {
    if (musicMode) return [
      { label: 'Find matching samples', prompt: 'Find matches for this selected sample' },
      { label: 'Explore my library', prompt: 'Give me an overview of my sample library' },
      { label: 'Find by tempo', prompt: 'Find samples around 140 BPM' },
      { label: 'Review uncertain sounds', prompt: 'Show uncertain samples' },
    ];
    const counts = new Map<number, number>();
    for (const n of nodes) {
      if (n.kind !== 'document' || n.cluster < 0) continue;
      counts.set(n.cluster, (counts.get(n.cluster) ?? 0) + 1);
    }
    let largest: { cluster: number; size: number } | null = null;
    for (const [cluster, size] of counts) {
      if (!largest || size > largest.size) largest = { cluster, size };
    }
    const largestClusterName =
      largest && largest.size >= 2
        ? (clusterNames[largest.cluster] ?? localClusterNames[largest.cluster] ?? `Cluster ${largest.cluster}`)
        : undefined;
    const pathTitles =
      pathEndpoints.length === 2
        ? ([
            nodes[nodeIndex[pathEndpoints[0]]]?.title ?? pathEndpoints[0],
            nodes[nodeIndex[pathEndpoints[1]]]?.title ?? pathEndpoints[1],
          ] as const)
        : undefined;
    return corpusChatStarters({
      orphanCount: computeOrphans(nodes, edges).length,
      largestClusterName,
      pathTitles,
    });
  }, [nodes, nodeIndex, edges, clusterNames, localClusterNames, pathEndpoints, musicMode]);
  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wasStreamingRef = useRef(false);
  const [generationStatus, setGenerationStatus] = useState('');

  // Follow new messages, but only while the reader is already at the bottom.
  // Streaming updates the transcript on every chunk, so scrolling
  // unconditionally made it impossible to scroll up and re-read an earlier
  // answer while a new one was still arriving.
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const handleMessagesScroll = (): void => {
    const el = messagesRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
  };
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Focus input when panel opens
  useEffect(() => {
    if (isOpen) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen]);

  useEffect(() => {
    if (isStreaming) {
      setGenerationStatus('Generating answer…');
    } else if (wasStreamingRef.current) {
      // Completion must not move focus away from a source or another dialog.
      setGenerationStatus('Response finished. Read the conversation above.');
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming]);

  const handleSend = () => {
    const q = input.trim();
    if (!q || isStreaming) return;
    setInput('');
    // sendChatMessage handles all its own errors (writes them into the chat
    // transcript) and never rejects to the caller — fire-and-forget.
    void sendChatMessage(q, musicMode ? { selectedId } : undefined);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // Stable reference — an inline handler would defeat MessageBubble's memo.
  // (zustand action references are stable, so this never actually re-creates.)
  const handleSourceClick = useCallback((source: ChatSource) => {
    const node = useGraphStore.getState().nodes.find(n => n.id === source.docId);
    if (node?.fileType === 'audio') focusNode(source.docId);
    else focusNode(source.docId, { index: source.chunkIndex, text: source.snippet });
  }, []);

  const exportTranscript = () => {
    const blob = new Blob([chatTranscriptMarkdown(messages)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'knowledge-nebula-chat.md';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!hasNodes || !isOpen) return null;

  return (
    <div className="chat-panel glass-panel" role="dialog" aria-label={musicMode ? "Music copilot" : "Chat with your documents"}>
      {/* Header */}
      <div className="chat-panel__header">
        <div className="chat-panel__header-main">
          <div className="chat-panel__title-row">
            <h3 className="chat-panel__title">{musicMode ? "Music copilot" : "Chat with your docs"}</h3>
            <span className="chat-panel__doc-count">{musicMode ? `${audioCount} samples` : `${docCount} docs`}</span>
            {messages.length > 0 && (
              <button
                type="button"
                className="chat-panel__export"
                title="Download this conversation as a Markdown file"
                onClick={exportTranscript}
              >
                Export
              </button>
            )}
          </div>
          <details className="copilot-tools"><summary>More tools</summary>
          {musicMode && <button className="copilot-mode-toggle" onClick={() => { setIsOpen(false); openSampleAssistant(); }}>Search, review & build crates ↗</button>}
          {audioCount > 0 && audioCount < docCount && <button className="copilot-mode-toggle" disabled={isStreaming} onClick={() => setAllFilesMode(v => !v)}>{musicMode ? "Chat with all files instead" : "Switch to music copilot"}</button>}
          </details>
          {!musicMode && <div className="chat-panel__scope" role="group" aria-label="Which documents to include in chat">
            <button
              type="button"
              className={`chat-panel__scope-btn${chatScope === 'relevant' ? ' is-active' : ''}`}
              aria-pressed={chatScope === 'relevant'}
              disabled={isStreaming}
              title="Use the top matching passages (up to 8)"
              onClick={() => setChatScope('relevant')}
            >
              Most relevant
            </button>
            <button
              type="button"
              className={`chat-panel__scope-btn${chatScope === 'all' ? ' is-active' : ''}`}
              aria-pressed={chatScope === 'all'}
              disabled={isStreaming}
              title="Include one excerpt from every uploaded document in this turn"
              onClick={() => setChatScope('all')}
            >
              All documents
            </button>
          </div>}
        </div>
        <CloseButton
          className="chat-panel__close"
          title="Close chat"
          aria-label="Close chat"
          onClick={() => setIsOpen(false)}
        />
      </div>

      {musicMode && <div className="copilot-selection">{selectedSample ? <>Selected sample <strong>{selectedSample.title}</strong></> : 'Select a sample in the graph to find its matches.'}</div>}
      {processing && <p className="copilot-selection" role="status">Analysis is still running. Answers use the results available now and may change as more files finish.</p>}
      {/* Messages */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {isStreaming || messages.length > 0 ? generationStatus : ''}
      </div>
      <div className="chat-panel__messages" ref={messagesRef} onScroll={handleMessagesScroll}>
        {messages.length === 0 && (
          <div className="chat-panel__empty">
            <p className="chat-panel__empty-title">{musicMode ? "Find your next sound." : "Ask anything about your documents"}</p>
            <p className="chat-panel__empty-hint">
              {musicMode ? 'Find samples by tempo, key, or instrument. Compare two tracks, discover matching sounds, or review uncertain labels.' : chatScope === 'all'
                ? `Each answer includes all ${docCount} uploaded document${docCount !== 1 ? 's' : ''} (trimmed if the collection is huge). Best for comparisons and corpus-wide questions.`
                : `Your ${docCount} uploaded document${docCount !== 1 ? 's are' : ' is'} the knowledge source. Chat uses the most relevant passages. Try asking about key topics, comparisons, or specific details.`}
            </p>
          </div>
        )}
        {messages.length === 0 && (
          <div className="chat-panel__workflows">
            {starters.map((starter) => (
              <button
                key={starter.label}
                type="button"
                title={starter.prompt}
                onClick={() => setInput(starter.prompt)}
              >
                {starter.label}
              </button>
            ))}
          </div>
        )}
        {messages.map((msg) => (
          <MessageBubble key={msg.id} msg={msg} onSourceClick={handleSourceClick} />
        ))}
        {isStreaming && (
          <div className="chat-typing">
            <span className="chat-typing__dot" />
            <span className="chat-typing__dot" />
            <span className="chat-typing__dot" />
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {localMode && (
        <p className="chat-panel__mode-hint" title={musicMode ? "Answers use the current musical features and confirmed labels in your graph — no AI service, no network." : "Answers use indexed passages or exported document summaries from your own graph — no AI service, no network."}>
          {musicMode ? "Local music copilot — answers use your sample labels and analysis." : "Offline mode — answers use indexed passages and document summaries."}
        </p>
      )}

      {/* Input */}
      <VoiceQuery onTranscript={setInput} disabled={isStreaming} />
      <div className="chat-panel__input-row">
        <textarea
          ref={inputRef}
          className="chat-panel__input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={musicMode ? "Find 140 BPM synths, or match this sample…" : "Ask a question…"}
          aria-label={musicMode ? "Ask the music copilot" : "Ask a question about your documents"}
          title={`${musicMode ? 'Ask about your samples.' : 'Ask a question about your documents.'} Enter to send, Shift+Enter for a new line.`}
          rows={1}
        />
        <button
          type="button"
          className={`chat-panel__send${isStreaming ? ' is-stop' : ''}`}
          onClick={isStreaming ? () => cancelChat() : handleSend}
          disabled={!isStreaming && input.trim() === ''}
          title={isStreaming ? 'Stop' : 'Send'}
          aria-label={isStreaming ? 'Stop generating answer' : 'Send message'}
        >
          {isStreaming ? (
            <IconStop />
          ) : (
            <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
              <path d="M2.94 5.84a.75.75 0 0 1 .98-.52l12.5 4.5a.75.75 0 0 1 0 1.36l-12.5 4.5a.75.75 0 0 1-1.02-.9l1.6-4.78L2.9 6.72a.75.75 0 0 1 .05-.88zm2.1 1.8l-1.04 3.11a.75.75 0 0 1 0 .5l1.04 3.11L14 10z" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
