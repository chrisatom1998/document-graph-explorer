// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../store/uiStore';
import SectionErrorBoundary from './SectionErrorBoundary';
import { retryableLazy } from './retryableLazy';

function MaybeThrow({ boom, text = 'Recovered content' }: { boom: boolean; text?: string }) {
  if (boom) throw new Error('Simulated section failure');
  return <div>{text}</div>;
}

describe('SectionErrorBoundary', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    useUiStore.setState({ lastError: null });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('isolates crashes in the wrapped section, records lastError, and retries cleanly', () => {
    let shouldThrow = true;
    function FlakyChild() {
      if (shouldThrow) throw new Error('WebGL boom');
      return <div>Canvas is back</div>;
    }

    render(
      <div>
        <div>Healthy sibling</div>
        <SectionErrorBoundary label="Graph view" variant="canvas">
          <FlakyChild />
        </SectionErrorBoundary>
      </div>,
    );

    expect(screen.getByText('Healthy sibling')).toBeVisible();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Graph view couldn't render.");
    expect(alert).toHaveTextContent('WebGL boom');
    expect(useUiStore.getState().lastError?.message).toBe('Graph view: WebGL boom');

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Canvas is back')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('invokes onDismiss and clears error when resetKey changes', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(
      <SectionErrorBoundary label="Settings" variant="overlay" resetKey={1} onDismiss={onDismiss}>
        <MaybeThrow boom={true} />
      </SectionErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Settings ran into a problem.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Re-trigger error, then recover via resetKey change.
    rerender(
      <SectionErrorBoundary label="Settings" variant="overlay" resetKey={1} onDismiss={onDismiss}>
        <MaybeThrow boom={true} />
      </SectionErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeVisible();

    rerender(
      <SectionErrorBoundary label="Settings" variant="overlay" resetKey={2} onDismiss={onDismiss}>
        <MaybeThrow boom={false} text="Settings ready" />
      </SectionErrorBoundary>,
    );
    expect(screen.getByText('Settings ready')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders nothing on error when variant is silent', () => {
    render(
      <div>
        <div>Workspace stays alive</div>
        <SectionErrorBoundary label="Background services" variant="silent">
          <MaybeThrow boom={true} />
        </SectionErrorBoundary>
      </div>,
    );

    expect(screen.getByText('Workspace stays alive')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(useUiStore.getState().lastError?.message).toBe(
      'Background services: Simulated section failure',
    );
  });

  it('re-invokes a rejected retryableLazy loader when clicking Try again', async () => {
    let shouldFail = true;
    const loader = vi.fn(async () => {
      if (shouldFail) {
        throw new TypeError('Failed to fetch dynamically imported module: /assets/SettingsPanel.js');
      }
      return { default: () => <div>Settings loaded</div> };
    });
    const LazySettings = retryableLazy(loader);

    render(
      <SectionErrorBoundary label="Settings" variant="overlay">
        <Suspense fallback={null}>
          <LazySettings />
        </Suspense>
      </SectionErrorBoundary>,
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Failed to fetch dynamically imported module');
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
    const callsWhileFailing = loader.mock.calls.length;
    expect(callsWhileFailing).toBeGreaterThanOrEqual(1);

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Settings loaded')).toBeVisible();
    expect(loader.mock.calls.length).toBeGreaterThan(callsWhileFailing);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('re-invokes a rejected retryableLazy loader when resetKey changes', async () => {
    let shouldFail = true;
    const loader = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('ChunkLoadError: Loading chunk 42 failed');
      }
      return { default: () => <div>Insights loaded</div> };
    });
    const LazyInsights = retryableLazy(loader);

    const { rerender } = render(
      <SectionErrorBoundary label="Insights panel" variant="overlay" resetKey={1}>
        <Suspense fallback={null}>
          <LazyInsights />
        </Suspense>
      </SectionErrorBoundary>,
    );

    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeVisible();
    const callsWhileFailing = loader.mock.calls.length;

    shouldFail = false;
    rerender(
      <SectionErrorBoundary label="Insights panel" variant="overlay" resetKey={2}>
        <Suspense fallback={null}>
          <LazyInsights />
        </Suspense>
      </SectionErrorBoundary>,
    );

    expect(await screen.findByText('Insights loaded')).toBeVisible();
    expect(loader.mock.calls.length).toBeGreaterThan(callsWhileFailing);
  });

  it('does not show Reload page for ordinary render errors', () => {
    render(
      <SectionErrorBoundary label="Settings" variant="overlay">
        <MaybeThrow boom={true} />
      </SectionErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reload page' })).not.toBeInTheDocument();
  });
});
