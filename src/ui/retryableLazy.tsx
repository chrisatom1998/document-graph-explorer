import { lazy, type ComponentProps, type ComponentType } from 'react';

/**
 * Wraps React.lazy so a rejected dynamic import does not poison the component
 * permanently. When `loader()` rejects, the cached React.lazy wrapper is cleared
 * so the next mount ("Try again" in SectionErrorBoundary or reopening a panel)
 * invokes `loader()` fresh.
 */
export function retryableLazy<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
): ComponentType<ComponentProps<T>> {
  let current: ComponentType<ComponentProps<T>> | null = null;
  return (props: ComponentProps<T>) => {
    const LazyComponent = (current ??= lazy(() =>
      loader().catch((error: unknown) => {
        current = null;
        throw error;
      }),
    ) as unknown as ComponentType<ComponentProps<T>>);
    return <LazyComponent {...props} />;
  };
}
