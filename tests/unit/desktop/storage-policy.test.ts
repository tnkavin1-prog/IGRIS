import { describe, it, expect } from 'vitest';
import { mkdtempSync, symlinkSync, unlinkSync, rmdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  pickDataRoot,
  assertManagedStoragePath,
  configureManagedRuntimePaths,
  TEMP_DIR,
  type StorageProbe,
} from '../../../apps/desktop-hud/src/main/runtime-paths.js';

/**
 * The storage policy: the application must not write its data, caches,
 * models, downloads or monitoring to the C: drive.
 */
describe('pickDataRoot', () => {
  it('keeps a development build inside the repository', () => {
    const root = pickDataRoot({
      env: {},
      packaged: false,
      repoRoot: 'E:\\Gemetron',
      execPath: 'E:\\Gemetron\\node_modules\\electron\\dist\\electron.exe',
    });
    expect(root).toBe('E:\\Gemetron');
  });

  it('places an installed build on the drive the application lives on', () => {
    const root = pickDataRoot({
      env: {},
      packaged: true,
      repoRoot: 'E:\\Gemetron',
      execPath: 'E:\\Apps\\Gemetron\\Gemetron.exe',
      localAppData: 'C:\\Users\\tester\\AppData\\Local',
    });
    expect(root.toLowerCase()).toBe('e:\\gemetrondata');
    expect(root.toLowerCase().startsWith('c:')).toBe(false);
  });

  it('uses the E-drive managed root when installed on C', () => {
    const root = pickDataRoot({
      env: {},
      packaged: true,
      repoRoot: 'E:\\Gemetron',
      execPath: 'C:\\Program Files\\Gemetron\\Gemetron.exe',
      localAppData: 'C:\\Users\\tester\\AppData\\Local',
    });
    expect(root).toBe('E:\\IGRIS-Data');
  });

  it('lets an explicit override win over every default', () => {
    const root = pickDataRoot({
      env: { GEMATRON_DATA_DIR: 'E:\\GemetronData' },
      packaged: true,
      repoRoot: 'E:\\Gemetron',
      execPath: 'C:\\Program Files\\Gemetron\\Gemetron.exe',
      localAppData: 'C:\\Users\\tester\\AppData\\Local',
    });
    expect(root).toBe('E:\\GemetronData');
  });

  it.each([
    'C:\\temp',
    'D:\\temp',
    '\\\\server\\share',
    'E:relative',
    'relative',
    'E:\\..\\C:temp',
  ])('rejects an unsafe data override: %s', (override) => {
    expect(() =>
      pickDataRoot({
        env: { GEMATRON_DATA_DIR: override },
        packaged: false,
        repoRoot: 'E:\\IGRIS',
        execPath: 'E:\\IGRIS\\electron.exe',
      }),
    ).toThrow();
  });

  it('rejects a development checkout on another volume', () => {
    expect(() =>
      pickDataRoot({
        env: {},
        packaged: false,
        repoRoot: 'C:\\IGRIS',
        execPath: 'C:\\IGRIS\\electron.exe',
      }),
    ).toThrow();
  });

  it('ignores an empty override', () => {
    const root = pickDataRoot({
      env: { GEMATRON_DATA_DIR: '   ' },
      packaged: false,
      repoRoot: 'E:\\Gemetron',
      execPath: 'E:\\Gemetron\\electron.exe',
    });
    expect(root).toBe('E:\\Gemetron');
  });
});

describe('physical E-drive storage validation', () => {
  const target = 'E:\\IGRIS-Data\\runtime';
  const physicalProbe: StorageProbe = {
    volumeIsPhysical: () => true,
    availableBytes: () => 3n * 1024n ** 3n,
    inspect: (path) => ({ directory: true, link: false, canonical: path }),
    assertWritable: () => {},
  };

  it('accepts an ordinary E directory above the reserve', () => {
    expect(assertManagedStoragePath(target, physicalProbe)).toBe(target);
  });

  it('rejects missing volumes before creating directories', () => {
    expect(() =>
      assertManagedStoragePath(target, {
        ...physicalProbe,
        inspect: () => null,
      }),
    ).toThrow(/E: volume is missing/i);
  });

  it('rejects substituted or remote volumes', () => {
    expect(() =>
      assertManagedStoragePath(target, {
        ...physicalProbe,
        volumeIsPhysical: () => false,
      }),
    ).toThrow(/not a physical E: volume/i);
  });

  it('rejects insufficient free space', () => {
    expect(() =>
      assertManagedStoragePath(target, {
        ...physicalProbe,
        availableBytes: () => 1024n,
      }),
    ).toThrow(/free-space reserve/i);
  });

  it('rejects an unwritable existing ancestor', () => {
    expect(() =>
      assertManagedStoragePath(target, {
        ...physicalProbe,
        assertWritable: () => {
          throw new Error('access denied');
        },
      }),
    ).toThrow(/not writable/i);
  });

  it('rejects a junction escaping E even if the final child does not exist', () => {
    expect(() =>
      assertManagedStoragePath(target, {
        ...physicalProbe,
        inspect: (path) =>
          path === 'E:\\IGRIS-Data'
            ? { directory: true, link: true, canonical: 'C:\\Other' }
            : physicalProbe.inspect(path),
      }),
    ).toThrow(/unsafe ancestor/i);
  });

  it.runIf(process.platform === 'win32')(
    'rejects a real directory junction from E to the system volume',
    () => {
      const fixture = mkdtempSync(join(TEMP_DIR, 'storage-policy-'));
      const link = join(fixture, 'escape');
      try {
        symlinkSync(process.env.SystemRoot ?? 'C:\\Windows', link, 'junction');
        expect(() => assertManagedStoragePath(join(link, 'missing-child'))).toThrow(
          /unsafe ancestor/i,
        );
      } finally {
        try {
          unlinkSync(link);
        } finally {
          rmdirSync(fixture);
        }
      }
    },
  );
});

describe.runIf(process.platform === 'win32')('early runtime storage bootstrap', () => {
  function withFixture(run: (root: string) => void): void {
    const root = mkdtempSync(join(TEMP_DIR, 'bootstrap-policy-'));
    try {
      run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  function appTarget() {
    const paths = new Map<string, string>();
    return {
      paths,
      setPath: (name: string, path: string) => {
        paths.set(name, path);
      },
      setAppLogsPath: (path: string) => {
        paths.set('logs', path);
      },
      getPath: (name: string) => paths.get(name) ?? 'C:\\UnexpectedDefault',
    };
  }

  it('binds and reads back Electron and child-process paths on E', () => {
    withFixture((root) => {
      const app = appTarget();
      const env: NodeJS.ProcessEnv = {
        TEMP: 'C:\\Temp',
        TMP: 'C:\\Temp',
        npm_config_cache: 'C:\\Cache',
        PLAYWRIGHT_BROWSERS_PATH: 'C:\\Browsers',
        HF_HOME: 'C:\\Models',
      };
      const result = configureManagedRuntimePaths(app, { root, packaged: false, env });
      expect(app.paths.get('userData')).toBe(join(root, '.runtime', 'electron'));
      expect(app.paths.get('sessionData')).toBe(app.paths.get('userData'));
      expect(app.paths.get('temp')).toBe(join(root, 'temp'));
      expect(app.paths.get('logs')).toBe(join(root, 'logs'));
      expect(app.paths.get('crashDumps')).toBe(join(root, 'logs', 'crash-dumps'));
      for (const key of [
        'TEMP',
        'TMP',
        'npm_config_cache',
        'PLAYWRIGHT_BROWSERS_PATH',
        'HF_HOME',
      ]) {
        expect(env[key]).toMatch(/^E:\\/i);
        expect(env[key]).not.toMatch(/^C:/i);
      }
      expect(result.userData).toBe(app.paths.get('userData'));
    });
  });

  it('fails closed instead of continuing when Electron rejects a path', () => {
    withFixture((root) => {
      const app = appTarget();
      app.setPath = () => {
        throw new Error('path rejected');
      };
      expect(() =>
        configureManagedRuntimePaths(app, {
          root,
          packaged: false,
          env: {},
        }),
      ).toThrow(/path rejected/);
    });
  });

  it('fails closed if Electron reports a different effective path', () => {
    withFixture((root) => {
      const app = appTarget();
      app.getPath = () => 'C:\\UnexpectedDefault';
      expect(() =>
        configureManagedRuntimePaths(app, {
          root,
          packaged: false,
          env: {},
        }),
      ).toThrow(/effective path mismatch/i);
    });
  });
});
