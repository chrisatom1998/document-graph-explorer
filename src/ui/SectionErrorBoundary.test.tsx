// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../store/uiStore';
import SectionErrorBoundary from './SectionErrorBoundary';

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
});
