import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_INGEST_FILE_BYTES } from '../config';
import { ingestNamedFiles, prepareIngestFiles } from './localFiles';
import { libraryKey } from '../persistence/library';

const library = vi.hoisted(() => ({ lookupLibraryFiles: vi.fn() }));
const selection = vi.hoisted(() => ({
  preloadSoundWorkspace: vi.fn(),
  authorizeAudioModelPack: vi.fn(),
  ingestFiles: vi.fn(),
}));
vi.mock('../audio/soundWorkspacePreload', () => ({ preloadSoundWorkspace: selection.preloadSoundWorkspace }));
vi.mock('../audio/modelPack', () => ({ authorizeAudioModelPack: selection.authorizeAudioModelPack }));
vi.mock('../pipeline/coordinatorLazy', () => ({ ingestFiles: selection.ingestFiles }));
vi.mock('../persistence/library', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../persistence/library')>()),
  lookupLibraryFiles: library.lookupLibraryFiles,
}));
import { useUiStore } from '../store/uiStore';

describe('early audio loading for selected files', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    library.lookupLibraryFiles.mockResolvedValue(new Map());
    selection.authorizeAudioModelPack.mockResolvedValue('ready');
  });

  it.each([['tone.WAV', ''], ['tone.bin', 'audio/wav']])('warms once on %s while the remaining files are still being read', async (name, type) => {
    const next = new File(['second'], 'next.wav');
    let finish!: (bytes: ArrayBuffer) => void;
    const held = new Promise<ArrayBuffer>(resolve => { finish = resolve; });
    const read = vi.spyOn(next, 'arrayBuffer').mockReturnValue(held);
    const pending = ingestNamedFiles([
      { file: new File(['text'], 'readme.txt') },
      { file: new File(['first'], name, { type }), path: 'Crate/' + name },
      { file: next },
    ]);
    try {
      await vi.waitFor(() => expect(selection.preloadSoundWorkspace).toHaveBeenCalledOnce());
      expect(read).toHaveBeenCalledOnce();
      expect(selection.authorizeAudioModelPack).not.toHaveBeenCalled();
      expect(selection.ingestFiles).not.toHaveBeenCalled();
    } finally {
      finish(new ArrayBuffer(6));
      await pending;
    }
    expect(selection.preloadSoundWorkspace).toHaveBeenCalledOnce();
    expect(selection.authorizeAudioModelPack).toHaveBeenCalledOnce();
    expect(selection.ingestFiles.mock.calls[0][0]).toHaveLength(3);
  });

  it('skips background watcher scans and document-only selections', async () => {
    await prepareIngestFiles([{ file: new File(['data'], 'watched.wav') }], { deferredWillRetry: true });
    await ingestNamedFiles([{ file: new File(['text'], 'note.txt') }]);
    await vi.dynamicImportSettled();
    expect(selection.preloadSoundWorkspace).not.toHaveBeenCalled();
    expect(selection.authorizeAudioModelPack).not.toHaveBeenCalled();
    expect(selection.ingestFiles).toHaveBeenCalledWith([expect.objectContaining({ fileType: 'txt' })]);
  });

  it('does not warm for unchanged, oversized, unreadable or empty audio', async () => {
    const kept = new File(['kept'], 'kept.wav', { lastModified: 123 });
    library.lookupLibraryFiles.mockResolvedValue(new Map([
      [libraryKey({ path: kept.name, size: kept.size, lastModified: kept.lastModified }), { docId: 'kept', fileType: 'audio' }],
    ]));
    const large = new File(['large'], 'large.wav');
    vi.spyOn(large, 'size', 'get').mockReturnValue(MAX_INGEST_FILE_BYTES + 1);
    const failed = new File(['unavailable'], 'failed.wav');
    vi.spyOn(failed, 'arrayBuffer').mockRejectedValue(new Error('Unreadable'));
    const empty = new File([], 'empty.wav');
    await ingestNamedFiles([kept, large, failed, empty].map(file => ({ file })));
    await vi.dynamicImportSettled();
    expect(selection.preloadSoundWorkspace).not.toHaveBeenCalled();
    expect(selection.ingestFiles).toHaveBeenCalledWith([
      expect.objectContaining({ knownId: 'kept' }), expect.objectContaining({ name: 'empty.wav' }),
    ]);
  });
});

describe('prepareIngestFiles', () => {
  it('keeps readable files and reports failed byte reads for retry', async () => {
    const bad = new File(['unavailable'], 'bad.txt');
    vi.spyOn(bad, 'arrayBuffer').mockRejectedValue(new DOMException('Access denied', 'NotReadableError'));
    const toast = vi.spyOn(useUiStore.getState(), 'pushToast');
    const good = new File(['Readable'], 'good.txt');
    const result = await prepareIngestFiles([{ file: bad, path: 'vault/bad.txt' }, { file: good }]);
    expect(result.files.map((file) => file.name)).toEqual(['good.txt']);
    expect(result.failedPaths).toEqual(new Set(['vault/bad.txt']));
    expect(result.deferredPaths.size).toBe(0);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('vault/bad.txt'), 'warning');
    toast.mockRestore();
  });

  it('sniffs extensionless text files as txt and keeps their bytes', async () => {
    const file = new File(['hello from license'], 'LICENSE', { type: 'text/plain' });
    const { files } = await prepareIngestFiles([{ file }]);
    expect(files).toHaveLength(1);
    expect(files[0].fileType).toBe('txt');
    expect(new TextDecoder().decode(files[0].bytes)).toContain('hello from license');
  });

  it.each([['loop.wav', ''], ['loop.WAV', 'audio/x-wav'], ['loop.bin', 'audio/wav']])('preserves WAV bytes for %s', async (name, type) => {
    const file = new File([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69])], name, { type });
    const { files } = await prepareIngestFiles([{ file }]);
    expect(files[0].fileType).toBe('audio');
    expect(files[0].bytes.byteLength).toBe(12);
  });

  it('does not read known binary extensions', async () => {
    const file = new File(['not really a png'], 'image.png', { type: 'image/png' });
    const { files } = await prepareIngestFiles([{ file }]);
    expect(files).toHaveLength(1);
    expect(files[0].fileType).toBe('other');
    expect(files[0].bytes.byteLength).toBe(0);
  });
});

describe('prepareIngestFiles with the remembered library', () => {
  const track = (name: string, body = 'RIFF....WAVE') => new File([body], name, { type: 'audio/wav', lastModified: 1_700_000_000_000 });

  it('skips reading unchanged files and keeps them out of the size cap', async () => {
    const kept = track('kept.wav');
    const fresh = track('fresh.wav');
    const read = vi.spyOn(kept, 'arrayBuffer');
    library.lookupLibraryFiles.mockResolvedValue(new Map([
      [libraryKey({ path: 'Crate/kept.wav', size: kept.size, lastModified: kept.lastModified }), { docId: 'doc-kept', fileType: 'audio' }],
    ]));
    const { files } = await prepareIngestFiles(
      [{ file: kept, path: 'Crate/kept.wav' }, { file: fresh, path: 'Crate/fresh.wav' }],
      { reuseLibrary: true },
    );
    expect(library.lookupLibraryFiles).toHaveBeenCalledWith([
      { path: 'Crate/kept.wav', size: kept.size, lastModified: kept.lastModified },
      { path: 'Crate/fresh.wav', size: fresh.size, lastModified: fresh.lastModified },
    ]);
    expect(read).not.toHaveBeenCalled();
    expect(files[0]).toMatchObject({ name: 'kept.wav', knownId: 'doc-kept', fileType: 'audio', lastModified: kept.lastModified });
    expect(files[0].bytes.byteLength).toBe(0);
    expect(new TextDecoder().decode(await files[0].readBytes!())).toBe('RIFF....WAVE');
    expect(files[1].knownId).toBeUndefined();
    expect(files[1].bytes.byteLength).toBe(fresh.size);
  });

  it('treats a changed size or date as a new file', async () => {
    const edited = track('edited.wav', 'RIFF....WAVE plus more');
    library.lookupLibraryFiles.mockResolvedValue(new Map([
      [libraryKey({ path: 'edited.wav', size: 12, lastModified: edited.lastModified }), { docId: 'old', fileType: 'audio' }],
    ]));
    const { files } = await prepareIngestFiles([{ file: edited }], { reuseLibrary: true });
    expect(files[0].knownId).toBeUndefined();
    expect(files[0].bytes.byteLength).toBe(edited.size);
  });

  it('does not consult the library unless asked', async () => {
    library.lookupLibraryFiles.mockClear();
    await prepareIngestFiles([{ file: track('watched.wav') }]);
    expect(library.lookupLibraryFiles).not.toHaveBeenCalled();
  });
});
