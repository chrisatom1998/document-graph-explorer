# Security

Document Graph Explorer runs **entirely in the browser**. Parsing, embeddings,
similarity, clustering, and layout all execute client-side in web workers. There
is no server, no account, no telemetry, and no analytics. (The one exception is
**local development**: `npm run dev` can host an optional OpenAI-backed sound
assistant inside the Vite dev server — see the table below. It is never part
of a built artifact.)

## Where data can go

| Build / mode | External network |
|---|---|
| `npm run build:airgap` (air-gapped) | **None.** Zero external destinations — enforced, see below. |
| `npm run build`, external features **off** (default) | **None.** Document content and audio stay in the browser. |
| Normal build with the optional same-origin `/api/astra` server | A status check can ask this site whether a session is available. Sign-in sends your OpenAI key once to the site. The server checks it at `api.openai.com` and seals it in an encrypted HttpOnly, Secure, SameSite=Strict cookie. Page scripts cannot read the cookie. The server keeps no copy. Tagging requires a separate opt-in. Direct recognition sends a complete mono 44.1 kHz WAV through 30 seconds and a fixed question (44 or 172 choices). Review sends the first 30 seconds of 16 kHz mono audio and tag names. The server forwards these to `api.openai.com` (`gpt-6.3-astra`, `store: false`) and returns only allowed labels or scores and usage information. No filename or path is attached. OpenAI bills the signed-in user. Offline mode and air-gapped builds disable the feature. |
| `npm run build`, AI enrichment **on** with the **OpenRouter** provider (opt-in, user supplies an OpenRouter key) | Each document's full stored text is sent to `openrouter.ai`, which routes it to the model the user selected, **only** for the AI features the user explicitly triggers. Enormous files are capped at 240,000 characters. Off by default. |
| `npm run build`, chat provider set to **OpenRouter** (opt-in, user supplies an OpenRouter key) | When you ask a question, the browser sends it, recent chat history and retrieved passages to `openrouter.ai` for the model you selected. A music query can include a text summary of local audio analysis. Recent messages may contain sound labels from earlier local replies. Chat does not attach audio or the saved Astra response. Off by default. |
| `npm run build`, enrichment or chat provider set to **Ollama** (opt-in) | **No external network.** Requests go to a user-run Ollama server on this machine (`127.0.0.1:11434` / `localhost:11434`); nothing leaves the device. The CSP admits only those two loopback hosts for it. |
| `npm run dev` **only**, with `OPENAI_API_KEY` set in a local `.env` (developer opt-in; not a build) | Vite dev-server middleware (`src/server/djAssistant.ts`, `djCopilot.ts`, `djReviewer.ts`) forwards **sound-search queries and crate requests** (≤2,000 characters), **recorded voice excerpts** for transcription, and **audio sample metadata/tags** for review to `api.openai.com`. The key stays in the Node process and never enters the browser bundle. The reviewer plugin also spawns a local `python3 scripts/dj-review-server.py` on `127.0.0.1:8766`. These plugins are `apply: 'serve'` and the UI gates them on `import.meta.env.DEV`, so `npm run build`, `build:airgap`, Docker, Vercel, and desktop builds contain none of this. Without the key, the DJ features fall back to local filters. |
| `npm run dev` **only**, sound-pack import (developer opt-in; no API key involved) | The reviewer middleware (`src/server/djReviewer.ts`) is installed in every non-airgap dev server regardless of `OPENAI_API_KEY`. When the developer clicks **Import pack**, it spawns `python3 scripts/dj-review-server.py` on `127.0.0.1:8766`, and that process downloads the chosen publisher archive over HTTPS from `freepats.zenvoid.org` or `github.com` (redirects are allow-listed to those hosts plus `*.githubusercontent.com`, capped at 100 MB). Audio is processed locally; nothing is uploaded. Not present in any build. |
| `npm run build`, collaboration session started | Signaling WebSocket to `signaling.yjs.dev` so peers can find each other. Direct WebRTC uses **host ICE only** — public STUN (Google/Twilio) is disabled, so NAT traversal may fail. Shared over the room: view (selection id/title, camera, filters) and presence. Notes and tags sync **only if the user opts in** (off by default). Corpus text/bytes and local filesystem paths never leave this browser. A collab invite hash does not connect until the user confirms. Offline mode refuses collab/WebRTC the same way it guards fetch and WebSocket. Off until the user starts or confirms joining a session. |

> **Offline mode (Settings toggle) vs the air-gapped build:** the normal build
> includes an "Offline mode" toggle that blocks all external requests in
> JavaScript (per-call refusal plus a global fetch / WebSocket / WebRTC guard) and answers chat from
> your documents locally. Collaboration sessions cannot start while it is on, and RTCPeerConnection is given empty iceServers so default STUN cannot fire. It is a **behavioral** setting a user can flip off.
> For distribution where the guarantee must be enforced rather than configured,
> use the air-gapped build — its CSP physically removes the external network at
> the browser level and cannot be re-enabled at runtime.

The embedding model (BGE-small English), its WASM runtime, and the Tesseract.js OCR worker,
WASM core, and English language data are **self-hosted** in the app (`/models`,
`/assets`, `/ocr`) — they are never fetched from HuggingFace or a CDN
(`allowRemoteModels = false`, ORT and OCR asset paths pinned same-origin).

## Browser-local persistence and sharing

Named corpora, extracted document text, graph data, embeddings, layouts, chat
history, snapshots, original file bytes, and watched-folder handles are stored in
the browser's IndexedDB. A watched folder grants the app read access through the
browser's File System Access API; rescans happen only while the app is open and
permission may need to be granted again after a restart or browser policy change.

Astra consent, method, duration preference and cached answers live in browser local storage.
The cache binds audio-only answers to their method and file hash. It records attempts to avoid automatically retrying
an interrupted paid request. It holds no WAV bytes or API key. Turning Astra off keeps the
cache for reuse. **Settings → Data → Clear all data** removes it and turns automatic tagging off.
Astra sign-in is separate from the OpenRouter key used by chat and enrichment. See [Astra tagging](docs/audio-analysis.md#optional-astra-tagging).

**Shareable URLs are an explicit disclosure action.** The Data menu shows a
confirmation before copying a link. The URL fragment contains titles, summaries
(up to 2000 characters), topics, entities, keywords, warnings, cluster data, and
connection evidence (up to 200 characters), so anyone who
receives the link can read that graph metadata. It excludes full document text,
original file bytes, local paths, modification times, embeddings, file handles,
and settings, and replaces content-derived node and edge IDs. URL fragments are
not sent to the hosting server as part of HTTP requests, but recipients' browsers
can decode the fragment locally.

## How the air-gapped guarantee is enforced (not just promised)

Three independent layers:

1. **Content-Security-Policy.** In the airgap build the CSP's `connect-src`
   drops every named host (OpenRouter, the Ollama loopback ports, and the yjs signaling server),
   leaving `'self' blob:` only, so the browser physically blocks every
   off-origin request — even from a buggy dependency.
2. **Runtime refusal.** The `AIRGAP` flag makes the enrichment/chat functions
   return before any `fetch`, independent of the CSP, and removes the AI UI
   entirely.
3. **Post-build gate.** `npm run build:airgap` runs `scripts/verify-airgap.mjs`,
   which fails the build if the shipped CSP admits any external host, and
   `scripts/sanitize-airgap.mjs`, which strips inert third-party vendor strings
   (e.g. model-hub/CDN hostnames the ML library bundles as defaults but never
   contacts). CI runs this on every push to `main` and every pull request.

## Scope of the guarantee

"Zero external destinations" covers every **programmatic** request the app can
make (fetch/XHR, WebSocket, `sendBeacon`, external subresources, model download).
It does not override a user's own deliberate navigation: if a user's document
contains a link and the user clicks it, the viewer opens that URL in a new tab.
That sends none of the document's content and nothing loads without the click.

## Verify it yourself

```bash
npm run build:airgap
npx vite preview --outDir dist-airgap
```
Open the URL, then DevTools → **Network** → "Disable cache" → reload → drop a few
documents and interact. Every request's domain is the local origin; there are no
external domains and no CSP violations in the Console.

## Assessments

- [Security assessment of merged PRs (2026-07-09)](docs/security-assessment-2026-07-09-merged-prs.md) — review of PRs #1 and #2 for vulnerabilities and data leaks, plus follow-up remediations.

## Reporting a vulnerability

Report suspected security issues privately to the repository owner
(chrismjohnson@google.com) rather than opening a public issue.
