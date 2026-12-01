import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCsp } from '../security/csp';

const require = createRequire(import.meta.url);
const { FuseV1Options } = require('@electron/fuses') as {
  FuseV1Options: Record<string, number>;
};
const { resolveBinaryPath, buildFuseOptions } = require('../../scripts/harden-fuses.cjs') as {
  resolveBinaryPath: (context: {
    appOutDir: string;
    electronPlatformName: string;
    packager: { appInfo: { productFilename: string }; executableName?: string };
  }) => string;
  buildFuseOptions: (electronPlatformName: string) => Record<string | number, unknown>;
};

describe('electron-builder packaging', () => {
  it('includes staticServer.cjs required by desktop/main.cjs', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      build: { files: string[] };
    };
    expect(pkg.build.files).toContain('scripts/staticServer.cjs');
  });
});

describe('harden-fuses afterPack binary path', () => {
  // electron-builder names the mac bundle and Windows exe after productName,
  // but the Linux executable after the (lower-cased) package name.
  const packager = {
    appInfo: { productFilename: 'Document Graph Explorer' },
    executableName: 'document-graph-explorer',
  };
  const target = (electronPlatformName: string) =>
    resolveBinaryPath({ appOutDir: 'out', electronPlatformName, packager });

  it('uses the packager executable name on Linux', () => {
    expect(target('linux')).toBe(join('out', 'document-graph-explorer'));
  });

  it('keeps the product-named .app bundle on macOS', () => {
    expect(target('darwin')).toBe(join('out', 'Document Graph Explorer.app'));
  });

  it('keeps the product-named .exe on Windows', () => {
    expect(target('win32')).toBe(join('out', 'Document Graph Explorer.exe'));
  });

  it('enables embedded ASAR integrity validation on both macOS and Windows while keeping hardening fuses locked', () => {
    for (const platform of ['darwin', 'win32']) {
      const opts = buildFuseOptions(platform);
      expect(opts[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true);
      expect(opts[FuseV1Options.RunAsNode]).toBe(false);
      expect(opts[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false);
      expect(opts[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false);
      expect(opts[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true);
      expect(opts[FuseV1Options.EnableCookieEncryption]).toBe(true);
    }
    expect(buildFuseOptions('linux')[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(false);
  });
});

describe('Docker packaging', () => {
  it('keeps staged Windows downloads out of the Docker build context', () => {
    const dockerIgnore = readFileSync('.dockerignore', 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());

    const downloadsRule = dockerIgnore.indexOf('docker/downloads/*');
    const placeholderRule = dockerIgnore.indexOf('!docker/downloads/.gitkeep');

    expect(downloadsRule).toBeGreaterThanOrEqual(0);
    expect(placeholderRule).toBeGreaterThan(downloadsRule);
  });

  it('ships an airgap nginx header template matching the airgap CSP and wires ARG AIRGAP in Dockerfile', () => {
    const airgapConf = readFileSync('docker/security-headers-airgap.conf', 'utf8');
    const expectedCsp = `${buildCsp({ airgap: true })}; frame-ancestors 'none';`;
    expect(airgapConf).toContain(`add_header Content-Security-Policy "${expectedCsp}" always;`);
    expect(airgapConf).not.toContain('openrouter.ai');
    expect(airgapConf).not.toContain('11434');
    expect(airgapConf).not.toContain('signaling.yjs.dev');

    const dockerfile = readFileSync('Dockerfile', 'utf8');
    expect(dockerfile).toContain('ARG AIRGAP=false');
    expect(dockerfile).toContain('docker/security-headers-airgap.conf');
    expect(dockerfile).toContain('npm run build:airgap');
  });
});
