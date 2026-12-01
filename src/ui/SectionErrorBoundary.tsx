import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { useUiStore } from '../store/uiStore';

export type SectionErrorVariant = 'canvas' | 'overlay' | 'silent';

export interface SectionErrorBoundaryProps {
  /** Human-readable section name shown in the fallback UI and error logs. */
  label: string;
  /** Visual presentation of the fallback when this section crashes. */
  variant?: SectionErrorVariant;
  /** Changing this key clears an active error state so a reopened section retries cleanly. */
  resetKey?: string | number | boolean;
  /** Optional dismiss action (e.g. close the broken overlay panel). */
  onDismiss?: () => void;
  children: ReactNode;
}

interface SectionErrorBoundaryState {
  error: Error | null;
  retryCount: number;
}

const MODULE_LOAD_ERROR_RE =
  /dynamically imported module|module script failed|ChunkLoadError|Loading chunk/i;

function isModuleLoadError(error: Error): boolean {
  return MODULE_LOAD_ERROR_RE.test(error.message) || MODULE_LOAD_ERROR_RE.test(error.name);
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Local React ErrorBoundary that isolates failures in the 3D WebGL canvas or
 * optional lazy-loaded panel groups so the rest of the workspace stays usable.
 */
export default class SectionErrorBoundary extends Component<
  SectionErrorBoundaryProps,
  SectionErrorBoundaryState
> {
  override state: SectionErrorBoundaryState = { error: null, retryCount: 0 };

  static getDerivedStateFromError(error: Error): Partial<SectionErrorBoundaryState> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn(`[${this.props.label}] failed to render:`, error);
    try {
      useUiStore.getState().setLastError({
        message: `${this.props.label}: ${messageFor(error)}`,
        stack: [error.stack, info.componentStack].filter(Boolean).join('\n'),
        at: Date.now(),
      });
    } catch {
      // Never let error reporting itself escalate out of the boundary.
    }
  }

  override componentDidUpdate(prevProps: SectionErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({ error: null, retryCount: prev.retryCount + 1 }));
  };

  private handleDismiss = (): void => {
    this.setState((prev) => ({ error: null, retryCount: prev.retryCount + 1 }));
    this.props.onDismiss?.();
  };

  override render() {
    const { error, retryCount } = this.state;
    const { label, variant = 'overlay', onDismiss, children } = this.props;

    if (!error) {
      return <Fragment key={retryCount}>{children}</Fragment>;
    }

    if (variant === 'silent') {
      return null;
    }

    const heading =
      variant === 'canvas'
        ? `${label} couldn't render.`
        : `${label} ran into a problem.`;

    return (
      <div className={`section-error section-error--${variant}`}>
        <section className="section-error__card glass-panel" role="alert">
          <p className="section-error__eyebrow">{label}</p>
          <h2 className="section-error__title">{heading}</h2>
          <p className="section-error__message">{messageFor(error)}</p>
          <div className="section-error__actions">
            <button
              type="button"
              className="btn-pill"
              onClick={this.handleRetry}
            >
              Try again
            </button>
            {isModuleLoadError(error) && (
              <button
                type="button"
                className="btn-pill secondary"
                onClick={() => window.location.reload()}
              >
                Reload page
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                className="btn-pill secondary"
                onClick={this.handleDismiss}
              >
                Close
              </button>
            )}
          </div>
        </section>
      </div>
    );
  }
}
