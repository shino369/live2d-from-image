// Offline browser test of the exported page, including Start/Stop and late permissions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const html = execFileSync(
  'uv',
  [
    'run',
    '--quiet',
    '--python',
    '3.12',
    '--no-project',
    '--no-config',
    '--no-build',
    '--exclude-newer',
    'P7D',
    '--with',
    'numpy==2.5.5',
    '--with',
    'pillow==13.0.0',
    '--with',
    'scipy==1.18.1',
    'python',
    '-I',
    '-B',
    '-X',
    'utf8',
    '-c',
    "import sys; sys.path.insert(0,'scripts'); import live2d_pipeline as p; print(p.build_web_viewer_html({'camera':True,'sliders':True}))",
  ],
  { encoding: 'utf8', cwd: new URL('../', import.meta.url) }
);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin === 'http://localhost' && u.pathname === '/')
      return route.fulfill({ contentType: 'text/html', body: html });
    if (u.origin === 'http://localhost' && u.pathname === '/p2l.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'export const P2LPlayer={create:()=>window.player}',
      });
    errors.push(u.href);
    return route.abort();
  });
  await page.addInitScript(() => {
    const ids = ['AngleY', 'BodyAngleY', 'Knee', 'EyeLOpen', 'MouthOpenY'].map(
      (n) => 'Param' + n
    );
    const values = {};
    window.calls = 0;
    window.downloads = 0;
    window.player = {
      clips: ['Test'],
      expressions: ['Smile'],
      parameters: ids,
      parameterRanges: () =>
        ids.map((id) => ({
          id,
          min: -30,
          max: 30,
          default: id === 'ParamEyeLOpen' ? 1 : 0,
        })),
      setParameter(id, value) {
        if (!ids.includes(id)) throw Error(id);
        values[id] = value;
      },
      parameterValues: () => ids.map((id) => values[id] || 0),
      values,
      expression(x) {
        this.expr = x;
      },
      play(x) {
        this.clip = x;
      },
      behaviors(x) {
        this.flags = x;
      },
      lookAt() {},
      lipSync() {},
      update() {},
    };
    function tick() {
      window.p2lPlayer?.update(1 / 60);
      requestAnimationFrame(tick);
    }
    tick();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async (opts) => {
        window.calls++;
        if (opts.audio) throw Error('audio requested');
        if (window.deny) throw new DOMException('Denied', 'NotAllowedError');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(30);
        const track = (window.track = stream.getVideoTracks()[0]);
        function draw() {
          if (track.readyState === 'ended') return;
          ctx.fillRect(0, 0, 100, 100);
          requestAnimationFrame(draw);
        }
        draw();
        if (window.delay) await new Promise((r) => (window.allow = r));
        return stream;
      },
    });
    window.fetch = async (url, config) => {
      if (
        !config.integrity.startsWith('sha256-') ||
        config.credentials !== 'omit'
      )
        throw Error('unverified asset');
      window.downloads++;
      if (window.offline) throw Error('offline');
      return new Response(
        url.endsWith('.mjs')
          ? 'export const FaceLandmarker={createFromOptions:()=>window.detector}'
          : 'stub'
      );
    };
    window.detector = {
      close() {
        window.closedTracker = true;
      },
      detectForVideo() {
        if (window.lost) return { faceLandmarks: [] };
        const f = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
        f[33].x = 0.2;
        f[263].x = 0.8;
        f[159].y = f[386].y = 0.4;
        if (window.down) {
          f[159].y = 0.5;
          f[14].y = 0.8;
        }
        const m = [
          1,
          0,
          0,
          0,
          0,
          1,
          window.down ? 0.35 : 0,
          0,
          0,
          0,
          1,
          0,
          0,
          0,
          0,
          1,
        ];
        return {
          faceLandmarks: [f],
          facialTransformationMatrixes: [{ data: m }],
        };
      },
    };
  });
  await page.goto('http://localhost/');
  await page.waitForFunction(() => !!window.p2lPlayer);
  assert.deepEqual(await page.evaluate(() => [calls, downloads]), [0, 0]);
  await page.selectOption('#expression', 'Smile');
  await page.selectOption('#clip', 'Test');
  await page.click('#camera');
  await page.waitForFunction(() => !document.querySelector('#center').disabled);
  assert.equal(await page.evaluate(() => downloads), 4);
  assert.equal(await page.evaluate(() => player.flags), 0);
  await page.evaluate(() => (window.down = true));
  await page.waitForFunction(
    () =>
      player.values.ParamKnee > 0.65 &&
      player.values.ParamEyeLOpen < 0.05 &&
      player.values.ParamMouthOpenY > 0.5
  );
  await page.uncheck('#body-follow');
  await page.waitForFunction(() => player.values.ParamKnee === 0);
  await page.click('#center');
  await page.waitForFunction(() => Math.abs(player.values.ParamAngleY) < 0.1);
  await page.evaluate(() => (window.lost = true));
  await page.waitForFunction(
    () =>
      document.querySelector('#center').disabled &&
      player.values.ParamMouthOpenY < 0.01
  );
  await page.click('#params-btn');
  await page.click('#camera-stop');
  assert.deepEqual(
    await page.evaluate(() => [
      window.track.readyState,
      closedTracker,
      player.expr,
      player.clip,
      player.flags,
    ]),
    ['ended', true, 'Smile', 'Test', 7]
  );
  await page.click('#controls-btn');
  await page.evaluate(() => {
    window.lost = false;
    const mouth = document.querySelector('#mouth');
    mouth.value = '0.8';
    mouth.dispatchEvent(new Event('input'));
  });
  await page.click('#params-btn');
  await page.uncheck('#auto-motion');
  await page.click('#controls-btn');
  await page.click('#camera');
  await page.waitForFunction(() => !document.querySelector('#center').disabled);
  await page.click('#camera');
  assert.equal(await page.evaluate(() => player.flags), 0);
  await page.evaluate(() => (window.delay = true));
  await page.click('#camera');
  await page.waitForFunction(() => !!window.allow);
  await page.click('#camera');
  await page.evaluate(() => window.allow());
  await page.waitForFunction(() => window.track.readyState === 'ended');
  await page.evaluate(() => {
    window.delay = false;
    window.offline = true;
  });
  await page.click('#camera');
  await page.waitForFunction(() =>
    document.querySelector('#tracking').textContent.includes('unavailable')
  );
  assert.equal(await page.evaluate(() => window.track.readyState), 'ended');
  await page.evaluate(() => (window.deny = true));
  await page.click('#camera');
  await page.waitForFunction(() =>
    document.querySelector('#tracking').textContent.includes('denied')
  );
  assert.deepEqual(errors, []);
  console.log(
    'Camera viewer passed with synthetic video and no remote requests.'
  );
} finally {
  await browser.close();
}
