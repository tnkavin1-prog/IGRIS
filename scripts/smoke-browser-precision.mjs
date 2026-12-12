import { chromium } from '@playwright/test';
import { buildSync } from 'esbuild';
const compiled = buildSync({
  entryPoints: ['apps/desktop-hud/src/main/semantic-browser.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { semanticBrowserAction } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await b.newPage();
    const url = 'http://127.0.0.1:49899/';
    await page.route('**/*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<body></body>' }),
    );
    await page.goto(url);
    const cdp = {
      evaluate: (code, id) => {
        if (id !== 'fixture') throw Error('wrong tab');
        return page.evaluate(code);
      },
    };
    const action = {
      tabId: 'fixture',
      url,
      action: 'click',
      selector: '#ok',
      oldValue: 'Reveal',
      postSelector: '#out',
      postValue: 'Done',
    };
    const failed = [];
    for (const [test, extra, ok] of [
      ['delayed', '', true],
      ['covered', '<div style="position:fixed;inset:0;z-index:10"></div>', false],
      ['ambiguous', '<button id=ok>Reveal</button>', false],
      ['disabled', '<script>ok.disabled=true</script>', false],
      [
        'moving',
        '<style>@keyframes slide{to{transform:translateX(400px)}}#ok{animation:slide 1s infinite}</style>',
        false,
      ],
      ['transparent', '<style>button{opacity:0}</style>', false],
      ['old state drift', '<script>ok.innerText="Changed"</script>', false],
      ['duplicate post', '<p id=out>False</p>', false],
      ['cancelled', '', false],
    ]) {
      await page.setContent(
        "<button id=ok onclick=\"window.calls++;setTimeout(()=>document.querySelector('#out').textContent='Done',150)\">Reveal</button><p id=out>Pending</p><script>window.calls=0</script>" +
          extra,
      );
      const ac = new AbortController();
      if (test === 'cancelled') ac.abort();
      const r = await semanticBrowserAction(cdp, action, ac.signal);
      const clicks = await page.evaluate(() => window.calls);
      console.log(test, r.verified, clicks, r.error || '');
      if (r.verified !== ok || clicks !== Number(ok)) failed.push(test);
    }
    if (failed.length) throw new Error(failed.join(', '));
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
