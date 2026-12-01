// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { clearIngestAbort, registerIngestAbort } from '../pipeline/ingestCancellation';
import ProgressStrip from './ProgressStrip';

describe('ProgressStrip accessibility', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useGraphStore.setState({
      phase: 'embedding',
      graphUsable: true,
      fileStatuses: {
        first: { fileId: 'first', name: 'first.md', stage: 'placed' },
        second: { fileId: 'second', name: 'second.md', stage: 'embedding' },
      },
      modelProgress: { kind: 'embedding-model', loaded: 5, total: 10, note: '' },
    });
  });

  afterEach(cleanup);

  it('announces the active phase and exposes determinate pipeline progress', () => {
    render(<ProgressStrip />);

    expect(screen.getByRole('status')).toHaveTextContent('Refining connections');
    expect(screen.getByRole('progressbar', { name: 'Refining connections…' }))
      .toHaveAttribute('aria-valuetext', '1 of 2');
    expect(screen.getByRole('progressbar', { name: 'Loading embedding model' }))
      .toHaveAttribute('aria-valuetext', '0.0 of 0.0 MB');
  });

  it('keeps second-drop parsing and model loading as separate statuses', () => {
    useGraphStore.setState({ phase: 'parsing', graphUsable: true });
    render(<ProgressStrip />);

    expect(screen.getByRole('status')).toHaveTextContent('Parsing…');
    expect(screen.getByRole('status')).not.toHaveTextContent('Refining connections…');
    expect(screen.getByText(/Loading embedding model/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Loading embedding model' }))
      .toBeInTheDocument();
  });

  it('shows music progress instead of an already completed file counter', () => {
    useGraphStore.setState({
      phase: 'parsing',
      graphUsable: false,
      modelProgress: { kind: 'music-analysis', loaded: 0, total: 2, note: 'Listening to one.wav' },
    });
    render(<ProgressStrip />);
    expect(screen.getByRole('progressbar', { name: 'Analyzing music…' })).toHaveAttribute('aria-valuetext', '0 of 2');
  });

  it('announces OCR progress as pages instead of model bytes', () => {
    useGraphStore.setState({
      phase: 'parsing',
      modelProgress: {
        kind: 'ocr',
        loaded: 2,
        total: 7,
        note: 'OCR scan.pdf — page 2 of 7',
      },
    });

    render(<ProgressStrip />);

    expect(screen.getByText('OCR scan.pdf — page 2 of 7')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Recognizing scanned PDF text' }))
      .toHaveAttribute('aria-valuetext', '2 of 7 pages');
  });
});

describe('ProgressStrip cancellation', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useGraphStore.setState({
      phase: 'parsing',
      fileStatuses: {
        first: { fileId: 'first', name: 'first.md', stage: 'parsing' },
      },
    });
  });

  afterEach(cleanup);

  it('shows no Cancel button when nothing cancellable is registered', () => {
    render(<ProgressStrip />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('minimizes without cancelling, keeps progress current, and restores the controls', () => {
    const controller = new AbortController();
    registerIngestAbort(controller);
    try {
      render(<ProgressStrip />);
      fireEvent.click(screen.getByRole('button', { name: 'Minimize processing details' }));
      expect(controller.signal.aborted).toBe(false);
      expect(screen.queryByText('first.md')).not.toBeInTheDocument();
      act(() => useGraphStore.setState({ modelProgress: { kind: 'music-analysis', loaded: 7, total: 32, note: 'Checking a song' } }));
      expect(screen.getByRole('status')).toHaveTextContent('Analyzing music… · 7/32');
      fireEvent.click(screen.getByRole('button', { name: 'Show processing details' }));
      expect(screen.getByText('first.md')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      expect(controller.signal.aborted).toBe(false);
    } finally { clearIngestAbort(controller); }
  });

  it('shows details for a new run after the previous strip disappears', () => {
    render(<ProgressStrip />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize processing details' }));
    act(() => useGraphStore.setState({ phase: 'idle' }));
    expect(screen.queryByRole('button', { name: 'Show processing details' })).not.toBeInTheDocument();
    act(() => useGraphStore.setState({ phase: 'parsing' }));
    expect(screen.getByRole('button', { name: 'Minimize processing details' })).toBeVisible();
  });

  it('aborts the registered ingest on click and flips to a disabled "Cancelling…"', () => {
    const controller = new AbortController();
    registerIngestAbort(controller);
    try {
      render(<ProgressStrip />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(controller.signal.aborted).toBe(true);
      expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeDisabled();
    } finally {
      clearIngestAbort(controller);
    }
  });
});

describe('ProgressStrip ingest report link', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useUiStore.setState({ insightsOpen: false });
    useGraphStore.setState({
      phase: 'parsing',
      ignoredFiles: [{ name: 'b.exe', reason: 'unsupported type' }],
    });
  });

  afterEach(cleanup);

  it('offers no report link while no report has been published', () => {
    render(<ProgressStrip />);
    expect(screen.queryByRole('button', { name: 'View full report' })).not.toBeInTheDocument();
  });

  it('opens the Insights panel where the persisted report lives', () => {
    useGraphStore.setState({
      ingestReport: {
        finishedAt: Date.now(),
        entries: [{ name: 'b.exe', reason: 'unsupported type', kind: 'ignored' }],
      },
    });

    render(<ProgressStrip />);
    fireEvent.click(screen.getByRole('button', { name: 'View full report' }));

    expect(useUiStore.getState().insightsOpen).toBe(true);
  });
});

describe('ProgressStrip layout and pointer isolation', () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useUiStore.setState({ selectedId: null });
    useGraphStore.setState({
      phase: 'parsing',
      modelProgress: { kind: 'music-analysis', loaded: 0, total: 1, note: 'Analyzing tone.wav' },
    });
  });

  afterEach(() => {
    cleanup();
    document.querySelectorAll('style[data-test="progress-strip"]').forEach((s) => s.remove());
    delete document.documentElement.dataset.design;
    useUiStore.setState({ selectedId: null });
  });

  it('toggles inspector-open modifier class on expanded and minimized wrappers', () => {
    const { container } = render(<ProgressStrip />);
    const layer = () => container.querySelector('.progress-strip-layer');

    expect(layer()).not.toHaveClass('progress-strip-layer--inspector-open');

    act(() => useUiStore.setState({ selectedId: 'track-1' }));
    expect(layer()).toHaveClass('progress-strip-layer--inspector-open');

    fireEvent.click(screen.getByRole('button', { name: 'Minimize processing details' }));
    expect(layer()).toHaveClass('progress-strip-layer--minimized');
    expect(layer()).toHaveClass('progress-strip-layer--inspector-open');

    act(() => useUiStore.setState({ selectedId: null }));
    expect(layer()).not.toHaveClass('progress-strip-layer--inspector-open');
  });

  it('keeps wrapper pointer-events: none while card stays clickable and clears NightShell inspector', () => {
    document.documentElement.dataset.design = 'a';
    for (const file of ['src/styles.css', 'src/design/music/music-base.css', 'src/design/night/night.css']) {
      const style = document.createElement('style');
      style.dataset.test = 'progress-strip';
      style.textContent = readFileSync(resolve(process.cwd(), file), 'utf8');
      document.head.append(style);
    }

    useUiStore.setState({ selectedId: 'track-1' });
    const { container } = render(
      <div className="app-root">
        <div className="ns-root" />
        <ProgressStrip />
      </div>,
    );

    const layer = container.querySelector<HTMLElement>('.progress-strip-layer')!;
    const card = container.querySelector<HTMLElement>('.progress-strip')!;
    const layerStyle = getComputedStyle(layer);
    const cardStyle = getComputedStyle(card);

    expect(layerStyle.pointerEvents).toBe('none');
    expect(cardStyle.pointerEvents).toBe('auto');
    // Higher-specificity rule in src/styles.css overrides music-base.css's left:0/right:0.
    expect(layerStyle.left).toBe('var(--rs-left)');
    expect(layerStyle.right).toBe('var(--rs-right)');
  });

  it('positions MusicBackgroundStatus clear of NightShell inspector and bottom progress strip', () => {
    document.documentElement.dataset.design = 'a';
    // Load MusicBackgroundStatus.css AFTER styles.css to mirror lazy chunk import order.
    for (const file of ['src/styles.css', 'src/design/music/music-base.css', 'src/design/night/night.css', 'src/ui/MusicBackgroundStatus.css']) {
      const style = document.createElement('style');
      style.dataset.test = 'progress-strip';
      style.textContent = readFileSync(resolve(process.cwd(), file), 'utf8');
      document.head.append(style);
    }

    const { container } = render(
      <div className="app-root">
        <aside className="music-background-status" />
        <div className="ns-root">
          <aside className="ns-now ns-now--open" />
        </div>
      </div>,
    );

    const statusCard = container.querySelector<HTMLElement>('.music-background-status')!;
    const style = getComputedStyle(statusCard);
    expect(style.right).toBe('calc(var(--rs-right) + 16px)');
    expect(style.top).toBe('calc(var(--rs-top) + 16px)');
    expect(style.bottom).toBe('auto');
  });
});
