import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statfsSync,
  unlinkSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, dirname, resolve, win32 } from 'node:path';

const MODULE_DIR = typeof __dirname === 'string' ? __dirname : process.cwd();

export const IS_PACKAGED = /app\.asar/i.test(MODULE_DIR);

function findRepoRoot(): string {
  if (process.env.GEMATRON_ROOT && existsSync(process.env.GEMATRON_ROOT)) {
    return process.env.GEMATRON_ROOT;
  }
  let dir = MODULE_DIR;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'apps', 'desktop-hud')) && existsSync(join(dir, 'scripts'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

function resourcesDir(): string {
  const res = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return res || dirname(MODULE_DIR);
}

export const REPO_ROOT = findRepoRoot();

/** Validate a Windows managed path lexically before any filesystem access. */
function requireEPath(value: string): string {
  if (
    !/^e:[\\/]/i.test(value) ||
    /[:*?"<>|]/.test(value.slice(2)) ||
    [...value].some((character) => character.charCodeAt(0) < 32)
  ) {
    throw new Error('Managed storage requires an absolute E: drive path');
  }
  return win32.normalize(value);
}

export interface StorageProbe {
  volumeIsPhysical(): boolean;
  availableBytes(root: string): bigint;
  inspect(path: string): { directory: boolean; link: boolean; canonical: string } | null;
  assertWritable(path: string): void;
}

const MINIMUM_FREE_BYTES = 2n * 1024n ** 3n;

function isPhysicalEVolume(): boolean {
  if (process.platform !== 'win32') return false;
  const require = createRequire(
    typeof __filename === 'string' ? __filename : join(process.cwd(), 'package.json'),
  );
  const koffi = require('koffi') as {
    load(name: string): {
      func(signature: string): (drive: string, buffer: Buffer, capacity: number) => number;
    };
  };
  const kernel = koffi.load('kernel32.dll');
  const query = kernel.func(
    'uint32_t __stdcall QueryDosDeviceW(str16, _Out_ uint16_t *, uint32_t)',
  );
  const buffer = Buffer.alloc(65536);
  const length = query('E:', buffer, buffer.length / 2);
  if (!length) return false;
  const mapping = buffer.toString('utf16le', 0, length * 2).split('\0')[0];
  // Reject SUBST aliases, mapped shares and other non-volume DOS devices.
  return /^\\Device\\HarddiskVolume\d+$/i.test(mapping ?? '');
}

const systemStorageProbe: StorageProbe = {
  volumeIsPhysical: isPhysicalEVolume,
  availableBytes(root) {
    const stats = statfsSync(root, { bigint: true });
    return stats.bavail * stats.bsize;
  },
  inspect(path) {
    try {
      const stat = lstatSync(path);
      // Do not follow a junction, including an unresolved or dangling one.
      return {
        directory: stat.isDirectory(),
        link: stat.isSymbolicLink(),
        canonical: stat.isSymbolicLink() ? '' : realpathSync.native(path),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
  assertWritable(path) {
    accessSync(path, constants.W_OK);
  },
};

/** Check volume and every existing ancestor before managed directory creation. */
export function assertManagedStoragePath(value: string, probe = systemStorageProbe): string {
  const target = requireEPath(value);
  const root = win32.parse(target).root;
  const rootEntry = probe.inspect(root);
  if (!rootEntry) throw new Error('E: volume is missing');
  if (!probe.volumeIsPhysical()) throw new Error('Storage is not a physical E: volume');
  if (probe.availableBytes(root) < MINIMUM_FREE_BYTES) {
    throw new Error('E: free-space reserve is below 2 GiB');
  }

  function verify(entry: NonNullable<ReturnType<StorageProbe['inspect']>>, path: string): void {
    if (
      !entry.directory ||
      entry.link ||
      win32.normalize(entry.canonical).toLowerCase() !== win32.normalize(path).toLowerCase()
    ) {
      throw new Error('Managed storage has an unsafe ancestor: ' + path);
    }
  }

  verify(rootEntry, root);
  let existing = root;
  for (const part of win32.relative(root, target).split('\\').filter(Boolean)) {
    const next = win32.join(existing, part);
    const entry = probe.inspect(next);
    if (!entry) break;
    verify(entry, next);
    existing = next;
  }
  try {
    probe.assertWritable(existing);
  } catch {
    throw new Error('Managed storage ancestor is not writable: ' + existing);
  }
  return target;
}

/** Validate before and after creation; never fall back to another volume. */
export function ensureManagedDirectory(value: string): string {
  const path = process.platform === 'win32' ? assertManagedStoragePath(value) : value;
  mkdirSync(path, { recursive: true });
  if (process.platform === 'win32') assertManagedStoragePath(path);
  return path;
}

/** Choose an E-resident root; never fall back to system AppData. */
export function pickDataRoot(options: {
  env?: NodeJS.ProcessEnv;
  packaged: boolean;
  repoRoot: string;
  execPath: string;
  localAppData?: string;
  home?: string;
}): string {
  const override = (options.env ?? process.env).GEMATRON_DATA_DIR?.trim();
  if (override) return requireEPath(override);
  if (!options.packaged) return requireEPath(options.repoRoot);

  // Preserve the existing E-resident installed data location for migration.
  // An installation elsewhere still uses E: for its managed state.
  return /^e:[\\/]$/i.test(win32.parse(options.execPath).root)
    ? 'E:\\GemetronData'
    : 'E:\\IGRIS-Data';
}

// Non-Windows unit-test fixtures use the local checkout; the Windows HUD
// always applies the E-drive policy.
export const DATA_ROOT =
  process.platform !== 'win32' && process.env.VITEST
    ? resolve(process.env.GEMATRON_DATA_DIR || REPO_ROOT)
    : pickDataRoot({
        env: process.env,
        packaged: IS_PACKAGED,
        repoRoot: REPO_ROOT,
        execPath: process.execPath,
        localAppData: process.env.LOCALAPPDATA,
        home: homedir(),
      });

export const SCRIPTS_DIR = IS_PACKAGED
  ? join(resourcesDir(), 'scripts')
  : join(REPO_ROOT, 'scripts');
export const ASSETS_DIR = IS_PACKAGED ? join(resourcesDir(), 'assets') : join(REPO_ROOT, 'assets');
export const LOGS_DIR = join(DATA_ROOT, 'logs');
export const TEMP_DIR = join(DATA_ROOT, 'temp');
export const DOWNLOADS_DIR = join(DATA_ROOT, 'downloads');
export const NOTES_DIR = join(DATA_ROOT, 'notes');
export const CHROME_PROFILE_DIR = join(DATA_ROOT, '.chrome-debug-profile');

// Electron's own profile (caches, cookies, localStorage). Development builds
// keep it under a dot-directory so a run never litters the repository root
// with Chromium cache files.
export const ELECTRON_USER_DATA_DIR = IS_PACKAGED
  ? join(DATA_ROOT, 'electron')
  : join(DATA_ROOT, '.runtime', 'electron');
export const BRIDGE_ENV_PATH = IS_PACKAGED
  ? join(DATA_ROOT, '.env')
  : join(REPO_ROOT, 'apps', 'local-bridge', '.env');
export const ICON_PATH = join(ASSETS_DIR, 'icons', 'jarvis.ico');

// Validate all current managed roots before any module-level directory creation.
// The existing E-based locations are retained until a verified migration.
if (process.platform === 'win32') {
  for (const dir of [
    DATA_ROOT,
    LOGS_DIR,
    TEMP_DIR,
    DOWNLOADS_DIR,
    NOTES_DIR,
    CHROME_PROFILE_DIR,
    ELECTRON_USER_DATA_DIR,
  ]) {
    assertManagedStoragePath(dir);
  }
}
for (const dir of [LOGS_DIR, TEMP_DIR]) ensureManagedDirectory(dir);

type ManagedElectronPath = 'userData' | 'sessionData' | 'temp' | 'logs' | 'crashDumps';
interface RuntimePathTarget {
  setPath(name: Exclude<ManagedElectronPath, 'logs'>, path: string): void;
  setAppLogsPath(path: string): void;
  getPath(name: ManagedElectronPath): string;
}

function probeDirectoryWrite(directory: string): void {
  const probe = join(directory, '.igris-storage-probe-' + randomUUID());
  const handle = openSync(probe, 'wx');
  try {
    closeSync(handle);
  } finally {
    unlinkSync(probe);
  }
}

/** Called by the first Electron main-process import, before other services. */
export function configureManagedRuntimePaths(
  app: RuntimePathTarget,
  options: { root?: string; packaged?: boolean; env?: NodeJS.ProcessEnv } = {},
): Record<ManagedElectronPath, string> {
  if (process.platform !== 'win32')
    throw new Error('The desktop HUD requires Windows E-drive storage');
  const root = assertManagedStoragePath(options.root ?? DATA_ROOT);
  const packaged = options.packaged ?? IS_PACKAGED;
  const env = options.env ?? process.env;
  const userData = packaged ? join(root, 'electron') : join(root, '.runtime', 'electron');
  const paths: Record<ManagedElectronPath, string> = {
    userData,
    sessionData: userData,
    temp: join(root, 'temp'),
    logs: join(root, 'logs'),
    crashDumps: join(root, 'logs', 'crash-dumps'),
  };
  const childPaths: Record<string, string> = {
    TEMP: paths.temp,
    TMP: paths.temp,
    npm_config_cache: join(root, '.npm-cache'),
    PLAYWRIGHT_BROWSERS_PATH: join(root, 'temp', 'playwright'),
    ELECTRON_CACHE: join(root, 'temp', 'electron-cache'),
    ELECTRON_BUILDER_CACHE: join(root, 'temp', 'electron-builder-cache'),
    DOTNET_CLI_HOME: join(root, 'temp', 'dotnet-home'),
    NUGET_PACKAGES: join(root, 'temp', 'nuget-packages'),
    XDG_CACHE_HOME: join(root, 'temp', 'xdg-cache'),
    HF_HOME: join(root, 'models', 'huggingface'),
    HUGGINGFACE_HUB_CACHE: join(root, 'models', 'huggingface', 'hub'),
    HF_HUB_CACHE: join(root, 'models', 'huggingface', 'hub'),
    TRANSFORMERS_CACHE: join(root, 'models', 'transformers'),
    OLLAMA_MODELS: join(root, 'models', 'ollama'),
    PIP_CACHE_DIR: join(root, 'temp', 'pip-cache'),
  };
  // Verify even not-yet-created cache/model destinations. No optional model
  // directory or model download is created just by configuring its path.
  for (const path of new Set([...Object.values(paths), ...Object.values(childPaths)])) {
    assertManagedStoragePath(path);
  }
  for (const path of new Set(Object.values(paths))) {
    ensureManagedDirectory(path);
    probeDirectoryWrite(path);
  }
  for (const [key, value] of Object.entries(childPaths)) env[key] = value;
  for (const name of ['userData', 'sessionData', 'temp', 'crashDumps'] as const) {
    app.setPath(name, paths[name]);
  }
  app.setAppLogsPath(paths.logs);
  for (const name of Object.keys(paths) as ManagedElectronPath[]) {
    let effective: string;
    try {
      effective = assertManagedStoragePath(app.getPath(name));
    } catch {
      throw new Error('Electron effective path mismatch: ' + name);
    }
    if (effective.toLowerCase() !== win32.normalize(paths[name]).toLowerCase()) {
      throw new Error('Electron effective path mismatch: ' + name);
    }
  }
  return paths;
}
