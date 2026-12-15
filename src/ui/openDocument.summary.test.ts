import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocNode } from '../model/types';

const getOriginal = vi.fn();
const getDocText = vi.fn();
const openDocumentViewer = vi.fn();

vi.mock('../persistence/originals', () => ({
  getOriginal: (...args: unknown[]) => getOriginal(...args),
}));
vi.mock('../store/textHydration', () => ({
  getDocText: (...args: unknown[]) => getDocText(...args),
}));
vi.mock('./openDocumentViewer', () => ({
  openDocumentViewer: (...args: unknown[]) => openDocumentViewer(...args),
}));

import { openDocument } from './openDocument';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';

const shared: DocNode = {
  id: 'doc1',
  kind: 'document',
  title: 'Shared doc',
  fileType: 'md',
  topics: [],
  entities: [],
  keywords: [],
  wordCount: 12,
  cluster: 0,
  degree: 0,
  status: 'ok',
  summary: 'Only the summary travels with a share link.',
};

describe('openDocument summary fallback', () => {
  beforeEach(() => {
    getOriginal.mockReset().mockResolvedValue(null);
    getDocText.mockReset();
    openDocumentViewer.mockReset();
    useGraphStore.setState({ nodes: [shared], nodeIndex: { doc1: 0 }, clusterNames: {}, localClusterNames: {} });
    useUiStore.setState({ toasts: [] });
  });

  it('opens the viewer in summary-only mode when no text is stored', async () => {
    getDocText.mockResolvedValue(undefined);
    await expect(openDocument('doc1')).resolves.toBe('viewer');
    expect(openDocumentViewer).toHaveBeenCalledWith(shared, shared.summary, expect.any(String), [], { summaryOnly: true });
  });

  it('treats an empty persisted body as missing text', async () => {
    getDocText.mockResolvedValue(''); // sessionSave persists a missing body as ''
    await expect(openDocument('doc1')).resolves.toBe('viewer');
    expect(openDocumentViewer).toHaveBeenCalledWith(shared, shared.summary, expect.any(String), [], { summaryOnly: true });
  });

  it('passes real text through unchanged', async () => {
    getDocText.mockResolvedValue('Full body');
    await expect(openDocument('doc1')).resolves.toBe('viewer');
    expect(openDocumentViewer).toHaveBeenCalledWith(shared, 'Full body', expect.any(String), [], { summaryOnly: false });
  });

  it('still reports unavailable when neither text nor summary exists', async () => {
    useGraphStore.setState({ nodes: [{ ...shared, summary: undefined }], nodeIndex: { doc1: 0 } });
    getDocText.mockResolvedValue('');
    await expect(openDocument('doc1')).resolves.toBe('unavailable');
    expect(openDocumentViewer).not.toHaveBeenCalled();
    expect(useUiStore.getState().toasts.at(-1)?.message).toMatch(/No stored copy/);
  });
});
