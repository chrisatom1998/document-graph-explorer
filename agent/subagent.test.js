import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isSensitiveRepoPath,
  normalizeRepoPath,
  readFileTool,
  resetSensitiveInodeCache,
  runAgent,
  searchTextTool,
} from './subagentCore.mjs';

const REPO_ROOT = normalizeRepoPath('.');
// In a normal checkout `.git` is a directory (`.git/config` is a file); in a git
// worktree `.git` itself is a regular file pointing at the shared gitdir.
const GIT_SENSITIVE_FILE = statSync(join(REPO_ROOT, '.git')).isDirectory() ? '.git/config' : '.git';

describe('standalone subagent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetSensitiveInodeCache();
  });

  it('blocks file paths outside the repository', () => {
    expect(() => normalizeRepoPath('../outside')).toThrow(/escapes repository root/i);
  });

  it('blocks sensitive repository files unless the operator approves the exact path', () => {
    expect(isSensitiveRepoPath('.env.production')).toBe(true);
    expect(isSensitiveRepoPath('certs/private.pem')).toBe(true);
    expect(isSensitiveRepoPath('config/secrets.yaml')).toBe(true);
    expect(isSensitiveRepoPath('src/config.ts')).toBe(false);

    expect(() => readFileTool({ path: '.git/config' })).toThrow(/sensitive repository path is blocked/i);

    const approved = readFileTool({ path: GIT_SENSITIVE_FILE }, new Set([GIT_SENSITIVE_FILE]));
    expect(approved.path).toBe(GIT_SENSITIVE_FILE);
    expect(approved.content.length).toBeGreaterThan(0);
  });

  it('blocks hardlink and symlink aliases to sensitive files from read and search', () => {
    const hardlinkAlias = join(REPO_ROOT, '.codex-test-hardlink-alias.txt');
    const symlinkAlias = join(REPO_ROOT, '.codex-test-symlink-alias.txt');

    for (const path of [hardlinkAlias, symlinkAlias]) {
      if (existsSync(path)) unlinkSync(path);
    }

    let hasHardlink = false;
    try {
      linkSync(join(REPO_ROOT, GIT_SENSITIVE_FILE), hardlinkAlias);
      hasHardlink = true;
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'ENOTSUP') {
        throw err;
      }
    }
    symlinkSync(GIT_SENSITIVE_FILE, symlinkAlias);
    resetSensitiveInodeCache();

    try {
      if (hasHardlink) {
        expect(() => readFileTool({ path: '.codex-test-hardlink-alias.txt' })).toThrow(
          /sensitive repository path is blocked/i,
        );
      }
      expect(() => readFileTool({ path: '.codex-test-symlink-alias.txt' })).toThrow(
        /sensitive repository path is blocked/i,
      );

      const configSnippet = readFileTool(
        { path: GIT_SENSITIVE_FILE, maxLines: 5 },
        new Set([GIT_SENSITIVE_FILE]),
      ).content.split('\n')[0];
      expect(configSnippet.length).toBeGreaterThan(0);

      const matches = searchTextTool({ query: configSnippet.slice(0, 24), limit: 50 });
      expect(matches.every((match) => !match.path.includes('codex-test'))).toBe(true);
      expect(matches.every((match) => !match.path.startsWith('.git/'))).toBe(true);
    } finally {
      for (const path of [hardlinkAlias, symlinkAlias]) {
        if (existsSync(path)) unlinkSync(path);
      }
      resetSensitiveInodeCache();
    }
  }, 15_000);

  it('rejects directory reads so a nested config symlink outside REPO_ROOT or hardlink to a sensitive file cannot bypass the sandbox', () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'dge-subagent-outside-'));
    const outsideSecret = join(outsideDir, 'outside-secret.txt');
    writeFileSync(outsideSecret, 'TOP_SECRET_OUTSIDE_REPO\n', 'utf8');

    const symlinkFixtureRel = '.codex-test-dir-symlink-bypass';
    const hardlinkFixtureRel = '.codex-test-dir-hardlink-bypass';
    const symlinkFixtureDir = join(REPO_ROOT, symlinkFixtureRel);
    const hardlinkFixtureDir = join(REPO_ROOT, hardlinkFixtureRel);

    for (const dir of [symlinkFixtureDir, hardlinkFixtureDir]) {
      rmSync(dir, { recursive: true, force: true });
    }

    mkdirSync(symlinkFixtureDir, { recursive: true });
    symlinkSync(outsideSecret, join(symlinkFixtureDir, 'config'));

    mkdirSync(hardlinkFixtureDir, { recursive: true });
    let hasHardlink = false;
    try {
      linkSync(join(REPO_ROOT, GIT_SENSITIVE_FILE), join(hardlinkFixtureDir, 'config'));
      hasHardlink = true;
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'ENOTSUP') {
        throw err;
      }
    }
    resetSensitiveInodeCache();

    try {
      expect(() => readFileTool({ path: symlinkFixtureRel })).toThrow(/directory/i);
      expect(() => readFileTool({ path: `${symlinkFixtureRel}/config` })).toThrow(/escapes repository root/i);

      expect(() => readFileTool({ path: hardlinkFixtureRel })).toThrow(/directory/i);
      if (hasHardlink) {
        expect(() => readFileTool({ path: `${hardlinkFixtureRel}/config` })).toThrow(
          /sensitive repository path is blocked/i,
        );
      }
    } finally {
      rmSync(symlinkFixtureDir, { recursive: true, force: true });
      rmSync(hardlinkFixtureDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
      resetSensitiveInodeCache();
    }
  });

  it('continues to allow ordinary repository reads', () => {
    expect(readFileTool({ path: 'package.json', maxLines: 1 })).toMatchObject({
      path: 'package.json',
      startLine: 1,
      endLine: 1,
    });
  });

  it('does not send a model-requested sensitive file back to the provider', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new globalThis.Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'read-sensitive',
                      type: 'function',
                      function: { name: 'read_file', arguments: '{"path":".git/config"}' },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new globalThis.Response(
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Blocked.' } }] }),
          { status: 200 },
        ),
      );

    await expect(
      runAgent({
        prompt: 'Read the git config',
        model: 'test-model',
        baseUrl: 'https://example.invalid/v1',
        maxSteps: 2,
        timeoutMs: 1000,
        dryRun: false,
        trace: false,
      }),
    ).resolves.toBe('Blocked.');

    const secondRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    const toolResult = secondRequest.messages.find((message) => message.role === 'tool');
    expect(JSON.parse(toolResult?.content ?? '{}')).toMatchObject({
      error: expect.stringMatching(/sensitive repository path is blocked/i),
    });
  });

  it('reports dry-run configuration without requiring an API key', async () => {
    const result = await runAgent({
      prompt: 'inspect the repo',
      model: 'test-model',
      baseUrl: 'https://example.invalid/v1',
      maxSteps: 2,
      timeoutMs: 1000,
      dryRun: true,
      trace: false,
    });

    expect(result).toMatchObject({
      model: 'test-model',
      maxSteps: 2,
    });
    expect(result.tools).toEqual([
      'repo_context',
      'list_files',
      'read_file',
      'search_text',
      'inspect_package',
    ]);
  });
});
