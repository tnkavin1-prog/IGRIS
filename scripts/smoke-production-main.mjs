// Operator-only local acceptance of the actual candidate main/preload/renderer.
// No fixture IPC, no production profile, no cloud generation.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { verifyNativeRepairBuild } from './verify-native-repair-build.mjs';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [id, digest] = process.argv.slice(2);
if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/.test(id || '') || process.argv.length !== 4)
  throw new Error('Candidate ID and digest required.');
const dist = join(repo, '.agent', 'repair-builds', id, 'dist');
const evidence = verifyNativeRepairBuild(dist, digest);
const scratch = join(repo, 'temp', 'production-main-smoke');
mkdirSync(scratch, { recursive: true });
const root = mkdtempSync(join(scratch, 'profile-'));
Object.assign(process.env, {
  GEMATRON_ROOT: repo,
  GEMATRON_DATA_DIR: root,
  GEMATRON_CONTROL_PORT: '0',
  GEMATRON_CDP_PORT: '49399',
  GEMATRON_REGISTER_PROTOCOLS: 'false',
  GEMATRON_GLOBAL_SHORTCUTS: 'false',
  GEMATRON_CHECK_UPDATES: 'false',
  GEMATRON_AUTOLAUNCH_CHROME: '0',
  GEMINI_API_KEY: '[REDACTED]',
  IGRIS_GOOGLE_BILLING_READ_TOKEN: '',
});
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 15000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    try {
      const result = await fn();
      if (result) return result;
    } catch {}
    await delay(100);
  }
  throw new Error('Acceptance condition timed out');
}
const crossApp = process.env.IGRIS_SMOKE_CROSS_APP === '1';
const semantic = process.env.IGRIS_SMOKE_SEMANTIC === '1';
let chrome, fixture, chromePort, browserSocket;
async function openOwnedChrome() {
  fixture = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><title>IGRIS Local Acceptance</title><h1>Verified browser fixture</h1><button id="verify" onclick="document.querySelector(\'#receipt\').textContent=\'Acceptance total 42\'">Reveal receipt</button><p id="receipt">Not verified</p>',
    );
  });
  await new Promise((resolve, reject) => {
    fixture.once('error', reject);
    fixture.listen(0, '127.0.0.1', resolve);
  });
  const fixtureUrl = 'http://127.0.0.1:' + fixture.address().port + '/';
  const browserProfile = join(root, 'chrome-acceptance');
  mkdirSync(browserProfile, { recursive: true });
  chrome = spawn(
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    [
      '--user-data-dir=' + browserProfile,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--force-renderer-accessibility',
      fixtureUrl,
    ],
    { stdio: 'ignore', windowsHide: false },
  );
  const portFile = join(browserProfile, 'DevToolsActivePort');
  chromePort = await until(() => {
    if (chrome.exitCode !== null) throw new Error('Owned Chrome exited');
    if (!existsSync(portFile)) return false;
    const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
    return Number.isInteger(port) && port > 1024 ? port : false;
  }, 20000);
  const version = await (await fetch('http://127.0.0.1:' + chromePort + '/json/version')).json();
  browserSocket = version.webSocketDebuggerUrl;
  const tab = await until(async () => {
    const tabs = await (await fetch('http://127.0.0.1:' + chromePort + '/json/list')).json();
    return tabs.find((t) => t.type === 'page' && t.url === fixtureUrl);
  }, 15000);
  process.env.GEMATRON_CDP_PORT = String(chromePort);
  return { tabId: tab.id, fixtureUrl };
}
async function closeOwnedChrome() {
  if (browserSocket) {
    await new Promise((resolve) => {
      const ws = new WebSocket(browserSocket);
      const timer = setTimeout(() => {
        ws.terminate();
        resolve();
      }, 1500);
      ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
      ws.on('error', () => {});
      ws.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (chrome && chrome.exitCode === null) chrome.kill();
  fixture?.close();
}
const deadline = setTimeout(
  () => {
    console.error('Production main smoke deadline');
    void closeOwnedChrome().finally(() => app.exit(1));
  },
  crossApp || semantic ? 120000 : 60000,
);
async function main() {
  const browser = crossApp || semantic ? await openOwnedChrome() : null;
  createRequire(import.meta.url)(join(dist, 'main.cjs'));
  const win = await until(() =>
    BrowserWindow.getAllWindows().find(
      (w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/index.html'),
    ),
  );
  const js = (code) => win.webContents.executeJavaScript(code);
  await until(() => js("Boolean(window.geminiHUD?.gemini && document.querySelector('#orb'))"));
  const startup = join(root, 'logs', 'hud-startup.log');
  await until(
    () =>
      existsSync(startup) &&
      readFileSync(startup, 'utf8').includes('app.whenReady completed successfully'),
  );
  const config = await js(
    "(async()=>{const s=await window.geminiHUD.gemini.getSettings();return {credentialHidden:!s.apiKey,settingsReceived:typeof s.modelId==='string'};})()",
  );
  if (!config.credentialHidden || !config.settingsReceived) throw new Error('Settings IPC failed');
  if (id.includes('google-oauth')) {
    const billing = await js('window.geminiHUD.gemini.billingStatus()');
    if (
      billing.configured !== false ||
      billing.strict !== true ||
      typeof billing.planner !== 'string'
    )
      throw new Error('Billing status IPC failed');
    await js("document.querySelector('#wcSettings').click()");
    await until(() =>
      js("Boolean(document.querySelector('#settingsOverlay.open #setAuthorizeGoogle'))"),
    );
    if (await js("Boolean(document.querySelector('#setForgetGoogle'))"))
      throw new Error('Unconfigured Google grant shown as configured');
    await js("document.querySelector('#settingsOverlay').click()");
    console.log(
      'GOOGLE_OAUTH_NATIVE_SMOKE ' +
        JSON.stringify({
          settingsButton: true,
          statusIpc: true,
          configured: false,
          strict: true,
          realGoogleCalls: 0,
        }),
    );
  }
  const initial = await js('window.geminiHUD.gemini.getConversationState()');
  const guard = await js('window.geminiHUD.gemini.connect()');
  if (guard !== false) throw new Error('Unverified billing allowed Live connection');
  const disconnected = await js('window.geminiHUD.gemini.getAudioStreamId()');
  if (disconnected !== null) throw new Error('Unexpected audio stream');
  await js('window.geminiHUD.gemini.disconnect()');
  const sent = await js("window.geminiHUD.gemini.sendText('Show me an interactive 3D cylinder')");
  if (!sent) throw new Error('Offline local 3D dispatch rejected');
  await until(() => js("Boolean(document.querySelector('.ob-scene3d button'))"));
  const state = await js('window.geminiHUD.gemini.getConversationState()');
  if (!state.messages.some((m) => m.scene3d?.objects?.some((o) => o.kind === 'cylinder')))
    throw new Error('No authoritative scene');
  await js("document.querySelector('.ob-scene3d button').click()");
  await until(() =>
    js(
      "document.querySelector('.ob-scene3d')?.dataset.state==='ready' && Number(document.querySelector('.ob-scene3d-stage')?.dataset.triangles)>0",
    ),
  );
  const triangles = await js(
    "Number(document.querySelector('.ob-scene3d-stage').dataset.triangles)",
  );
  await js("document.querySelector('.ob-scene3d-header button').click()");
  await until(() => js("!document.querySelector('.ob-scene3d canvas')"));
  const reset = await js('window.geminiHUD.gemini.resetConversation()');
  if (!reset) throw new Error('Session reset rejected');
  const end = await js('window.geminiHUD.gemini.getConversationState()');
  if (end.sessionId === initial.sessionId || end.messages.length !== 0)
    throw new Error('Session reset invalid');
  const logs = readFileSync(startup, 'utf8');
  if (!logs.includes('runtime-provenance') || !logs.includes('45.7.0'))
    throw new Error('Runtime provenance missing');
  if (!logs.includes('WebRTC local voice detector ready'))
    throw new Error('Local WebRTC voice detector failed to initialize');
  if (browser && crossApp) {
    const service = globalThis.__geminiLiveService;
    if (!service?.workflow) throw new Error('Actual workflow engine unavailable');
    const runTask = async (goal, steps) => {
      const task = service.workflow.createTask(goal, steps);
      await service.workflow.startTask(task.id);
      const finished = await until(() => {
        const t = service.workflow.getCurrentTask();
        return t?.id === task.id && ['completed', 'partial', 'failed'].includes(t.status)
          ? t
          : false;
      }, 50000);
      if (finished.status !== 'completed')
        throw new Error(
          'Real workflow failed: ' + finished.steps.map((s) => s.error || s.status).join('; '),
        );
      return finished;
    };
    const { tabId, fixtureUrl } = browser;
    const result = await runTask('Local acceptance: read and verify owned browser fixture', [
      {
        description: 'Verify exact browser target',
        actionType: 'verify_condition',
        params: { kind: 'browser_url_equals', tabId, expected: fixtureUrl },
      },
      {
        description: 'Reveal local fixture receipt',
        actionType: 'browser_click',
        params: { selector: '#verify', tabId },
      },
      {
        description: 'Verify observed receipt',
        actionType: 'verify_condition',
        params: { kind: 'browser_text_contains', tabId, expected: 'Acceptance total 42' },
      },
      { description: 'Read verified browser page', actionType: 'browser_read', params: { tabId } },
    ]);
    const page = result.steps[3].result;
    if (!page?.text?.includes('Acceptance total 42') || page.url !== fixtureUrl)
      throw new Error('Browser data mismatch');
    // Never quit an already open user PowerPoint session.
    const occupied = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "if(Get-Process POWERPNT -ErrorAction SilentlyContinue){'busy'}else{'idle'}",
      ],
      { encoding: 'utf8' },
    ).trim();
    if (occupied !== 'idle')
      throw new Error('PowerPoint is already in use; no Office mutation attempted.');
    const ppt = join(root, 'browser-receipt.pptx');
    const deck = await runTask('Local acceptance: create presentation from verified Chrome data', [
      {
        description: 'Create and reopen PowerPoint',
        actionType: 'execute_skill',
        params: {
          skillId: 'office',
          action: 'createPowerPoint',
          params: {
            filePath: ppt,
            slides: [
              {
                title: page.title,
                bullets: [page.text.match(/Acceptance total [0-9]+/)?.[0] || ''],
              },
            ],
          },
        },
      },
    ]);
    const receipt = deck.steps[0].result?.data;
    if (receipt?.verified !== true || receipt?.reopened !== true || !existsSync(ppt))
      throw new Error('PowerPoint postcondition missing');
    console.log(
      'CROSS_APP_SMOKE ' +
        JSON.stringify({
          actualChrome: true,
          isolatedProfile: true,
          browserReadVerified: true,
          clickPostcondition: true,
          officeCreated: true,
          officeReopened: true,
          slideCount: receipt.slidesCount,
          modelDriven: false,
          artifact: ppt,
        }),
    );
  }
  if (semantic) {
    const service = globalThis.__geminiLiveService;
    if (!service?.semanticDesktop || !browser) throw new Error('Semantic controller unavailable');
    const cdp = service.cdpClient;
    const { tabId, fixtureUrl } = browser;
    // Only mutate a local owned fixture, never the user's Chrome profile or Google documents.
    await cdp.evaluate(
      "document.title='IGRIS Semantic Fixture'; document.body.innerHTML='<label for=title>Document title</label><input id=title value=\"Copy English\"><button id=reveal>Reveal receipt</button><p id=receipt>Not verified</p>'; document.querySelector('#reveal').onclick=()=>document.querySelector('#receipt').textContent='Acceptance total 42';",
      tabId,
    );
    const win = await until(async () => {
      const list = await service.apps.listRunningWindows();
      const matches = list.filter(
        (w) =>
          w.processName.toLowerCase() === 'chrome' &&
          w.title === 'IGRIS Semantic Fixture - Google Chrome',
      );
      return matches.length === 1 ? matches[0] : null;
    });
    const start = performance.now();
    const ui = await service.semanticDesktop.setField({
      windowTitle: win.title,
      controlName: 'Document title',
      oldValue: 'Copy English',
      newValue: 'English',
    });
    const nativeMs = Math.round(performance.now() - start);
    if (!ui.success || !ui.verified)
      throw new Error('Native semantic field: ' + JSON.stringify(ui));
    const state = await cdp.evaluate(
      "({title:document.querySelector('#title').value,url:location.href})",
      tabId,
    );
    if (state.title !== 'English' || state.url !== fixtureUrl)
      throw new Error('Native field postcondition failed');
    const invalid = await service.semanticDesktop.setField({
      windowTitle: win.title,
      controlName: 'Address and search bar',
      oldValue: fixtureUrl,
      newValue: 'should-not-navigate',
    });
    if (invalid.success || (await cdp.evaluate('location.href', tabId)) !== fixtureUrl)
      throw new Error('Omnibox guard failed');
    const inspected = await cdp.readPage(tabId);
    if (
      inspected.tabId !== tabId ||
      !inspected.controls.some((c) => c.selector === '#reveal' && c.oldValue === 'Reveal receipt')
    )
      throw new Error('Control inspection failed');
    await cdp.evaluate(
      "window.received=[];document.querySelector('#reveal').onclick=e=>{window.received.push(e.isTrusted);setTimeout(()=>document.querySelector('#receipt').textContent='Acceptance total 42',175)}",
      tabId,
    );
    const gesture = await service.semanticDesktop.chromePagePointer({
      window_title: win.title,
      action: 'click',
      name: 'Reveal receipt',
    });
    if (!gesture.success) throw new Error('Pointer failed: ' + JSON.stringify(gesture));
    await until(
      () =>
        cdp.evaluate(
          "window.received.length===1 && window.received[0] && document.querySelector('#receipt').textContent==='Acceptance total 42'",
          tabId,
        ),
      3000,
    );
    console.log('NATIVE_POINTER_OK visible-label trusted-click and delayed receipt');
    await cdp.evaluate(
      "document.querySelector('#receipt').textContent='Not verified';window.received=[]",
      tabId,
    );
    await cdp.evaluate(
      "document.body.insertAdjacentHTML('beforeend','<div><button id=marble style=margin:30px>Marble</button><button id=basket style=margin:30px>Basket</button></div>');window.dragEvidence=[];for(const type of ['pointerdown','pointerup'])document.addEventListener(type,event=>window.dragEvidence.push([type,event.target.id,event.isTrusted]))",
      tabId,
    );
    const drag = await service.semanticDesktop.chromePagePointer({
      window_title: win.title,
      action: 'drag',
      name: 'Marble',
      destination: 'Basket',
    });
    const evidence = await cdp.evaluate('window.dragEvidence', tabId);
    if (
      !drag.success ||
      JSON.stringify(evidence) !==
        JSON.stringify([
          ['pointerdown', 'marble', true],
          ['pointerup', 'basket', true],
        ])
    )
      throw new Error('Drag endpoints failed: ' + JSON.stringify([drag, evidence]));
    console.log('NATIVE_DRAG_OK trusted press and release on named endpoints');
    await cdp.evaluate(
      "document.querySelector('#reveal').onclick=()=>{setTimeout(()=>document.querySelector('#receipt').innerHTML='<button>Confirmed change</button>',180)}",
      tabId,
    );
    const invoked = await service.semanticDesktop.invoke({
      windowTitle: win.title,
      controlName: 'Reveal receipt',
      expectedWindowTitle: win.title,
      expectedControlName: 'Confirmed change',
    });
    if (!invoked.verified) throw new Error('Invoke failed: ' + JSON.stringify(invoked));
    console.log('NATIVE_INVOKE_OK delayed named control observed');
    await cdp.evaluate(
      "document.querySelector('#receipt').textContent='Pending';window.received=[];document.querySelector('#reveal').onclick=e=>{window.received.push(e.isTrusted);setTimeout(()=>document.querySelector('#receipt').textContent='Acceptance total 42',175)}",
      tabId,
    );
    const responses = [];
    service.socket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (raw) => responses.push(JSON.parse(raw)),
      close: () => {},
    };
    await service.handleServerMessage(JSON.stringify({ setupComplete: {} }));
    service.sendText('Reveal fixture receipt');
    const t = performance.now();
    await service.handleToolCalls([
      {
        id: 'semantic-fixture',
        name: 'browser_semantic_action',
        args: {
          tabId,
          url: fixtureUrl,
          selector: '#reveal',
          action: 'click',
          oldValue: 'Reveal receipt',
          postSelector: '#receipt',
          postValue: 'Acceptance total 42',
        },
      },
    ]);
    const browserMs = Math.round(performance.now() - t);
    const reply = responses
      .flatMap((r) => r.toolResponse?.functionResponses ?? [])
      .find((r) => r.id === 'semantic-fixture')?.response?.result;
    if ((await cdp.evaluate('window.received.length', tabId)) !== 1)
      throw new Error('Incorrect DOM dispatch count');
    if (!reply?.verified || !reply?.success)
      throw new Error('Browser semantic receipt: ' + JSON.stringify(reply));
    await service.handleToolCalls([
      { id: 'raw-click', name: 'computer_use_click', args: { x: 1, y: 1 } },
      { id: 'raw-type', name: 'computer_use_type', args: { text: 'never-type' } },
    ]);
    for (const id of ['raw-click', 'raw-type']) {
      const reply = responses
        .flatMap((r) => r.toolResponse?.functionResponses ?? [])
        .find((r) => r.id === id)?.response?.result;
      if (reply?.success !== false || reply?.verified !== false)
        throw new Error('Raw mutation was not blocked');
    }
    if ((await cdp.evaluate('location.href', tabId)) !== fixtureUrl)
      throw new Error('Fixture navigated away');
    service.disconnect();
    await service.stoppingOperations;
    await delay(150);
    console.log(
      'SEMANTIC_CONTROL_SMOKE ' +
        JSON.stringify({
          actualChrome: true,
          actualNativeUIA: true,
          actualCompiledMain: true,
          nativeFieldVerified: true,
          browserDOMPostcondition: true,
          omniboxExcluded: true,
          rawCoordinateAndTypeBlocked: true,
          nativeMs,
          browserMs,
          realGoogleDocs: false,
          cloudCalls: 0,
        }),
    );
  }
  if (process.env.IGRIS_SMOKE_VOICE_FIXTURE === '1') {
    // The only speech input here is a local Windows TTS fixture, not a user's recording.
    const gate = globalThis.__geminiLiveService?.speechInputGate;
    if (!gate?.classifier) throw new Error('Actual compiled main has no local speech classifier');
    const wav = readFileSync(join(repo, 'temp', 'voice-repair-fixture.wav'));
    let pcm = null,
      format = false;
    for (let i = 12; i + 8 <= wav.length;) {
      const name = wav.toString('ascii', i, i + 4),
        n = wav.readUInt32LE(i + 4),
        start = i + 8;
      if (start + n > wav.length) throw new Error('Invalid TTS WAV');
      if (name === 'fmt ')
        format =
          wav.readUInt16LE(start) === 1 &&
          wav.readUInt16LE(start + 2) === 1 &&
          wav.readUInt32LE(start + 4) === 16000 &&
          wav.readUInt16LE(start + 14) === 16;
      if (name === 'data') pcm = wav.subarray(start, start + n);
      i = start + n + (n % 2);
    }
    if (!pcm || !format) throw new Error('Unexpected local TTS format');
    const silence = new Float32Array(1000);
    const pulse = new Float32Array(1000);
    pulse[500] = 0.9;
    gate.reset();
    let output = [];
    for (let i = 0; i < 40; i++) output.push(...gate.process(i === 7 ? pulse : silence));
    if (output.some((f) => f.some((v) => v !== 0)))
      throw new Error('Noise-only fixture was forwarded');
    gate.reset();
    output = [];
    const input = [];
    for (let i = 0; i + 1 < pcm.length; i += 2000) {
      const frame = new Float32Array(1000);
      for (let j = 0; j < 1000 && i + j * 2 + 1 < pcm.length; j++)
        frame[j] = pcm.readInt16LE(i + j * 2) / 32768;
      input.push(frame);
      output.push(...gate.process(frame));
    }
    for (let i = 0; i < 5; i++) output.push(...gate.process(silence));
    const speechEnergy = (f) => f.reduce((sum, v) => sum + v * v, 0) / f.length > 0.000025;
    const active = input.filter(speechEnergy).length;
    const retained = output.filter(speechEnergy).length;
    const ratio = retained / active;
    if (active < 10 || ratio < 0.85)
      throw new Error('Local TTS speech preservation below target: ' + ratio);
    gate.reset();
    console.log(
      'VOICE_GATE_SMOKE ' +
        JSON.stringify({
          actualWebRtcVad: true,
          noiseOnlySuppressed: true,
          localTts: true,
          language: 'en-US',
          energeticInputFrames: active,
          energeticRetainedFrames: retained,
          preservationPct: Math.round(ratio * 10000) / 100,
          liveRecognitionMeasured: false,
        }),
    );
  }
  if (process.env.IGRIS_SMOKE_TURN_GUARD === '1') {
    const service = globalThis.__geminiLiveService;
    if (!service?.requireLocalVoiceAdmission)
      throw new Error('Actual main has no local speech admission');
    const sent = [];
    const socket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (raw) => sent.push(JSON.parse(raw)),
      close: () => {},
    };
    service.socket = socket;
    await service.handleServerMessage(JSON.stringify({ setupComplete: {} }));
    // The renderer may start a capture request on setup; send only controlled silent PCM in this harness.
    const streamId = service.getAudioStreamId(),
      base = Date.now();
    const quiet = Buffer.alloc(2000);
    for (let i = 0; i < 16; i++) {
      if (
        !service.sendSequencedAudioChunk(quiet.toString('base64'), {
          streamId,
          sequence: i,
          sampleOffset: i * 1000,
          sampleCount: 1000,
          capturedAtMs: base,
          speaking: false,
        })
      )
        throw new Error('Silent fixture admission failed');
    }
    if (sent.some((x) => x.realtimeInput?.audio))
      throw new Error('Unconfirmed idle audio reached transport');
    await service.handleServerMessage(
      JSON.stringify({
        serverContent: {
          inputTranscription: { text: 'Sí.' },
          outputTranscription: { text: 'Please speak English.' },
          turnComplete: true,
        },
      }),
    );
    if (service.getConversationSnapshot().some((m) => m.kind === 'user' || m.kind === 'assistant'))
      throw new Error('Phantom conversation was published');
    if (!service.sendText('Explain the Constitution'))
      throw new Error('Explicit text was not admitted');
    await service.handleServerMessage(
      JSON.stringify({
        serverContent: { outputTranscription: { text: 'Fixture answer.' }, turnComplete: true },
      }),
    );
    const messages = service
      .getConversationSnapshot()
      .filter((m) => m.kind === 'user' || m.kind === 'assistant');
    if (
      messages.length !== 2 ||
      messages[0].text !== 'Explain the Constitution' ||
      messages[1].text !== 'Fixture answer.'
    )
      throw new Error('Explicit text response was not preserved');
    service.disconnect();
    await service.stoppingOperations;
    await delay(150);
    console.log(
      'TURN_GUARD_SMOKE ' +
        JSON.stringify({
          actualCompiledMain: true,
          actualLocalVad: true,
          controlledSilentFrames: 16,
          idleAudioTransmitted: 0,
          unsolicitedTranscriptPublished: false,
          explicitTypedTurnAccepted: true,
          simulatedProvider: true,
          cloudCalls: 0,
        }),
    );
  }
  if (process.env.IGRIS_SMOKE_INDEPENDENT_CAPTION === '1') {
    const service = globalThis.__geminiLiveService;
    if (!service?.captionTranscriber)
      throw new Error('Production independent captions are not enabled');
    await service.resetConversation();
    let calls = 0,
      received = 0,
      resolveCaption;
    service.captionTranscriber = (pcm, _signal) => {
      calls++;
      received = pcm.length;
      return new Promise((resolve) => {
        resolveCaption = resolve;
      });
    };
    const sent = [];
    service.socket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (raw) => sent.push(JSON.parse(raw)),
      close: () => {},
    };
    await service.handleServerMessage(JSON.stringify({ setupComplete: {} }));
    const streamId = service.getAudioStreamId(),
      base = Date.now(),
      wav = readFileSync(join(repo, 'temp', 'voice-repair-fixture.wav'));
    let pcm = null;
    for (let i = 12; i + 8 <= wav.length;) {
      const n = wav.readUInt32LE(i + 4),
        start = i + 8;
      if (start + n > wav.length) throw new Error('Invalid fixture');
      if (wav.toString('ascii', i, i + 4) === 'data') pcm = wav.subarray(start, start + n);
      i = start + n + (n % 2);
    }
    if (!pcm) throw new Error('Missing fixture PCM');
    for (let n = 0; n < Math.ceil(pcm.length / 2000) + 5; n++) {
      const frame = Buffer.alloc(2000);
      if (n * 2000 < pcm.length) pcm.copy(frame, 0, n * 2000, Math.min(pcm.length, (n + 1) * 2000));
      if (
        !service.sendSequencedAudioChunk(frame.toString('base64'), {
          streamId,
          sequence: n,
          sampleOffset: n * 1000,
          sampleCount: 1000,
          capturedAtMs: base,
          speaking: true,
        })
      )
        throw new Error('Speech fixture rejected');
    }
    await service.handleServerMessage(
      JSON.stringify({ serverContent: { inputTranscription: { text: '¿Me oyes?' } } }),
    );
    if (
      service
        .getConversationSnapshot()
        .filter((m) => m.kind === 'user')
        .map((m) => m.captionState)
        .join(',') !== 'pending'
    )
      throw new Error('Caption was not pending');
    await service.handleServerMessage(
      JSON.stringify({
        serverContent: { outputTranscription: { text: 'Fixture answer.' }, turnComplete: true },
      }),
    );
    const sentBytes = sent
      .filter((x) => x.realtimeInput?.audio)
      .reduce((n, x) => n + Buffer.from(x.realtimeInput.audio.data, 'base64').length, 0);
    if (calls !== 1 || received !== sentBytes || received < 32000)
      throw new Error('Independent caption audio did not match Live transport');
    const expected =
      'Please explain the entire question before giving me the answer. The cylinder radius is seven and its height is twelve.';
    resolveCaption(expected);
    await until(() =>
      js(
        "(async()=>{const s=await window.geminiHUD.gemini.getConversationState();return s.messages.filter(m=>m.kind==='user').length===1&&s.messages.some(m=>m.captionState==='complete'&&m.text=== " +
          JSON.stringify(expected) +
          ');})()',
      ),
    );
    if (service.getConversationSnapshot().some((m) => m.text?.includes('¿Me oyes?')))
      throw new Error('Translated provider caption leaked');
    service.disconnect();
    await service.stoppingOperations;
    await delay(150);
    console.log(
      'INDEPENDENT_CAPTION_SMOKE ' +
        JSON.stringify({
          actualCompiledMain: true,
          actualLocalVad: true,
          simulatedCaptionProvider: true,
          captionRequests: calls,
          originalPcmBytes: received,
          translatedCaptionSuppressed: true,
          singleReplacement: true,
          cloudCalls: 0,
        }),
    );
  }
  console.log(
    'PRODUCTION_MAIN_SMOKE ' +
      JSON.stringify({
        candidateId: evidence.candidateId,
        electron: process.versions.electron,
        actualMain: true,
        isolatedDataRoot: root,
        settingsRedacted: true,
        billingGateBlocked: true,
        localVoiceDetectorReady: true,
        offlineScene: true,
        triangles,
        sessionReset: true,
        cloudGenerationCalls: 0,
      }),
  );
  clearTimeout(deadline);
  await closeOwnedChrome();
  app.quit();
}
main().catch(async (e) => {
  console.error(e.message);
  clearTimeout(deadline);
  await closeOwnedChrome();
  app.exit(1);
});
