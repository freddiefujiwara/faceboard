// 案B: independent end-to-end checks for the full-screen Canvas + overlay
// change, written before the implementation and without touching product
// code. They check behaviour only (pixels, geometry, accessibility, protocol),
// not DOM structure or class names, so they apply to any implementation.
// Covers: caption stays on screen, no visible DOM face leaks over the canvas,
// legacy split still accepts the protocol and draws a full board, full-screen canvas with a pointer-transparent
// overlay, role=img, portrait boards, and a viewport change on the same
// unanswered screen without a new screen event (canvas redraw, caption,
// focus, unanswered state). Run with `node --test test/fullscreen.e2e.test.mjs`
// (set CHROMIUM_PATH to use a specific browser binary).
import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createFaceboard} from '../src/server.js';
import {chromium} from 'playwright';

const example = JSON.parse(await readFile(new URL('../examples/yes-no.json', import.meta.url), 'utf8'));
let browser;
before(async () => {
  browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}), args:['--no-sandbox']});
});
after(() => browser?.close());

async function start(t) {
  const app = createFaceboard();
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  // Every screen these checks send must be accepted, so a rejected fixture fails loudly.
  const post = async (route, data) => {
    const response = await fetch(base + route, {method:'POST', headers:{'Content-Type':'application/json', 'X-Faceboard':'1'}, body:JSON.stringify(data)});
    assert.equal(response.status, 200, route + ' rejected: ' + await response.clone().text());
    return response;
  };
  const state = async () => (await fetch(base + '/state')).json();
  return {app, base, post, state};
}
// Static pixels: no initial-board animation between screenshots.
async function open(t, base, options = {}) {
  const context = await browser.newContext({reducedMotion:'reduce', ...options});
  t.after(() => context.close());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', err => page.errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') page.errors.push(msg.text()); });
  // Count every SSE "screen" event the page receives, whoever listens for it.
  await page.addInitScript(() => {
    globalThis.__screenEvents = 0;
    const add = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (type, listener, options) {
      if (type !== 'screen') return add.call(this, type, listener, options);
      return add.call(this, type, function (event) { globalThis.__screenEvents++; return listener.call(this, event); }, options);
    };
  });
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#connection').textContent === '' && document.querySelector('#board').width > 0);
  return page;
}

const PC = {viewport:{width:1280, height:720}, deviceScaleFactor:1};
const viewports = [
  {name:'phone portrait', viewport:{width:390, height:844}, deviceScaleFactor:3, isMobile:true, hasTouch:true},
  {name:'phone landscape', viewport:{width:844, height:390}, deviceScaleFactor:3, isMobile:true, hasTouch:true},
  {name:'PC', ...PC},
  {name:'PC 200%', viewport:{width:640, height:360}, deviceScaleFactor:2},
];
const idle = {faceboard:1, layout:'face'};
const question = {...example, id:'fullscreen-check'};
const split = {...example, id:'split-check', layout:'split'};
// A portrait 675x1200 board: a light card and a dark-blue bar near the bottom.
const portrait = {faceboard:1, id:'portrait-check', layout:'content', face:{state:'speaking', expression:'normal'},
  caption:'縦のボードです', buttons:[{id:'ok', label:'OK'}],
  board:{schema:1, demo:true, orientation:'portrait', objects:[
    {id:'card', type:'rect', x:40, y:40, w:595, h:1000, color:'#F2F2F2'},
    {id:'bar', type:'rect', x:40, y:1080, w:595, h:80, color:'#1E3A8A'},
    {id:'title', type:'text', x:80, y:100, w:515, h:70, text:'縦向き'},
  ]}};

// Reads canvas pixels at board coordinates, fitting the board (contain,
// centred) into the canvas backing store, whatever its size and pixel ratio.
const boardPixels = (page, size, points) => page.locator('#board').evaluate((c, [[bw, bh], pts]) => {
  const s = Math.min(c.width / bw, c.height / bh), ox = (c.width - bw * s) / 2, oy = (c.height - bh * s) / 2;
  const ctx = c.getContext('2d');
  return pts.map(([x, y]) => [...ctx.getImageData(Math.round(ox + x * s), Math.round(oy + y * s), 1, 1).data]);
}, [size, points]);
const LIGHT = [242, 242, 242, 255], BLUE = [30, 58, 138, 255];
async function waitForBoard(page, size, points, expected, label) {
  try {
    await page.waitForFunction(([bw, bh, pts, want]) => {
      const c = document.querySelector('#board');
      if (!c.width || !c.height) return false;
      const s = Math.min(c.width / bw, c.height / bh), ox = (c.width - bw * s) / 2, oy = (c.height - bh * s) / 2;
      const ctx = c.getContext('2d');
      return pts.every(([x, y], i) => String([...ctx.getImageData(Math.round(ox + x * s), Math.round(oy + y * s), 1, 1).data]) === String(want[i]));
    }, [size[0], size[1], points, expected], {timeout:5000});
  } catch {
    assert.fail(label + ': board not drawn as expected; got ' + JSON.stringify(await boardPixels(page, size, points)) + ' want ' + JSON.stringify(expected));
  }
}
// The canvas backing store follows its displayed size at the device pixel ratio (crisp, not stretched).
const backing = page => page.locator('#board').evaluate(c => {
  const r = c.getBoundingClientRect(), dpr = devicePixelRatio;
  return {width:c.width, height:c.height, want:[Math.round(r.width * dpr), Math.round(r.height * dpr)], rect:{left:r.left, top:r.top, width:r.width, height:r.height},
    vw:document.documentElement.clientWidth, vh:document.documentElement.clientHeight,
    scroll:[document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight]};
});
async function waitForCrispCanvas(page, label) {
  try {
    await page.waitForFunction(() => {
      const c = document.querySelector('#board'), r = c.getBoundingClientRect();
      return Math.abs(c.width - Math.round(r.width * devicePixelRatio)) <= 1 && Math.abs(c.height - Math.round(r.height * devicePixelRatio)) <= 1;
    }, null, {timeout:5000});
  } catch {
    assert.fail(label + ': canvas backing store does not follow its size ' + JSON.stringify(await backing(page)));
  }
}
function assertFullScreen(b, label) {
  assert.ok(Math.abs(b.rect.left) <= 1 && Math.abs(b.rect.top) <= 1 && Math.abs(b.rect.width - b.vw) <= 1 && Math.abs(b.rect.height - b.vh) <= 1,
    label + ': canvas does not cover the whole viewport ' + JSON.stringify(b));
  assert.ok(b.scroll[0] <= b.vw && b.scroll[1] <= b.vh, label + ': page scrolls ' + JSON.stringify(b));
}
// True when hiding the element changes what is painted on screen, i.e. the
// element is visible and not covered by the canvas or anything else.
async function painted(page, selector) {
  const shot = () => page.screenshot({animations:'disabled', caret:'hide'});
  const before = await shot();
  await page.locator(selector).evaluate(el => { el.dataset.e2eVisibility = el.style.visibility; el.style.visibility = 'hidden'; });
  const hidden = await shot();
  await page.locator(selector).evaluate(el => { el.style.visibility = el.dataset.e2eVisibility; delete el.dataset.e2eVisibility; });
  return !before.equals(hidden);
}
const box = (page, selector) => page.locator(selector).evaluate(el => { const r = el.getBoundingClientRect(); return {left:r.left, top:r.top, right:r.right, bottom:r.bottom, width:r.width, height:r.height}; });
function assertOnScreen(b, page, label) {
  const {width, height} = page.viewportSize();
  assert.ok(b.width > 1 && b.height > 1 && b.left >= -0.5 && b.top >= -0.5 && b.right <= width + 0.5 && b.bottom <= height + 0.5,
    label + ' is not on the ' + width + 'x' + height + ' screen ' + JSON.stringify(b));
}
const card = [[70, 70], [1130, 605]];

test('1. the caption stays visible on screen over the full-screen board', async t => {
  const {base, post} = await start(t);
  for (const {name, ...options} of viewports) {
    await post('/screen?force=1', question);
    const page = await open(t, base, options);
    await page.getByRole('button', {name:'はい', exact:true}).waitFor();
    await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], name);
    assert.equal((await page.locator('#caption').textContent()).trim(), 'この予定でよろしいですか？', name);
    assertOnScreen(await box(page, '#caption'), page, name + ': caption');
    assert.ok(await painted(page, '#caption'), name + ': caption is not painted (hidden or behind the canvas)');
    assert.equal(await page.locator('#caption').getAttribute('aria-live'), 'polite', name + ': caption must stay a live region');
    assert.deepEqual(page.errors, [], name);
    await page.context().close();
  }
});

test('2. no old HTML face remains, and the Assistant region stays announced', async t => {
  const {base, post} = await start(t);
  for (const {name, ...options} of viewports) {
    await post('/screen?force=1', idle);
    const page = await open(t, base, options);
    assert.equal(await page.getByRole('region', {name:'Assistant'}).count(), 1, name + ': Assistant region missing');
    assert.equal(await page.locator('#face-state').getAttribute('aria-live'), 'polite', name);
    assert.equal(await page.locator('#face, .avatar, .eyes, .mouth').count(), 0, name + ': old face markup is present');
    assert.equal(await painted(page, '#assistant-status'), false, name + ' initial: assistant status is painted on screen');
    await post('/screen?force=1', question);
    await page.getByRole('button', {name:'はい', exact:true}).waitFor();
    await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], name);
    assert.equal((await page.locator('#face-state').textContent()).trim(), 'speaking', name + ': face state not announced');
    assert.equal(await painted(page, '#assistant-status'), false, name + ' content: assistant status is painted on screen');
    assert.equal(await page.getByRole('region', {name:'Assistant'}).count(), 1, name + ': Assistant region missing');
    assert.deepEqual(page.errors, [], name);
    await page.context().close();
  }
});

test('3. legacy split and face layouts with a board both use the full Canvas', async t => {
  const {base, post, state} = await start(t);
  for (const {name, ...options} of [viewports[0], viewports[2]]) {
    await post('/screen?force=1', split);
    const page = await open(t, base, options);
    await page.getByRole('button', {name:'はい', exact:true}).waitFor();
    await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], name);
    assert.equal(await page.locator('#screen').getAttribute('data-layout'), 'split', name);
    assert.equal((await state()).screen.layout, 'split', name + ': the legacy field is accepted');
    await waitForCrispCanvas(page, name);
    assertFullScreen(await backing(page), name);
    assert.equal(await page.locator('#face, .avatar, .eyes, .mouth').count(), 0, name + ': no old face markup');
    assert.equal(await painted(page, '#assistant-status'), false, name + ': no visible assistant status');
    assertOnScreen(await box(page, '#caption'), page, name + ': caption');
    assert.ok(await painted(page, '#caption'), name + ': split caption is not painted');
    await page.getByRole('button', {name:'いいえ', exact:true}).click();
    await page.waitForFunction(() => document.querySelector('#buttons button').disabled);
    assert.deepEqual((await state()).pressed, {screenId:'split-check', buttonId:'no'}, name);
    // Even the old 'face' layout must show a supplied board, never hide it.
    await post('/screen?force=1', {...question, layout:'face'});
    await page.waitForFunction(() => document.querySelector('#screen').dataset.layout === 'face');
    await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], name);
    assertFullScreen(await backing(page), name + ' face with board');
    assert.equal((await state()).screen.layout, 'face');

    assert.deepEqual(page.errors, [], name);
    await page.context().close();
  }
});

test('4. full-screen canvas (role=img) with a pointer-transparent control overlay', async t => {
  const {base, post, state} = await start(t);
  for (const {name, ...options} of viewports) {
    await post('/screen?force=1', idle);
    const page = await open(t, base, options);
    const img = page.getByRole('img');
    assert.equal(await img.count(), 1, name + ': the canvas must be exposed as role=img');
    assert.ok((await img.getAttribute('aria-label') ?? '').trim().length > 0 || (await img.getAttribute('aria-labelledby')), name + ': role=img needs a name');
    assert.equal(await img.evaluate(el => el.id), 'board', name);
    await waitForCrispCanvas(page, name + ' initial');
    assertFullScreen(await backing(page), name + ' initial');
    await post('/screen?force=1', question);
    const yes = page.getByRole('button', {name:'はい', exact:true});
    await yes.waitFor();
    await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], name);
    await waitForCrispCanvas(page, name + ' question');
    assertFullScreen(await backing(page), name + ' question');
    const yesBox = await yes.boundingBox();
    assertOnScreen({...yesBox, right:yesBox.x + yesBox.width, bottom:yesBox.y + yesBox.height, left:yesBox.x, top:yesBox.y}, page, name + ': はい');
    // The overlay does not block the canvas away from the controls ...
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [Math.round(page.viewportSize().width / 2), 4]);
    assert.equal(hit, 'board', name + ': the overlay blocks the canvas');
    // ... while the controls themselves take the pointer.
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.textContent, [yesBox.x + yesBox.width / 2, yesBox.y + yesBox.height / 2]), 'はい', name);
    if (options.hasTouch) await yes.tap(); else await page.mouse.click(yesBox.x + yesBox.width / 2, yesBox.y + yesBox.height / 2);
    await page.waitForFunction(() => [...document.querySelectorAll('#buttons button')].every(b => b.disabled));
    assert.deepEqual((await state()).pressed, {screenId:'fullscreen-check', buttonId:'yes'}, name);
    assert.deepEqual(page.errors, [], name);
    await page.context().close();
  }
});

test('5. portrait (675x1200) boards are drawn whole and undistorted on full screen', async t => {
  const {base, post} = await start(t);
  for (const {name, ...options} of [viewports[0], viewports[1], viewports[2]]) {
    await post('/screen?force=1', portrait);
    const page = await open(t, base, options);
    await page.getByRole('button', {name:'OK', exact:true}).waitFor();
    await waitForBoard(page, [675, 1200], [[60, 60], [615, 1020], [337, 1120]], [LIGHT, LIGHT, BLUE], name);
    await waitForCrispCanvas(page, name);
    assertFullScreen(await backing(page), name);
    assertOnScreen(await box(page, '#caption'), page, name + ': caption');
    assert.ok(await painted(page, '#caption'), name + ': caption is not painted');
    assert.deepEqual(page.errors, [], name);
    await page.context().close();
  }
});

test('6. a viewport change on the same unanswered screen redraws the canvas and keeps caption, focus and state', async t => {
  const {base, post, state} = await start(t);
  await post('/screen?force=1', question);
  const page = await open(t, base, {...PC, deviceScaleFactor:2});
  const yes = page.getByRole('button', {name:'はい', exact:true});
  await yes.waitFor();
  await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], 'start');
  const {revision} = await state();
  const events = await page.evaluate(() => globalThis.__screenEvents);
  assert.ok(events >= 1, 'the screen event counter is not working');
  // Mark the live nodes so a re-render of the screen would be noticed.
  await page.evaluate(() => { for (const b of document.querySelectorAll('#buttons button')) b.__e2eMark = true; });
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'はい', 'Tab must focus the first answer');
  for (const size of [{width:390, height:844}, {width:844, height:390}, {width:1600, height:900}, {width:1280, height:720}]) {
    const label = size.width + 'x' + size.height;
    await page.setViewportSize(size);
    await waitForCrispCanvas(page, label);
    await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], label);
    assertFullScreen(await backing(page), label);
    assertOnScreen(await box(page, '#caption'), page, label + ': caption');
    assert.ok(await painted(page, '#caption'), label + ': caption is not painted');
    assertOnScreen(await box(page, 'button:focus'), page, label + ': focused button');
    assert.deepEqual(await page.evaluate(() => ({text:document.activeElement?.textContent, mark:document.activeElement?.__e2eMark === true, visible:document.activeElement?.matches(':focus-visible'),
      enabled:[...document.querySelectorAll('#buttons button')].map(b => !b.disabled && b.__e2eMark === true)})),
    {text:'はい', mark:true, visible:true, enabled:[true, true]}, label + ': focus or unanswered buttons were lost');
    assert.equal(await page.evaluate(() => globalThis.__screenEvents), events, label + ': a new screen event was received');
    const now = await state();
    assert.equal(now.revision, revision, label);
    assert.equal(now.pressed, null, label + ': the screen must stay unanswered');
  }
  const wait = fetch(base + '/wait?timeout=5', {headers:{'X-Faceboard':'1'}});
  await page.keyboard.press('Enter');
  assert.deepEqual(await (await wait).json(), {screenId:'fullscreen-check', buttonId:'yes'}, 'the kept screen still answers after resizing');
  assert.deepEqual(page.errors, []);
});

test('7. a delayed first SSE screen never shows an old HTML face or a blank Canvas after JS is ready', async t => {
  const {base, post} = await start(t);
  await post('/screen?force=1', question);
  const context = await browser.newContext({...PC, reducedMotion:'reduce'});
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  let release;
  const gate = new Promise(resolve => {release = resolve;});
  await page.route('**/events', async route => {await gate; await route.continue();});
  // The pending EventSource does not stop HTML/JS loading.
  await page.goto(base);
  try {
    assert.equal(await page.locator('#face, .avatar, .eyes, .mouth').count(), 0);
    assert.equal(await page.getByRole('region', {name:'Assistant'}).count(), 1);
    assert.equal(await page.locator('#connection').textContent(), '接続中…');
    assert.equal(await page.locator('#caption').textContent(), '接続中…');
    // The idle design paints this center color before receiving any server data.
    await waitForBoard(page, [1200, 675], [[600, 337]], [[248, 250, 250, 255]], 'startup');
    await waitForCrispCanvas(page, 'startup');
    assertFullScreen(await backing(page), 'startup');
    assert.equal(await page.getByRole('button').count(), 1);
    assert.equal(await page.getByRole('button',{name:'設定',exact:true}).count(),1,'settings remain available before the connection');
    assert.equal(await page.locator('#face-state').textContent(), 'idle');
  } finally { release(); }
  await page.getByRole('button', {name:'はい', exact:true}).waitFor();
  await waitForBoard(page, [1200, 675], card, [LIGHT, LIGHT], 'connected');
  assert.equal(await page.locator('#connection').textContent(), '');
  assert.equal(await page.locator('#caption').textContent(), question.caption);
  assert.deepEqual(errors, []);
});
