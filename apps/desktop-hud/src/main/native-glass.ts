import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface NativeGlassRequest {
  hwnd: bigint;
  enabled: boolean;
  radius: number;
}

export interface NativeGlassStatus {
  available: boolean;
  backdrop: boolean;
  clip: boolean;
  changed?: boolean;
  error?: string;
}

type NativeFunction = (...args: unknown[]) => unknown;
interface KoffiModule {
  load(path: string): { func(signature: string): NativeFunction };
  proto(signature: string): unknown;
  call(pointer: unknown, prototype: unknown, ...args: unknown[]): unknown;
}
interface NativeApi {
  apply(hwnd: bigint, radius: number): number;
  clear(hwnd: bigint): number;
}

let attempted = false;
let api: NativeApi | null = null;
let loadError = '';
let activeWindow: bigint | null = null;
// Keep hostfxr loaded for the process lifetime; managed entry points own their
// composition objects and run on the Electron UI thread.
let runtimeHost: unknown;

function checkHr(value: unknown, operation: string): number {
  const hr = Number(value);
  if (!Number.isInteger(hr) || hr < 0) {
    throw new Error(operation + ' failed (HRESULT 0x' + (hr >>> 0).toString(16) + ')');
  }
  return hr;
}

function nativeDirectory(): string {
  // Managed assemblies are unpacked so hostfxr can open physical files.
  return join(__dirname.replace(/app\.asar(?=[\\/])/i, 'app.asar.unpacked'), 'native-glass');
}

function hostfxrPath(): string {
  const root = join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet', 'host', 'fxr');
  const versions = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => {
      const left = a.split('.').map(Number),
        right = b.split('.').map(Number);
      return right[0]! - left[0]! || right[1]! - left[1]! || right[2]! - left[2]!;
    });
  for (const version of versions) {
    const file = join(root, version, 'hostfxr.dll');
    if (existsSync(file)) return file;
  }
  throw new Error('Installed x64 .NET host was not found');
}

function loadApi(): NativeApi | null {
  if (attempted) return api;
  attempted = true;
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    loadError = 'Native glass requires x64 Windows';
    return null;
  }
  try {
    const dir = nativeDirectory();
    for (const file of [
      'Gematron.NativeGlass.dll',
      'Gematron.NativeGlass.runtimeconfig.json',
      'Gematron.NativeGlass.deps.json',
      'Microsoft.Windows.SDK.NET.dll',
      'WinRT.Runtime.dll',
    ]) {
      if (!existsSync(join(dir, file))) throw new Error('Native glass artifact missing: ' + file);
    }
    const koffi = createRequire(__filename)('koffi') as KoffiModule;
    const host = koffi.load(hostfxrPath());
    runtimeHost = host;
    const init = host.func(
      'int hostfxr_initialize_for_runtime_config(str16 config, void *params, _Out_ void **context)',
    );
    const get = host.func(
      'int hostfxr_get_runtime_delegate(void *context, int type, _Out_ void **result)',
    );
    const close = host.func('int hostfxr_close(void *context)');
    const context: unknown[] = [null],
      loader: unknown[] = [null];
    checkHr(
      init(join(dir, 'Gematron.NativeGlass.runtimeconfig.json'), null, context),
      'Initialize .NET',
    );
    if (!context[0]) throw new Error('Missing .NET host context');
    try {
      // hdt_load_assembly_and_get_function_pointer = 5.
      checkHr(get(context[0], 5, loader), 'Get load_assembly_and_get_function_pointer');
    } finally {
      close(context[0]);
    }
    if (!loader[0]) throw new Error('Missing managed assembly loader');
    const loadPrototype = koffi.proto(
      'int GematronLoadAssembly(str16 assembly, str16 type, str16 method, void *delegateType, void *reserved, _Out_ void **result)',
    );
    const applyPrototype = koffi.proto('int GematronApplyGlass(void *hwnd, int radius)');
    const clearPrototype = koffi.proto('int GematronClearGlass(void *hwnd)');
    function entry(method: string): unknown {
      const output: unknown[] = [null];
      checkHr(
        koffi.call(
          loader[0],
          loadPrototype,
          join(dir, 'Gematron.NativeGlass.dll'),
          'Gematron.NativeGlass.GlassHost, Gematron.NativeGlass',
          method,
          0xffffffffffffffffn,
          null,
          output,
        ),
        'Load ' + method,
      );
      if (!output[0]) throw new Error('Missing managed entry point: ' + method);
      return output[0];
    }
    const apply = entry('Apply'),
      clear = entry('Clear');
    api = {
      apply: (hwnd, radius) =>
        checkHr(koffi.call(apply, applyPrototype, hwnd, radius), 'Apply native backdrop'),
      clear: (hwnd) => checkHr(koffi.call(clear, clearPrototype, hwnd), 'Clear native backdrop'),
    };
  } catch (error) {
    loadError = error instanceof Error ? error.message : String(error);
    api = null;
  }
  return api;
}

/** OS-owned same-HWND backdrop; never recreates the material on movement.
 * The managed host measures the actual client rect and window DPI, and only
 * changes the composition geometry when its dimensions or radius change. */
export function applyNativeGlass(request: NativeGlassRequest): NativeGlassStatus {
  if (!request.enabled) {
    clearNativeGlass(request.hwnd);
    return { available: api !== null, backdrop: false, clip: false };
  }
  const native = loadApi();
  if (!native || !runtimeHost)
    return { available: false, backdrop: false, clip: false, error: loadError };
  try {
    const changed = native.apply(request.hwnd, request.radius) !== 0;
    activeWindow = request.hwnd;
    return { available: true, backdrop: true, clip: true, changed };
  } catch (error) {
    clearNativeGlass(request.hwnd);
    return {
      available: true,
      backdrop: false,
      clip: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function clearNativeGlass(hwnd: bigint): void {
  if (activeWindow !== hwnd) return;
  activeWindow = null;
  try {
    api?.clear(hwnd);
  } catch {
    /* The native visual is owned by the closing HWND. */
  }
}
