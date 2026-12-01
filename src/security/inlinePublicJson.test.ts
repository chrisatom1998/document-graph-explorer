import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inlinePublicJson } from '../../vite.config';

const PUBLIC_JSON_PREFIX = '\0dge-public-json:';
const PUBLIC_JSON_SUFFIX = '.mjs';

type HookCtx = { addWatchFile: (id: string) => void };
type ResolveHook = (source: string, importer?: string) => string | null;
type LoadHook = (this: HookCtx, id: string) => string | null;

describe('inlinePublicJson', () => {
  const dirs: string[] = [];

  function makeFixture() {
    const root = mkdtempSync(join(tmpdir(), 'dge-inline-public-json-'));
    dirs.push(root);
    const publicDir = join(root, 'public');
    const srcDir = join(root, 'src');
    const outsideDir = join(root, 'outside');
    mkdirSync(publicDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const publicJson = join(publicDir, 'manifest.json');
    const publicText = join(publicDir, 'notes.txt');
    const outsideJson = join(outsideDir, 'secret.json');
    writeFileSync(publicJson, JSON.stringify({ ok: true }));
    writeFileSync(publicText, 'not-json');
    writeFileSync(outsideJson, JSON.stringify({ secret: 'nope' }));

    const plugin = inlinePublicJson(publicDir);
    const resolveId = plugin.resolveId as ResolveHook;
    const load = plugin.load as LoadHook;
    const addWatchFile = vi.fn();
    return { publicDir, srcDir, publicJson, publicText, outsideJson, resolveId, load, addWatchFile };
  }

  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('resolves and loads legitimate JSON files inside public/', () => {
    const { srcDir, resolveId, load, addWatchFile } = makeFixture();
    const importer = join(srcDir, 'mod.ts');
    const id = resolveId('../public/manifest.json', importer);
    expect(id).toBeTruthy();
    expect(id?.startsWith(PUBLIC_JSON_PREFIX)).toBe(true);
    expect(id?.endsWith(PUBLIC_JSON_SUFFIX)).toBe(true);

    const code = load.call({ addWatchFile }, id!);
    expect(code).toBe('export default {"ok":true};\n');
    expect(addWatchFile).toHaveBeenCalledTimes(1);
  });

  it('rejects crafted virtual IDs pointing outside public/ in load()', () => {
    const { publicDir, outsideJson, load, addWatchFile } = makeFixture();

    const absoluteOutsideId = `${PUBLIC_JSON_PREFIX}${outsideJson}${PUBLIC_JSON_SUFFIX}`;
    expect(load.call({ addWatchFile }, absoluteOutsideId)).toBeNull();

    const traversalId = `${PUBLIC_JSON_PREFIX}${join(publicDir, '..', 'outside', 'secret.json')}${PUBLIC_JSON_SUFFIX}`;
    expect(load.call({ addWatchFile }, traversalId)).toBeNull();

    expect(addWatchFile).not.toHaveBeenCalled();
  });

  it('rejects symlinks inside public/ that point outside public/', () => {
    const { publicDir, srcDir, outsideJson, resolveId, load, addWatchFile } = makeFixture();
    const symlinkPath = join(publicDir, 'escaped.json');
    symlinkSync(outsideJson, symlinkPath);

    const importer = join(srcDir, 'mod.ts');
    expect(resolveId('../public/escaped.json', importer)).toBeNull();

    const craftedId = `${PUBLIC_JSON_PREFIX}${symlinkPath}${PUBLIC_JSON_SUFFIX}`;
    expect(load.call({ addWatchFile }, craftedId)).toBeNull();
    expect(addWatchFile).not.toHaveBeenCalled();
  });

  it('rejects .json symlinks inside public/ that resolve to non-JSON files', () => {
    const { publicDir, srcDir, publicText, resolveId, load, addWatchFile } = makeFixture();
    const symlinkPath = join(publicDir, 'alias.json');
    symlinkSync(publicText, symlinkPath);

    const importer = join(srcDir, 'mod.ts');
    expect(resolveId('../public/alias.json', importer)).toBeNull();

    const craftedId = `${PUBLIC_JSON_PREFIX}${symlinkPath}${PUBLIC_JSON_SUFFIX}`;
    expect(load.call({ addWatchFile }, craftedId)).toBeNull();
    expect(addWatchFile).not.toHaveBeenCalled();
  });
});
