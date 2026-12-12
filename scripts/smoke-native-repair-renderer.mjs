// Operator-run smoke harness for independently reviewed native artifacts.
// NOT an isolation boundary for arbitrary AI-generated main/preload code.
// Never expose this launcher to model-generated repair commands.
import { screen, app, BrowserWindow, ipcMain, session } from 'electron';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyNativeRepairBuild } from './verify-native-repair-build.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const id = process.argv[2];
const digest = process.argv[3];
if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/.test(id || '') || process.argv.length !== 4)
  throw new Error('Expected reviewed candidate ID and manifest digest.');
const dist = join(repo, '.agent', 'repair-builds', id, 'dist');
const evidence = verifyNativeRepairBuild(dist, digest);
const scratch = join(repo, '.tmp', 'native-repair-smoke');
mkdirSync(scratch, { recursive: true });
const profile = mkdtempSync(join(scratch, 'profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
const physicalMic = process.env.GEMATRON_SMOKE_PHYSICAL_MIC === '1';
const testPermissions = physicalMic || process.env.GEMATRON_SMOKE_PERMISSIONS === '1';
if (testPermissions && !physicalMic)
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const liveImageQuery = process.env.GEMATRON_SMOKE_IMAGE_QUERY?.trim() || '';
let liveImagesVerified = 0;
let resets = 0;
let window;
const deadline = setTimeout(
  () => {
    console.error('Native renderer smoke timed out.');
    app.exit(1);
  },
  liveImageQuery ? 60000 : 45000,
);
function handle(channel, value) {
  ipcMain.handle(channel, (event, ...args) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Unexpected smoke-test IPC sender.');
    return typeof value === 'function' ? value(...args) : value;
  });
}
async function waitFor(check, limit = 8000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
async function main() {
  await app.whenReady();
  const isolated = session.fromPartition('repair-smoke-' + id);
  if (testPermissions) {
    const { build } = await import('esbuild');
    const bundle = await build({
      entryPoints: [join(repo, 'apps/desktop-hud/src/main/hud-permissions.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
    });
    const { allowHudPermission } = await import(
      'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
    );
    const allowed = (wc, permission, details) => {
      const url = window?.webContents.mainFrame.url || '';
      return allowHudPermission(
        wc === window?.webContents,
        url,
        details.requestingUrl || url,
        permission,
        details,
      );
    };
    isolated.setPermissionRequestHandler((wc, permission, callback, details) =>
      callback(allowed(wc, permission, details)),
    );
    isolated.setPermissionCheckHandler((wc, permission, _origin, details) =>
      allowed(wc, permission, details),
    );
  } else {
    isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
  }
  isolated.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    if (url.protocol !== 'file:') return callback({ cancel: true });
    let path;
    try {
      path = fileURLToPath(url);
    } catch {
      return callback({ cancel: true });
    }
    callback({ cancel: !path.toLowerCase().startsWith((dist + '\\').toLowerCase()) });
  });
  window = new BrowserWindow({
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    width: 940,
    height: 860,
    webPreferences: {
      session: isolated,
      preload: join(dist, 'preload.cjs'),
      sandbox: true,
      // Keep CSS transitions and animation frames advancing in this hidden test window.
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('render-process-gone', () => app.exit(1));
  handle('gemini:get-settings', {
    apiKey: '',
    modelId: 'gemini-3.8-live',
    voice: 'Kore',
    autoApprove: false,
    alwaysOnTop: true,
    soundEffectsEnabled: false,
    soundVolume: 0,
  });
  handle('gemini:update-settings', undefined);
  handle('gemini:disconnect', undefined);
  let micFrames = 0,
    micSamples = 0,
    micMaxAgeMs = 0,
    micRejected = 0;
  const micStream = 'native-smoke-audio';
  if (testPermissions) {
    const { build } = await import('esbuild');
    const bundle = await build({
      entryPoints: [join(repo, 'apps/desktop-hud/src/main/audio-timeline.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
    });
    const { AudioSequenceGate } = await import(
      'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
    );
    const gate = new AudioSequenceGate();
    gate.begin(micStream);
    handle('gemini:get-audio-stream-id', micStream);
    handle('gemini:send-audio-chunk', (data, metadata) => {
      if (
        typeof data !== 'string' ||
        !gate.admit(metadata, Buffer.from(data, 'base64').length / 2)
      ) {
        micRejected++;
        return false;
      }
      micFrames++;
      micSamples += metadata.sampleCount;
      micMaxAgeMs = Math.max(micMaxAgeMs, Date.now() - metadata.capturedAtMs);
      return true;
    });
  }
  let previewVoice = '';
  if (process.env.GEMATRON_SMOKE_VOICE_PREVIEW === '1') {
    const { build } = await import('esbuild');
    const bundle = await build({
      entryPoints: [join(repo, 'apps/desktop-hud/src/main/voice-preview.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
    });
    const preview = await import(
      'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
    );
    handle('gemini:voice-preview', async (voice) => {
      previewVoice = voice;
      return preview.fetchVoicePreview(voice);
    });
  }
  handle('apps:list-windows', []);
  handle('window:is-pinned', true);
  let maximizeRestore = null;
  handle('window:is-maximized', () => !!maximizeRestore);
  handle('window:toggle-maximize', () => {
    if (maximizeRestore) {
      window.setBounds(maximizeRestore);
      maximizeRestore = null;
    } else {
      maximizeRestore = window.getBounds();
      window.setBounds(screen.getDisplayMatching(maximizeRestore).workArea);
    }
    window.webContents.send('window:maximized-changed', !!maximizeRestore);
    return !!maximizeRestore;
  });
  handle('window:set-display-mode', 'full');
  handle('window:get-display-mode', 'full');
  handle('cdp:get-active-tab', null);
  handle('cdp:get-status', { connected: false });
  handle('workflow:get-current-task', null);
  handle('workflow:list-checkpoints', []);
  handle('telemetry:get-hardware-metrics', null);
  let conversationState = { sessionId: 'smoke-session-1', revision: 0, messages: [] };
  handle('gemini:get-conversation-state', () => conversationState);
  handle('gemini:reset-conversation', () => {
    resets++;
    conversationState = {
      sessionId: 'smoke-session-2',
      revision: conversationState.revision + 1,
      messages: [],
    };
    window.webContents.send('gemini:conversation-session-event', {
      type: 'reset',
      sessionId: conversationState.sessionId,
      revision: conversationState.revision,
    });
    return true;
  });
  await window.loadFile(join(dist, 'index.html'));
  const js = (code) => window.webContents.executeJavaScript(code);
  if (testPermissions) {
    const media = await js(
      "(async()=>{let audio=false,videoDenied=false;try{const stream=await navigator.mediaDevices.getUserMedia({audio:true});audio=stream.getAudioTracks().length===1;stream.getTracks().forEach(t=>t.stop());}catch(e){return {audio:false,error:e.name};}try{const stream=await navigator.mediaDevices.getUserMedia({video:true});stream.getTracks().forEach(t=>t.stop());}catch(e){videoDenied=e.name==='NotAllowedError'||e.name==='PermissionDeniedError';}return {audio,videoDenied};})()",
    );
    console.log('HUD_PERMISSION_SMOKE ' + JSON.stringify(media));
    if (!media.audio || !media.videoDenied)
      throw new Error('Native microphone-only permission policy failed.');
  }
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('#root')?.children.length && [...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='New Session'))",
      ),
    ))
  )
    throw new Error('Native HUD did not render expected control.');
  if (testPermissions) {
    window.webContents.send('gemini:status-changed', 'listening');
    if (!(await waitFor(() => micFrames >= 16, 12000)))
      throw new Error(
        'Native microphone audio did not reach sequenced IPC; accepted=' +
          micFrames +
          ' rejected=' +
          micRejected,
      );
    window.webContents.send('gemini:status-changed', 'idle');
    await new Promise((r) => setTimeout(r, 400));
    const stoppedAt = micFrames;
    await new Promise((r) => setTimeout(r, 400));
    if (micFrames !== stoppedAt || micRejected > 0 || micSamples < 12000)
      throw new Error('Microphone continuity or stop verification failed');
    console.log(
      'AUDIO_PIPELINE_SMOKE ' +
        JSON.stringify({
          physicalDevice: physicalMic,
          electron: process.versions.electron,
          acceptedFrames: micFrames,
          samples: micSamples,
          maxAgeMs: micMaxAgeMs,
          rejected: micRejected,
          stopped: true,
          cloudCalls: 0,
          retainedAudioBytes: 0,
        }),
    );
  }
  if (
    !(await js(
      "document.querySelector('#wcSide').getAttribute('aria-expanded')==='false' && getComputedStyle(document.querySelector('#sidebar')).display==='none' && document.querySelector('#view-chat.active') && !document.querySelector('#view-chat .ob-quickbar') && !document.querySelector('#visionPill') && !document.querySelector('#askFirstPill')",
    ))
  )
    throw new Error('Chat startup is not minimal.');
  if (
    !(await js(
      "document.querySelector('.ob-logo').textContent==='IGRIS' && document.querySelector('#prompt').placeholder.includes('Hey IGRIS') && parseFloat(getComputedStyle(document.querySelector('.ob-input-wrap')).borderTopLeftRadius)>=100",
    ))
  )
    throw new Error('IGRIS branding or pill composer not applied.');
  if (
    !(await js(
      "!document.querySelector('#modelBtn') && !document.querySelector('.ob-voice-deck') && !document.querySelector('.ob-composer-footer') && document.querySelector('#orb').getAttribute('aria-pressed')==='false'",
    ))
  )
    throw new Error('Redundant voice controls remain.');
  const micStyle = () =>
    js(
      "(() => {const mic=document.querySelector('#orb'),s=getComputedStyle(mic);return {pressed:mic.getAttribute('aria-pressed'),background:s.backgroundColor,animation:s.animationName,before:getComputedStyle(mic,'::before').content,after:getComputedStyle(mic,'::after').content,shadow:s.boxShadow};})()",
    );
  // Test visual transitions in a composited window, not an offscreen snapshot of the previous state.
  window.showInactive();
  if (
    !(await waitFor(async () => {
      const m = await micStyle();
      return m.pressed === 'false' && m.background === 'rgba(8, 10, 14, 0.76)';
    }))
  )
    throw new Error(
      'Inactive microphone color did not settle: ' + JSON.stringify(await micStyle()),
    );
  const idleMic = await micStyle();
  window.webContents.send('gemini:status-changed', 'connecting');
  if (!(await waitFor(async () => (await micStyle()).pressed === 'true')))
    throw new Error('Mic active state not reflected.');
  await new Promise((r) => setTimeout(r, 250));
  if (!(await waitFor(async () => (await micStyle()).background === 'rgb(225, 229, 235)')))
    throw new Error(
      'Mic color did not settle: ' +
        JSON.stringify({
          idleMic,
          current: await micStyle(),
          diagnostic: await js(
            "(()=>{const m=document.querySelector('#orb');return {className:m.className,visibility:document.visibilityState,animations:m.getAnimations().map(a=>({state:a.playState,time:a.currentTime})),style:getComputedStyle(m).transition,now:performance.now()};})()",
          ),
        }),
    );
  const activeMic = await micStyle();
  if (
    activeMic.background === idleMic.background ||
    activeMic.animation !== 'none' ||
    idleMic.animation !== 'none' ||
    activeMic.before !== 'none' ||
    activeMic.after !== 'none'
  )
    throw new Error('Mic visual state is not steady: ' + JSON.stringify({ idleMic, activeMic }));
  window.webContents.send('gemini:status-changed', 'idle');
  if (!(await waitFor(async () => (await micStyle()).pressed === 'false')))
    throw new Error('Mic did not return to inactive.');
  await js("document.querySelector('#wcSettings').click()");
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('#settingsOverlay.open #setModel')?.querySelector('option[value=gemini-4-hydrogen]'))",
      ),
    ))
  )
    throw new Error('Model selection unavailable in settings.');
  if (process.env.GEMATRON_SMOKE_VOICE_PREVIEW === '1') {
    if ((await js("document.querySelector('#setVoice').options.length")) !== 30)
      throw new Error('Voice catalog incomplete.');
    await js(
      "(() => {const s=document.querySelector('#setVoice');s.value='Achird';s.dispatchEvent(new Event('change',{bubbles:true}));})()",
    );
    window.webContents.setAudioMuted(true);
    await window.webContents.executeJavaScript(
      "document.querySelector('#playVoicePreview').click()",
      true,
    );
    if (
      !(await waitFor(
        () =>
          js("document.querySelector('#playVoicePreview')?.getAttribute('data-state')==='playing'"),
        15000,
      ))
    )
      throw new Error('Voice sample did not decode and start playing.');
    if (previewVoice !== 'Achird') throw new Error('Wrong voice preview requested.');
    await js("document.querySelector('#playVoicePreview').click()");
    if (
      !(await waitFor(() =>
        js("document.querySelector('#playVoicePreview')?.getAttribute('data-state')==='idle'"),
      ))
    )
      throw new Error('Voice preview did not stop.');
    console.log(
      'VOICE_PREVIEW ' +
        JSON.stringify({
          count: 30,
          voice: previewVoice,
          decodedAndStarted: true,
          stopped: true,
          mutedForSmoke: true,
        }),
    );
  }
  await js("document.querySelector('#setClose').click()");
  console.log('MIC_STYLE ' + JSON.stringify({ idleMic, activeMic }));
  const beforeMax = window.getBounds();
  await js("document.querySelector('#wcMax').click()");
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('#wcMax').getAttribute('aria-pressed')==='true' && document.querySelector('.ob-rz').hidden",
      ),
    ))
  )
    throw new Error('Maximize UI/IPC failed.');
  const work = screen.getDisplayMatching(beforeMax).workArea;
  if (
    !(await waitFor(() =>
      ['x', 'y', 'width', 'height'].every((k) => Math.abs(window.getBounds()[k] - work[k]) <= 2),
    ))
  )
    throw new Error(
      'Maximized work-area bounds incorrect: ' +
        JSON.stringify({ work, actual: window.getBounds() }),
    );
  await js("document.querySelector('#wcMax').click()");
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('#wcMax').getAttribute('aria-pressed')==='false' && !document.querySelector('.ob-rz').hidden",
      ),
    ))
  )
    throw new Error('Restore UI/IPC failed.');
  // Windows fractional-DPI DIP-to-pixel conversion can round by one or two DIPs.
  if (
    !(await waitFor(() =>
      ['x', 'y', 'width', 'height'].every(
        (k) => Math.abs(window.getBounds()[k] - beforeMax[k]) <= 2,
      ),
    ))
  )
    throw new Error(
      'Restore bounds differ: ' + JSON.stringify({ beforeMax, actual: window.getBounds() }),
    );
  console.log(
    'MAXIMIZE_ROUNDTRIP ' + JSON.stringify({ beforeMax, work, restored: window.getBounds() }),
  );
  await js("document.querySelector('#wcSide').click()");
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('#view-dashboard.active #qaAll') && document.querySelector('#view-dashboard.active #qaScreen') && document.querySelector('#view-dashboard.active #qaOps') && document.querySelector('#view-dashboard.active #qaNew'))",
      ),
    ))
  )
    throw new Error('Dashboard actions missing.');
  await js("document.querySelector('#qaOps').click()");
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('#view-ops.active #opsToggles')?.textContent.includes('Ask first') && document.querySelector('#opsToggles')?.textContent.includes('Vision on demand'))",
      ),
    ))
  )
    throw new Error('Existing safety controls inaccessible.');
  await js("document.querySelector('#wcSide').click()");
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('#view-chat.active') && document.querySelector('#wcSide').getAttribute('aria-expanded')==='false')",
      ),
    ))
  )
    throw new Error('Dashboard did not return to chat.');
  window.webContents.send('gemini:conversation-message', {
    id: 'fixture-turn',
    kind: 'user',
    text: 'Native smoke fixture conversation',
    at: Date.now(),
  });
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('#chat')?.textContent.includes('Native smoke fixture conversation')",
      ),
    ))
  )
    throw new Error('Native IPC transcript did not render.');
  window.webContents.send('gemini:conversation-message', {
    id: 'fixture-image',
    kind: 'assistant',
    text: 'Inline image fixture',
    imageUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4R0AAAAASUVORK5CYII=',
    sources: [{ title: 'Fixture source', url: 'https://example.org/source' }],
    at: Date.now(),
  });
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('.ob-msg-image')?.naturalWidth && !document.querySelector('.ob-msg-sources') && !document.querySelector('#chat').textContent.includes('https://example.org/source'))",
      ),
    ))
  )
    throw new Error('Native renderer failed to display the IPC image without source URLs.');
  if (liveImageQuery) {
    // Opt-in operator smoke: use the real source search engine and public
    // network, with no cloud model credentials or image files written.
    const { build } = await import('esbuild');
    const bundle = await build({
      entryPoints: [join(repo, 'apps', 'desktop-hud', 'src', 'main', 'web-images.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
    });
    const search = await import(
      'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
    );
    const result = await search.webImageSearch(
      search.imageQueryFromText(liveImageQuery) ?? liveImageQuery,
      { limit: 3 },
    );
    if (result.images.length !== 3)
      throw new Error(
        'Expected three distinct historical image results: ' +
          (result.error ?? result.images.length),
      );
    window.webContents.send('gemini:conversation-message', {
      id: 'live-image-gallery',
      kind: 'assistant',
      text: result.query,
      imageGallery: result.images,
      at: Date.now(),
    });
    if (
      !(await waitFor(() =>
        js(
          "Boolean(document.querySelectorAll('.ob-image-gallery').length===1 && [...document.querySelectorAll('.ob-gallery-card img')].filter(i=>i.naturalWidth>0).length===3)",
        ),
      ))
    )
      throw new Error('Native renderer did not decode all three retrieved gallery images.');
    // Exercise the narrow floating HUD footprint and genuine horizontal navigation.
    window.setSize(540, 760);
    if (
      !(await waitFor(() =>
        js(
          "(() => {const t=document.querySelector('.ob-gallery-track');return t&&getComputedStyle(t).overflowX==='auto'&&t.scrollWidth>t.clientWidth&&getComputedStyle(t).flexDirection==='row';})()",
        ),
      ))
    )
      throw new Error('Gallery does not overflow horizontally in narrow HUD.');
    await js('document.querySelector(\'[aria-label=\\"Next images\\"]\').click()');
    if (!(await waitFor(() => js("document.querySelector('.ob-gallery-track').scrollLeft>0"))))
      throw new Error('Gallery next arrow did not move the horizontal track.');
    liveImagesVerified = result.images.length;
  }
  if (!liveImageQuery) {
    const safe =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4R0AAAAASUVORK5CYII=';
    window.webContents.send('gemini:conversation-message', {
      id: 'fixture-gallery',
      kind: 'assistant',
      text: 'Responsive gallery layout fixture',
      at: Date.now(),
      imageGallery: [1, 2, 3].map((i) => ({
        title: 'Image ' + i,
        source: 'Fixture source',
        sourceUrl: 'https://example.org/' + i,
        dataUrl: safe,
      })),
    });
    if (!(await waitFor(() => js("document.querySelectorAll('.ob-gallery-card img').length===3"))))
      throw new Error('Gallery fixture not rendered.');
  }
  const responsiveSizes = [];
  for (const [width, height] of [
    [440, 580],
    [700, 740],
    [940, 860],
  ]) {
    window.setContentSize(width, height);
    if (
      !(await waitFor(() =>
        js(`Math.abs(innerWidth-${width})<=2 && Math.abs(innerHeight-${height})<=2`),
      ))
    )
      throw new Error('Native resize did not settle: ' + width + 'x' + height);
    await new Promise((r) => setTimeout(r, 250));
    const size = await js(`(() => {
      const chat=document.querySelector('#chat'), track=document.querySelector('.ob-gallery-track'), card=document.querySelector('.ob-gallery-card'), image=card?.querySelector('img'), msg=track?.closest('.ob-msg');
      if(!chat||!track||!card||!image||!msg)return null;
      return {width:innerWidth,height:innerHeight,chatWidth:chat.clientWidth,chatHeight:chat.clientHeight,cardWidth:Math.round(card.getBoundingClientRect().width),imageHeight:Math.round(image.getBoundingClientRect().height),messageWidth:Math.round(msg.getBoundingClientRect().width),horizontal:track.scrollWidth>track.clientWidth,bodyOverflow:chat.scrollWidth>chat.clientWidth+1,composerVisible:document.querySelector('.ob-composer').getBoundingClientRect().bottom<=innerHeight};
    })()`);
    if (
      !size ||
      !size.horizontal ||
      size.bodyOverflow ||
      !size.composerVisible ||
      size.messageWidth < size.chatWidth * 0.88
    )
      throw new Error('Responsive geometry failed: ' + JSON.stringify(size));
    responsiveSizes.push(size);
    if (process.env.GEMATRON_SMOKE_CAPTURE_LAYOUT === '1' && (width === 440 || width === 940)) {
      window.showInactive();
      await new Promise((r) => setTimeout(r, 450));
      await js(
        "(() => {const chat=document.querySelector('#chat'), gallery=document.querySelector('.ob-image-gallery');chat.scrollTop=chat.scrollTop+gallery.getBoundingClientRect().top-chat.getBoundingClientRect().top-4;})()",
      );
      await new Promise((r) => setTimeout(r, 350));
      console.log(
        'LAYOUT_RECT_' +
          width +
          ' ' +
          JSON.stringify(
            await js(
              "(() => {const chat=document.querySelector('#chat'),gallery=document.querySelector('.ob-image-gallery'),img=gallery.querySelector('img');return {scroll:chat.scrollTop,chat:chat.getBoundingClientRect().toJSON(),gallery:gallery.getBoundingClientRect().toJSON(),image:img.getBoundingClientRect().toJSON(),opacity:getComputedStyle(gallery.closest('.ob-msg')).opacity,hit:document.elementFromPoint(40,Math.max(0,Math.min(innerHeight-1,img.getBoundingClientRect().top+40)))?.className};})()",
            ),
          ),
      );
      window.webContents.invalidate();
      await new Promise((r) => setTimeout(r, 350));
      const screenshot = await window.webContents.capturePage();
      console.log(
        'LAYOUT_SCREENSHOT_' +
          width +
          ' ' +
          screenshot
            .resize({ width: Math.min(width, 620) })
            .toJPEG(65)
            .toString('base64'),
      );
    }
  }
  if (
    responsiveSizes[2].cardWidth <= responsiveSizes[0].cardWidth ||
    responsiveSizes[2].imageHeight <= responsiveSizes[0].imageHeight ||
    responsiveSizes[2].chatHeight <= responsiveSizes[0].chatHeight
  )
    throw new Error('Image and chat did not grow with window: ' + JSON.stringify(responsiveSizes));
  // Real renderer: the right pane must remain independent of text scrolling.
  await js("document.querySelector('#wcMax').click()");
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('#view-chat.ob-split-chat.active') && document.querySelector('.ob-viewer-image img')?.naturalWidth && !document.querySelector('#chat img'))",
      ),
    ))
  )
    throw new Error('Maximized split viewer not rendered.');
  const splitGeometry = await js(
    "(() => {const chat=document.querySelector('#chat').getBoundingClientRect(), pane=document.querySelector('.ob-image-viewer').getBoundingClientRect(), composer=document.querySelector('.ob-composer').getBoundingClientRect();return {chat:chat.toJSON(),pane:pane.toJSON(),composer:composer.toJSON(),viewport:{width:innerWidth,height:innerHeight}};})()",
  );
  if (
    splitGeometry.pane.left < splitGeometry.chat.right - 1 ||
    splitGeometry.composer.right > splitGeometry.pane.left + 1 ||
    splitGeometry.pane.height < 300 ||
    splitGeometry.pane.bottom > splitGeometry.viewport.height + 1
  )
    throw new Error('Split geometry incorrect: ' + JSON.stringify(splitGeometry));
  await js('document.querySelector(\'.ob-image-viewer [aria-label="Next images"]\').click()');
  const pinned = await js("document.querySelector('.ob-viewer-image img').alt");
  window.webContents.send('gemini:conversation-message', {
    id: 'fixture-follow-up',
    kind: 'user',
    text: 'Explain this picture without replacing it.',
    at: Date.now(),
  });
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('#chat').textContent.includes('Explain this picture without replacing it.')",
      ),
    ))
  )
    throw new Error('Follow-up not rendered.');
  if ((await js("document.querySelector('.ob-viewer-image img').alt")) !== pinned)
    throw new Error('Text follow-up replaced the image.');
  const raster = await js("document.querySelector('.ob-viewer-image img').src");
  window.webContents.send('gemini:conversation-message', {
    id: 'fixture-new-gallery',
    kind: 'assistant',
    text: 'New picture',
    at: Date.now(),
    imageGallery: [
      {
        title: 'New picture',
        source: 'Fixture',
        sourceUrl: 'https://example.org/new',
        dataUrl: raster,
      },
    ],
  });
  if (
    !(await waitFor(() =>
      js("document.querySelector('.ob-viewer-image img')?.alt==='New picture'"),
    ))
  )
    throw new Error('New image did not replace previous gallery.');

  // Real native renderer acceptance using a hand-authored 3D-style vector fixture.
  const { build: buildVector } = await import('esbuild');
  const vectorBundle = await buildVector({
    entryPoints: [join(repo, 'apps/desktop-hud/src/main/local-vector-renderer.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const { renderLocalIllustration } = await import(
    'data:text/javascript;base64,' +
      Buffer.from(vectorBundle.outputFiles[0].text).toString('base64')
  );
  const diagram = renderLocalIllustration('Can you draw on a 3D surface? Cylinder diagram SVG.');
  if (!diagram || !diagram.includes('V = πr²h'))
    throw new Error('Local cylinder generator failed.');
  window.webContents.send('gemini:blackboard-lesson', {
    id: 'fixture-cylinder',
    title: 'Right circular cylinder',
    topic: 'Geometry',
    diagramType: 'mensuration',
    latexFormula: 'V=πr²h',
    svgMarkup: diagram,
    steps: [],
    teachingNarration: '',
    createdAt: Date.now(),
  });
  if (
    !(await waitFor(() =>
      js(
        "Boolean(document.querySelector('.ob-viewer-image img')?.src.startsWith('data:image/svg+xml') && document.querySelector('.ob-viewer-image img')?.naturalWidth>0 && !document.querySelector('#chat .ob-msg-artifact'))",
      ),
    ))
  )
    throw new Error('SVG failed to replace previous raster in native viewer.');
  window.webContents.send('gemini:conversation-message', {
    id: 'fixture-svg-followup',
    kind: 'assistant',
    text: 'The radius is r and the perpendicular height is h.',
    at: Date.now(),
  });
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('#chat').textContent.includes('The radius is r') && document.querySelector('.ob-viewer-image img')?.alt==='Right circular cylinder'",
      ),
    ))
  )
    throw new Error('SVG viewer did not persist across follow-up.');
  if (process.env.GEMATRON_SMOKE_CAPTURE_LAYOUT === '1') {
    window.showInactive();
    await new Promise((r) => setTimeout(r, 450));
    window.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 350));
    const screenshot = await window.webContents.capturePage();
    console.log(
      'SPLIT_SCREENSHOT ' + screenshot.resize({ width: 900 }).toJPEG(70).toString('base64'),
    );
  }
  const triangle = renderLocalIllustration('No, create SVG about a triangle.');
  if (!triangle || !triangle.includes('½ × b × h'))
    throw new Error('Local triangle generator failed.');
  window.webContents.send('gemini:blackboard-lesson', {
    id: 'native-local-triangle',
    title: 'Triangle',
    topic: 'Geometry',
    diagramType: 'geometry',
    latexFormula: 'A=½bh',
    svgMarkup: triangle,
    steps: [],
    teachingNarration: '',
    createdAt: Date.now(),
  });
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('.ob-viewer-image img')?.alt==='Triangle' && document.querySelector('.ob-viewer-image img')?.naturalWidth>0",
      ),
    ))
  )
    throw new Error('Generated triangle failed to replace cylinder.');
  if (process.env.GEMATRON_SMOKE_CAPTURE_LAYOUT === '1') {
    window.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 350));
    console.log(
      'TRIANGLE_SCREENSHOT ' +
        (await window.webContents.capturePage())
          .resize({ width: 900 })
          .toJPEG(70)
          .toString('base64'),
    );
  }
  console.log(
    'LOCAL_VECTOR_SMOKE ' +
      JSON.stringify({ cylinder: true, triangle: true, pinned: true, networkCalls: 0 }),
  );
  await js("document.querySelector('#wcMax').click()");
  if (
    !(await waitFor(() =>
      js(
        "!document.querySelector('.ob-image-viewer') && document.querySelectorAll('#chat .ob-image-gallery').length===2",
      ),
    ))
  )
    throw new Error('Floating inline gallery not restored.');
  console.log('SPLIT_GEOMETRY ' + JSON.stringify(splitGeometry));
  if (
    !(await js(
      "!document.querySelector('#stopBtn') && !document.querySelector('#wcExport') && localStorage.getItem('ob:sessions')===null",
    ))
  )
    throw new Error('Unwanted controls or persistent history remain.');
  await js("document.querySelector('#wcSide').click()");
  if (
    !(await waitFor(() => js("Boolean(document.querySelector('#view-dashboard.active #qaNew'))")))
  )
    throw new Error('Dashboard New Session inaccessible.');
  await js(
    "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='New Session').click()",
  );
  if (
    !(await waitFor(
      async () =>
        resets === 1 &&
        (await js(
          "!document.querySelector('#chat')?.textContent.includes('Native smoke fixture conversation')",
        )),
    ))
  )
    throw new Error(
      'New Session did not clear transcript; reset calls=' +
        resets +
        '; fixture still present=' +
        (await js(
          "document.querySelector('#chat')?.textContent.includes('Native smoke fixture conversation')",
        )) +
        '; status=' +
        (await js(
          "[...document.querySelectorAll('[role=alert],.toast')].map(e=>e.textContent).join(' ')",
        )),
    );
  if (
    !(await js(
      "!document.querySelector('#sessList')?.textContent.includes('Native smoke fixture conversation') && Boolean(document.querySelector('#emptyState')) && localStorage.getItem('ob:sessions')===null && !document.querySelector('.ob-image-viewer')",
    ))
  )
    throw new Error('Previous session was not discarded.');
  // Exercise the revisioned production preload/renderer boundary with a
  // deterministic fixture main. Deliberately drop a revision to force recovery.
  const sessionId = conversationState.sessionId;
  const priorRevision = conversationState.revision;
  const first = {
    id: 'versioned-1',
    kind: 'assistant',
    text: 'Versioned conversation first',
    at: Date.now(),
  };
  const second = {
    id: 'versioned-2',
    kind: 'assistant',
    text: 'Versioned conversation recovered',
    at: Date.now(),
  };
  conversationState = { sessionId, revision: priorRevision + 2, messages: [first, second] };
  window.webContents.send('gemini:conversation-session-event', {
    type: 'upsert',
    sessionId,
    revision: priorRevision + 2,
    message: second,
    evictedIds: [],
  });
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('#chat')?.textContent.includes('Versioned conversation first') && document.querySelector('#chat')?.textContent.includes('Versioned conversation recovered')",
      ),
    ))
  )
    throw new Error('Versioned snapshot recovery failed.');
  conversationState = { sessionId, revision: priorRevision + 3, messages: [second] };
  window.webContents.send('gemini:conversation-session-event', {
    type: 'upsert',
    sessionId,
    revision: priorRevision + 3,
    message: second,
    evictedIds: [first.id],
  });
  if (
    !(await waitFor(() =>
      js(
        "!document.querySelector('#chat')?.textContent.includes('Versioned conversation first') && document.querySelector('#chat')?.textContent.includes('Versioned conversation recovered')",
      ),
    ))
  )
    throw new Error('Versioned eviction failed.');
  window.webContents.send('gemini:conversation-session-event', {
    type: 'upsert',
    sessionId,
    revision: priorRevision + 1,
    message: first,
    evictedIds: [],
  });
  await new Promise((r) => setTimeout(r, 150));
  if (
    await js(
      "document.querySelector('#chat')?.textContent.includes('Versioned conversation first')",
    )
  )
    throw new Error('Stale revision resurrected evicted message.');
  console.log(
    'SESSION_EVENT_SMOKE ' +
      JSON.stringify({ snapshotRecovery: true, eviction: true, staleRejected: true }),
  );
  const sceneMessage = {
    id: 'native-3d',
    kind: 'assistant',
    text: 'Interactive geometry',
    at: Date.now(),
    scene3d: {
      title: 'Cylinder',
      objects: [{ kind: 'cylinder', position: [0, 0, 0], size: [2, 3, 2], color: '#6dcaf1' }],
    },
  };
  conversationState = { sessionId, revision: priorRevision + 4, messages: [second, sceneMessage] };
  window.webContents.send('gemini:conversation-session-event', {
    type: 'upsert',
    sessionId,
    revision: priorRevision + 4,
    message: sceneMessage,
    evictedIds: [],
  });
  if (!(await waitFor(() => js("Boolean(document.querySelector('.ob-scene3d button'))"))))
    throw new Error('3D artifact missing');
  await js("document.querySelector('.ob-scene3d button').click()");
  if (
    !(await waitFor(() =>
      js(
        "document.querySelector('.ob-scene3d')?.dataset.state==='ready' && Number(document.querySelector('.ob-scene3d-stage')?.dataset.triangles)>0",
      ),
    ))
  )
    throw new Error(
      'Native WebGL scene unavailable: ' +
        (await js("document.querySelector('.ob-scene3d')?.textContent")),
    );
  const camera = await js("document.querySelector('.ob-scene3d-stage').dataset.camera");
  await js('document.querySelector(\'.ob-scene3d [aria-label="Rotate right"]\').click()');
  if (
    !(await waitFor(() =>
      js(`document.querySelector('.ob-scene3d-stage').dataset.camera!==${JSON.stringify(camera)}`),
    ))
  )
    throw new Error('3D orbit did not change camera');
  const triangles = await js(
    "Number(document.querySelector('.ob-scene3d-stage').dataset.triangles)",
  );
  await js("document.querySelector('.ob-scene3d-header button').click()");
  if (!(await waitFor(() => js("!document.querySelector('.ob-scene3d canvas')"))))
    throw new Error('3D canvas not released');
  console.log(
    'NATIVE_3D_SMOKE ' + JSON.stringify({ triangles, orbit: true, canvasReleased: true }),
  );
  verifyNativeRepairBuild(dist, digest);
  console.log(
    JSON.stringify({
      ...evidence,
      nativeRendererSmoke: true,
      preloadIPC: true,
      inlineImageAndSource: true,
      livePublicImagesRendered: liveImagesVerified,
      newSession: true,
      responsiveSizes,
      minimalChatDashboard: true,
      liveApplicationStarted: false,
      mainProcessUnderTest: 'fixture harness',
      profile,
    }),
  );
}
main()
  .then(() => {
    clearTimeout(deadline);
    window?.destroy();
    app.exit(0);
  })
  .catch((error) => {
    clearTimeout(deadline);
    console.error(error.message);
    window?.destroy();
    app.exit(1);
  });
