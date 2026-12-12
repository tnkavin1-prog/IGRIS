// Trusted driver. Candidate bytes arrive through stdin; no writable host mount,
// project root, credentials, arbitrary commands, or model-authored tests.
import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import ts from '/compiler/typescript.js';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const checks = Object.freeze({
  'apps/desktop-hud/src/main/display-mode.ts': [
    "['orb','bar','console','full',null,undefined].every(v => exports.resolveInitialDisplayMode(v) === 'full')",
    "exports.isHudDisplayMode('orb') && !exports.isHudDisplayMode('invalid')",
    '(() => { const p = exports.clampRectIntoArea({x:-300,y:-100,width:400,height:600},{x:0,y:0,width:1920,height:1040},40); return p.x===40 && p.y===40; })()',
    'exports.isRectVisible({x:1800,y:100,width:420,height:62},{x:0,y:0,width:1920,height:1040}) && !exports.isRectFullyVisible({x:1800,y:100,width:420,height:62},{x:0,y:0,width:1920,height:1040})',
  ],
  'apps/desktop-hud/src/main/frame-coords.ts': [
    '(() => { const m = new exports.FrameCoordinateMapper(() => 1000); const p = m.toPhysical(100,200); return p.x===100 && p.y===200 && !p.scaled; })()',
    '(() => { const m = new exports.FrameCoordinateMapper(() => 1000); m.recordFrame({imageWidth:1024,imageHeight:576,displayBounds:{x:0,y:0,width:2400,height:1350}}); const p=m.toPhysical(512,288); return p.x===1200 && p.y===675 && p.scaled; })()',
    '(() => { const m = new exports.FrameCoordinateMapper(() => 1000); m.recordFrame({imageWidth:1024,imageHeight:576,displayBounds:{x:1920,y:0,width:2560,height:1440}}); const p=m.toPhysical(512,288); return p.x===3200 && p.y===720 && p.scaled; })()',
    '(() => { let now=1000; const m = new exports.FrameCoordinateMapper(() => now); m.recordFrame({imageWidth:1024,imageHeight:576,displayBounds:{x:0,y:0,width:2400,height:1350}}); now+=60000; return m.getFrame()===null && !m.toPhysical(512,288).scaled; })()',
  ],
});

function isolated() {
  const interfaces = fs
    .readFileSync('/proc/net/dev', 'utf8')
    .split('\n')
    .filter((line) => line.includes(':'))
    .map((line) => line.split(':')[0].trim());
  const caps = fs.readFileSync('/proc/self/status', 'utf8').match(/^CapEff:\s*([0-9a-f]+)$/m);
  return (
    process.platform === 'linux' &&
    interfaces.length === 1 &&
    interfaces[0] === 'lo' &&
    caps &&
    /^0+$/.test(caps[1]) &&
    !process.env.WSL_INTEROP &&
    !process.env.DISPLAY &&
    ['/mnt', '/home', '/run/WSL', '/init', '/dev/dxg'].every((p) => !fs.existsSync(p))
  );
}

function compile(source, file) {
  const result = ts.transpileModule(source, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      isolatedModules: true,
    },
  });
  if ((result.diagnostics || []).some((d) => d.category === ts.DiagnosticCategory.Error))
    return null;
  return result.outputText;
}

function runTrustedChecks(compiled, tests) {
  if (!compiled) return false;
  try {
    // The OS sandbox is the isolation boundary. VM is additional defense,
    // not a replacement for the OS boundary. No host references are injected.
    const context = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
    });
    new vm.Script('var exports = Object.create(null);').runInContext(context, { timeout: 500 });
    new vm.Script(compiled).runInContext(context, { timeout: 1000 });
    return tests.every(
      (test) => new vm.Script(test).runInContext(context, { timeout: 500 }) === true,
    );
  } catch {
    return false;
  }
}

function main() {
  if (!isolated()) throw new Error('Isolation boundary probe failed.');
  const raw = fs.readFileSync(0, 'utf8');
  if (Buffer.byteLength(raw, 'utf8') > 1024 * 1024) throw new Error('Input exceeds budget.');
  const input = JSON.parse(raw);
  if (
    typeof input.file !== 'string' ||
    !/^apps\/desktop-hud\/src\/(?:main|renderer)\/[A-Za-z0-9_./-]+\.(?:ts|tsx)$/.test(input.file) ||
    input.file.includes('..') ||
    typeof input.original !== 'string' ||
    typeof input.candidate !== 'string' ||
    Buffer.byteLength(input.original) > 64 * 1024 ||
    Buffer.byteLength(input.candidate) > 72 * 1024 ||
    hash(input.original) !== input.originalSha256 ||
    hash(input.candidate) !== input.candidateSha256
  ) {
    throw new Error('Invalid source validation input.');
  }
  const original = compile(input.original, input.file);
  const candidate = compile(input.candidate, input.file);
  const tests = Object.hasOwn(checks, input.file) ? checks[input.file] : [];
  const report = {
    isolation: true,
    originalSha256: hash(input.original),
    candidateSha256: hash(input.candidate),
    syntaxPassed: candidate !== null,
    baselineFailed: tests.length > 0 && original !== null && !runTrustedChecks(original, tests),
    candidatePassed: tests.length > 0 && runTrustedChecks(candidate, tests),
    checks: tests.length,
  };
  process.stdout.write(JSON.stringify(report));
}
try {
  main();
} catch {
  process.exitCode = 1;
}
