// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('./useReviewerImport', () => ({ useReviewerImport: () => ({ busy: false, upload: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.resetModules();
  vi.doUnmock('../airgap');
});

describe('SamplePackFinder airgap link gating', () => {
  it('omits all external Freesound links when AIRGAP is enabled', async () => {
    vi.doMock('../airgap', () => ({ AIRGAP: true }));
    const { default: SamplePackFinder } = await import('./SamplePackFinder');
    const { container } = render(<SamplePackFinder />);

    const freesoundLinks = Array.from(container.querySelectorAll('a')).filter((a) =>
      (a.getAttribute('href') ?? '').includes('freesound.org'),
    );
    expect(freesoundLinks).toHaveLength(0);
  });

  it('renders both Freesound links when AIRGAP is disabled', async () => {
    vi.doMock('../airgap', () => ({ AIRGAP: false }));
    const { default: SamplePackFinder } = await import('./SamplePackFinder');
    const { container } = render(<SamplePackFinder />);

    const freesoundHrefs = Array.from(container.querySelectorAll('a'))
      .map((a) => a.getAttribute('href') ?? '')
      .filter((href) => href.includes('freesound.org'));
    expect(freesoundHrefs.some((href) => href.includes('freesound.org/search/'))).toBe(true);
    expect(freesoundHrefs.some((href) => href.includes('freesound.org/help/faq/'))).toBe(true);
  });
});
