import { build } from 'esbuild';
import {
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  readdirSync,
  readFileSync,
  createReadStream,
  lstatSync,
  realpathSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const root = join(dirname(__filename), '..');
const args = process.argv.slice(2);
const candidateId = args[0] === '--candidate-id' ? args[1] : undefined;
if (
  args.length &&
  (args.length !== 2 || !candidateId || !/^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/.test(candidateId))
) {
  throw new Error('Expected --candidate-id with a safe, unique identifier.');
}
const repoRoot = join(root, '..', '..');
const candidateBase = join(repoRoot, '.agent', 'repair-builds');
const dist = candidateId ? join(candidateBase, candidateId, 'dist') : join(root, 'dist');
function prepareCandidateDirectory() {
  // Do not reuse any existing candidate or follow linked output ancestors.
  for (const directory of [repoRoot, join(repoRoot, '.agent'), candidateBase]) {
    try {
      mkdirSync(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = lstatSync(directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      realpathSync(directory).toLowerCase() !== directory.toLowerCase()
    )
      throw new Error('Unsafe candidate output directory.');
  }
  mkdirSync(join(candidateBase, candidateId));
  mkdirSync(dist);
}
const isProd = process.env.NODE_ENV === 'production';

function sha256File(filePath) {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  return new Promise((resolve, reject) => {
    stream.on('data', (data) => hash.update(data));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function generateManifest() {
  if (!isProd && !candidateId) return;
  try {
    let commitSha = 'unavailable';
    try {
      commitSha = execSync('git rev-parse HEAD', {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch (error) {
      if (!candidateId) throw error;
    }
    const shortSha = commitSha.substring(0, 7);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const version = pkg.version;

    const files = readdirSync(dist, { recursive: true });
    const entries = {};

    for (const file of files) {
      const fullPath = join(dist, file);
      const stat = await import('node:fs/promises').then((fs) => fs.stat(fullPath));
      if (stat.isDirectory()) continue;
      const sha256 = await sha256File(fullPath);
      entries[file.replaceAll('\\', '/')] = { size: stat.size, sha256 };
    }

    const manifest = {
      ...(candidateId
        ? { candidateId, provenance: 'trusted-current-source', deploymentAuthorized: false }
        : {}),
      commit: commitSha,
      shortCommit: shortSha,
      version,
      platform: process.platform,
      arch: process.arch,
      nodeEnv: process.env.NODE_ENV,
      builtAt: new Date().toISOString(),
      files: entries,
    };

    await import('node:fs/promises').then((fs) =>
      fs.writeFile(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8'),
    );
    console.log(
      `Manifest generated: ${shortSha}, ${version}, ${Object.keys(entries).length} files`,
    );
  } catch (err) {
    if (candidateId) throw err;
    console.warn(`Manifest generation failed: ${err}`);
  }
}

async function main() {
  console.log('Building Standalone Native Desktop HUD (Electron)...');
  const startedAt = Date.now();

  if (candidateId) prepareCandidateDirectory();
  else {
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist, { recursive: true });
  }

  const commonOptions = {
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron', 'ws', 'electron-updater', 'koffi'],
    logLevel: 'warning',
    sourcemap: isProd ? 'external' : false,
    minify: isProd,
  };

  // 1. Bundle Electron Main Process
  await build({
    ...commonOptions,
    entryPoints: [join(root, 'src', 'main', 'index.ts')],
    outfile: join(dist, 'main.cjs'),
  });

  // Vendor the exact pinned offline detector, including its license. Keep ESM and WASM adjacent.
  const vadSource = dirname(createRequire(import.meta.url).resolve('@echogarden/fvad-wasm'));
  const vadDir = join(dist, 'voice-vad');
  mkdirSync(vadDir);
  cpSync(join(vadSource, 'fvad.js'), join(vadDir, 'fvad.mjs'));
  cpSync(join(vadSource, 'fvad.wasm'), join(vadDir, 'fvad.wasm'));
  cpSync(join(vadSource, 'LICENSE'), join(vadDir, 'LICENSE'));

  // 2. Bundle Preload Script
  await build({
    ...commonOptions,
    entryPoints: [join(root, 'src', 'main', 'preload.ts')],
    outfile: join(dist, 'preload.cjs'),
    external: ['electron'],
  });

  // 3. Bundle React Renderer
  await build({
    bundle: true,
    platform: 'browser',
    target: 'chrome120',
    format: 'esm',
    logLevel: 'warning',
    sourcemap: isProd ? 'external' : false,
    minify: isProd,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    entryPoints: [join(root, 'src', 'renderer', 'main.tsx')],
    outfile: join(dist, 'renderer.js'),
  });

  // 4. Bundle mic capture AudioWorklet (separate file: CSP forbids blob: worklets)
  await build({
    bundle: true,
    platform: 'browser',
    target: 'chrome120',
    format: 'iife',
    logLevel: 'warning',
    sourcemap: isProd ? 'external' : false,
    minify: isProd,
    entryPoints: [join(root, 'src', 'renderer', 'capture-worklet.ts')],
    outfile: join(dist, 'capture-worklet.js'),
  });

  // 5. Copy HTML & CSS assets
  cpSync(join(root, 'src', 'renderer', 'index.html'), join(dist, 'index.html'));
  cpSync(join(root, 'src', 'renderer', 'styles'), join(dist, 'styles'), { recursive: true });
  cpSync(
    join(root, '..', '..', 'IGRIS_advanced console.html'),
    join(dist, 'advanced-console.html'),
  );

  // Native compositor assembly must be present in Windows desktop builds.
  // Synthetic build fixtures intentionally have no real native project.
  if (process.platform === 'win32') {
    const project = join(root, 'native', 'glass', 'Gematron.NativeGlass.csproj');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (existsSync(project)) {
      const output = join(dist, 'native-glass');
      const result = spawnSync(
        'dotnet',
        [
          'build',
          project,
          '-c',
          'Release',
          '--output',
          output,
          '--nologo',
          '--ignore-failed-sources',
          '--disable-build-servers',
        ],
        { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 120000 },
      );
      if (result.error || result.status !== 0)
        throw new Error('Native glass build failed: ' + (result.error?.message ?? result.status));
      for (const file of [
        'Gematron.NativeGlass.dll',
        'Gematron.NativeGlass.runtimeconfig.json',
        'Gematron.NativeGlass.deps.json',
        'Microsoft.Windows.SDK.NET.dll',
        'WinRT.Runtime.dll',
      ]) {
        if (!existsSync(join(output, file)))
          throw new Error('Native glass artifact missing: ' + file);
      }
    } else if (pkg.name === '@gbl/desktop-hud') {
      throw new Error('Native compositor project missing.');
    }
  }

  // Isolated native accessibility helper: compile directly to the candidate, never overwrite the running helper.
  if (process.platform === 'win32') {
    const source = join(repoRoot, 'scripts', 'Win32Input.cs');
    if (existsSync(source)) {
      const nativeDir = join(dist, 'semantic-native');
      mkdirSync(nativeDir);
      const exe = join(nativeDir, 'Win32Input.exe');
      const literal = (v) => "'" + v.replaceAll("'", "''") + "'";
      const command =
        "$ErrorActionPreference='Stop'; Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Runtime.Serialization,System.Xml,WindowsBase,UIAutomationClient,UIAutomationTypes -Path " +
        literal(source) +
        ' -OutputAssembly ' +
        literal(exe) +
        ' -OutputType ConsoleApplication';
      const compiled = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 120000,
      });
      if (compiled.error || compiled.status !== 0 || !existsSync(exe))
        throw new Error('Native semantic accessibility helper compilation failed');
    }
  }

  // 6. Generate release manifest (production only)
  await generateManifest();

  console.log(
    `Desktop HUD built successfully in ${((Date.now() - startedAt) / 1000).toFixed(2)}s.`,
  );
}

main().catch((err) => {
  console.error('Desktop HUD build failed:', err);
  process.exit(1);
});
