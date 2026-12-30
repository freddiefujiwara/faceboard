// 04A3: independent end-to-end checks in real Chromium.
// Covers viewports and zoom, SSE reconnect and state restore, keyboard-only
// operation, multi-tab consistency and long Japanese text. Run with
// `npm run test:browser` (set CHROMIUM_PATH to use a specific browser binary).
import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createFaceboard} from '../src/server.js';
import {chromium} from 'playwright';

const example = JSON.parse(await readFile(new URL('../examples/yes-no.json', import.meta.url), 'utf8'));
let browser;
before(async () => {
  browser = await chromium.launch({headless:true, ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {}), args:['--no-sandbox']});
});
after(() => browser?.close());

async function start(t, options = {}, port = 0) {
  const app = createFaceboard(options);
  app.server.listen(port, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const post = (route, data) => fetch(base + route, {method:'POST', headers:{'Content-Type':'application/json', 'X-Faceboard':'1'}, body:JSON.stringify(data)});
  const state = async () => (await fetch(base + '/state')).json();
  return {app, base, post, state};
}
async function open(t, base, options = {}) {
  const context = await browser.newContext(options);
  t.after(() => context.close());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', err => page.errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') page.errors.push(msg.text()); });
  await page.goto(base);
  await online(page);
  return page;
}
const online = page => page.waitForFunction(() => document.querySelector('#connection').textContent === '' && document.querySelector('#board').width > 0);
const caption = page => page.locator('#caption').textContent();
const faceState = page => page.locator('#face-state').textContent();
// Elements that must stay fully on screen and never cause sideways scrolling.
async function layoutReport(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const box = el => { const r = el.getBoundingClientRect(); return {left:r.left, top:r.top, right:r.right, bottom:r.bottom, width:r.width, height:r.height}; };
    const visible = el => !el.closest('[hidden]') && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 1;
    const items = [...document.querySelectorAll('#board, #caption, #buttons button')].filter(visible)
      .map(el => ({name: el.id || 'button:' + el.textContent.slice(0, 12), ...box(el)}));
    return {vw, vh, scrollWidth: document.scrollingElement.scrollWidth, scrollHeight: document.scrollingElement.scrollHeight, items};
  });
}
function assertInside(report, label) {
  assert.ok(report.scrollWidth <= report.vw, label + ': page scrolls sideways (' + report.scrollWidth + ' > ' + report.vw + ')');
  assert.ok(report.scrollHeight <= report.vh, label + ': page scrolls vertically (' + report.scrollHeight + ' > ' + report.vh + ')');
  for (const item of report.items) {
    assert.ok(item.left >= -0.5 && item.right <= report.vw + 0.5 && item.top >= -0.5 && item.bottom <= report.vh + 0.5,
      label + ': ' + item.name + ' is outside the ' + report.vw + 'x' + report.vh + ' viewport ' + JSON.stringify(item));
  }
}
// Fraction of sampled canvas pixels that differ from the first pixel; > 0 means something is drawn.
const inked = page => page.locator('#board').evaluate(c => {
  const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let differ = 0, total = 0;
  for (let i = 0; i < data.length; i += 4 * 97) { total++; if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) > 30) differ++; }
  return differ / total;
});
const idle = {faceboard:1, layout:'face'};
// Renderer-agnostic board mapping: the 1200x675 board is fitted and centred in
// the canvas backing store, whatever its size or device pixel ratio.
const FIT = `const s=Math.min(c.width/1200,c.height/675),ox=(c.width-1200*s)/2,oy=(c.height-675*s)/2;`;
// Waits until the canvas shows the light #F2F2F2 card of examples/yes-no.json at board (70, 70).
const questionDrawn = page => page.waitForFunction(new Function(`const c=document.querySelector('#board');if(!c.width)return false;${FIT}
  const d=c.getContext('2d').getImageData(Math.round(ox+70*s),Math.round(oy+70*s),1,1).data;return d[0]===242&&d[1]===242&&d[2]===242&&d[3]===255;`));

const viewports = [
  {name:'phone portrait 100%', viewport:{width:390, height:844}, deviceScaleFactor:3, isMobile:true, hasTouch:true},
  {name:'phone landscape 100%', viewport:{width:844, height:390}, deviceScaleFactor:3, isMobile:true, hasTouch:true},
  {name:'PC 100%', viewport:{width:1280, height:720}, deviceScaleFactor:1},
  // Browser zoom 200% halves the CSS viewport and doubles the device pixel ratio.
  {name:'PC 200%', viewport:{width:640, height:360}, deviceScaleFactor:2},
  {name:'phone portrait 200%', viewport:{width:195, height:422}, deviceScaleFactor:6, isMobile:true, hasTouch:true},
];

test('1. phone portrait/landscape and PC, 100% and 200% zoom: initial board and question stay on screen', async t => {
  const {base, post} = await start(t);
  for (const {name, ...options} of viewports) {
    await post('/screen?force=1', idle);
    const page = await open(t, base, options);
    assert.equal(await faceState(page), 'idle', name);
    assert.ok(await inked(page) > 0.05, name + ': initial board is blank');
    assert.equal(await page.getByRole('region', {name:'Assistant'}).count(), 1, name);
    assertInside(await layoutReport(page), name + ' initial');
    assert.equal((await post('/screen?force=1', example)).status, 200);
    await page.getByRole('button', {name:'はい', exact:true}).waitFor();
    await questionDrawn(page);
    assertInside(await layoutReport(page), name + ' question');
    for (const label of ['はい', 'いいえ']) {
      const box = await page.getByRole('button', {name:label, exact:true}).boundingBox();
      assert.ok(box.height >= 44 && box.width >= 44, name + ': ' + label + ' button is smaller than a 44px touch target ' + JSON.stringify(box));
    }
    assert.deepEqual(page.errors, [], name);
    await page.context().close();
  }
});

test('2. SSE disconnect: reconnects after a server restart and a tab reload, restoring the saved screen', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'faceboard-e2e-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const stateFile = path.join(dir, 'screen.json');
  const first = await start(t, {stateFile});
  const port = first.app.server.address().port;
  const screen = {...example, id:'restore-check', caption:'再起動しても残る質問'};
  assert.equal((await first.post('/screen', screen)).status, 200);
  const page = await open(t, first.base);
  await page.getByRole('button', {name:'はい', exact:true}).waitFor();
  assert.equal(await page.getByRole('button', {name:'はい', exact:true}).isEnabled(), true);

  await first.app.close();
  const banner = page.getByRole('status').filter({hasText:'接続が切れました'});
  await banner.waitFor();
  assert.equal(await page.getByRole('button', {name:'はい', exact:true}).isDisabled(), true, 'buttons must be disabled while offline');
  assert.equal(await caption(page), '接続が切れました。再接続中…', 'connection status replaces the caption while offline');
  assert.equal(await page.locator('#caption').getAttribute('aria-live'),'off');
  assertInside(await layoutReport(page), 'offline banner');

  const navigation=page.waitForEvent('framenavigated',{predicate:frame=>frame===page.mainFrame(),timeout:15000});
  const second = await start(t, {stateFile}, port);
  await navigation; // a new instance reloads assets, no manual refresh required
  await banner.waitFor({state:'hidden', timeout:15000});
  await page.waitForFunction(() => !document.querySelector('#buttons button')?.disabled);
  assert.equal(await caption(page), '再起動しても残る質問');
  assert.equal(await page.locator('#screen').getAttribute('data-layout'), 'content');
  assert.equal(await faceState(page), 'speaking');
  const restored = await second.state();
  assert.equal(restored.screen.id, 'restore-check');
  assert.equal(restored.pressed, null, 'a restart starts a new interaction');
  const wait = fetch(second.base + '/wait?timeout=5', {headers:{'X-Faceboard':'1'}});
  await page.getByRole('button', {name:'はい', exact:true}).click();
  assert.deepEqual(await (await wait).json(), {screenId:'restore-check', buttonId:'yes'}, 'a press after reconnect reaches wait');

  await page.reload(); await online(page);
  assert.equal(await caption(page), '再起動しても残る質問');
  assert.equal(await page.getByRole('button', {name:'はい', exact:true}).isDisabled(), true, 'the answered question stays answered after reload');
  assert.deepEqual(page.errors.filter(e => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e)), []);
});

test('3. keyboard only: Tab reaches each button with a visible focus ring, Enter and Space answer', async t => {
  const {base, post} = await start(t);
  for (const [key, expected] of [['Enter', 'yes'], [' ', 'no']]) {
    assert.equal((await post('/screen?force=1', {...example, id:'keyboard-' + expected})).status, 200);
    const page = await open(t, base, {viewport:{width:1280, height:720}});
    await page.getByRole('button', {name:'はい', exact:true}).waitFor();
    const order = [];
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => document.activeElement?.textContent ?? ''));
    }
    assert.deepEqual(order, ['はい', 'いいえ'], 'Tab order follows the buttons');
    if (expected === 'yes') await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), expected === 'yes' ? 'はい' : 'いいえ');
    const ring = await page.evaluate(() => {
      const el = document.activeElement, s = getComputedStyle(el), r = el.getBoundingClientRect();
      return {focusVisible: el.matches(':focus-visible'), style: s.outlineStyle, width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset), left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight};
    });
    assert.equal(ring.focusVisible, true);
    assert.notEqual(ring.style, 'none', 'focus ring must be drawn');
    assert.ok(ring.width >= 2, 'focus ring is at least 2px');
    const reach = ring.width + ring.offset;
    assert.ok(ring.left - reach >= 0 && ring.right + reach <= ring.vw && ring.bottom + reach <= ring.vh, 'focus ring is not clipped by the viewport ' + JSON.stringify(ring));
    const wait = fetch(base + '/wait?timeout=5', {headers:{'X-Faceboard':'1'}});
    await page.keyboard.press(key);
    assert.deepEqual(await (await wait).json(), {screenId:'keyboard-' + expected, buttonId:expected});
    await page.waitForFunction(() => [...document.querySelectorAll('#buttons button')].every(b => b.disabled));
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
});

test('4. multiple tabs: updates and the first answer stay consistent across tabs', async t => {
  const {base, post, state} = await start(t);
  const tabs = [];
  for (let i = 0; i < 3; i++) tabs.push(await open(t, base, {viewport:{width:1024, height:640}}));
  const id = (await state()).screen.id;
  for (const s of ['listening', 'thinking', 'speaking', 'thinking', 'idle', 'speaking']) {
    assert.equal((await post('/status', {id, face:{state:s}, caption:'状態 ' + s})).status, 200);
  }
  for (const tab of tabs) await tab.waitForFunction(() => document.querySelector('#face-state').textContent === 'speaking' && document.querySelector('#caption').textContent === '状態 speaking');
  for (let i = 1; i <= 5; i++) assert.equal((await post('/screen?force=1', {...example, id:'multi-' + i, caption:'質問 ' + i})).status, 200);
  for (const tab of tabs) {
    await tab.waitForFunction(() => document.querySelector('#caption').textContent === '質問 5');
    await tab.getByRole('button', {name:'はい', exact:true}).waitFor();
  }
  const wait = fetch(base + '/wait?timeout=5', {headers:{'X-Faceboard':'1'}});
  await tabs[1].getByRole('button', {name:'いいえ', exact:true}).click();
  assert.deepEqual(await (await wait).json(), {screenId:'multi-5', buttonId:'no'});
  for (const tab of tabs) await tab.waitForFunction(() => [...document.querySelectorAll('#buttons button')].every(b => b.disabled));
  const current = await state();
  const late = await post('/press', {screenId:'multi-5', revision:current.revision, buttonId:'yes'});
  assert.equal(late.status, 409, 'a second answer from another tab is rejected');
  assert.deepEqual((await state()).pressed, {screenId:'multi-5', buttonId:'no'});
  const stale = await post('/press', {screenId:'multi-4', revision:current.revision, buttonId:'yes'});
  assert.equal(stale.status, 409, 'an answer to an older screen is rejected');
  await tabs[2].reload(); await online(tabs[2]);
  assert.equal(await caption(tabs[2]), '質問 5');
  assert.equal(await tabs[2].getByRole('button', {name:'はい', exact:true}).isDisabled(), true);
  const shots = await Promise.all(tabs.map(tab => tab.locator('#board').evaluate(c => c.toDataURL())));
  assert.equal(new Set(shots).size, 1, 'every tab draws the same board');
  for (const tab of tabs) assert.deepEqual(tab.errors, []);
});

test('5. long captions, labels and Japanese board text wrap inside their frames', async t => {
  const {base, post} = await start(t);
  const japanese = '今日の予約は午前中に三件、午後に二件あります。担当者の確認が必要な項目は、仕入れ先への発注と店内の掲示物の更新です。';
  const longCaption = ('https://example.invalid/' + 'a'.repeat(300) + japanese.repeat(40)).slice(0, 2000);
  const longLabel = ('ID:' + 'X'.repeat(40) + 'はい、その内容で進めてください。確認が済んだら担当者に連絡します。'.repeat(4)).slice(0, 120);
  const boardText = japanese.repeat(3).slice(0, 200);
  const screen = {faceboard:1, id:'long-text', layout:'content', caption:longCaption,
    board:{schema:1, demo:true, orientation:'landscape', objects:[
      {id:'bg', type:'rect', x:0, y:0, w:1200, h:675, color:'#FFFFFF'},
      {id:'body', type:'text', x:100, y:100, w:400, h:32, color:'#000000', text:boardText},
    ]},
    buttons:[{id:'long', label:longLabel}, {id:'short', label:'いいえ'}]};
  for (const options of [{viewport:{width:390, height:844}, deviceScaleFactor:3, isMobile:true, hasTouch:true}, {viewport:{width:1280, height:720}}, {viewport:{width:640, height:360}, deviceScaleFactor:2}]) {
    const label = options.viewport.width + 'x' + options.viewport.height;
    assert.equal((await post('/screen?force=1', screen)).status, 200);
    const page = await open(t, base, options);
    await page.getByRole('button', {name:'いいえ', exact:true}).waitFor();
    await page.waitForFunction(new Function(`const c=document.querySelector('#board');if(!c.width)return false;${FIT}
      const d=c.getContext('2d').getImageData(Math.round(ox+100*s),Math.round(oy+100*s),Math.round(400*s),Math.round(40*s)).data;
      for(let i=0;i<d.length;i+=4)if(d[i]<128&&d[i+1]<128&&d[i+2]<128)return true;return false;`));
    assertInside(await layoutReport(page), label);
    const text = await page.locator('#caption').evaluate(el => ({scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, overflowY: getComputedStyle(el).overflowY}));
    assert.ok(text.scrollWidth <= text.clientWidth, label + ': caption overflows sideways ' + JSON.stringify(text));
    assert.ok(text.scrollHeight > text.clientHeight && text.overflowY === 'auto', label + ': a 2000-character caption scrolls inside its own box');
    const button = await page.locator('#buttons button').first().evaluate(el => ({scrollWidth: el.scrollWidth, clientWidth: el.clientWidth}));
    assert.ok(button.scrollWidth <= button.clientWidth, label + ': long button label overflows ' + JSON.stringify(button));
    // Board text (board x 100..500 from y 100, 32px lines): dark ink only inside that frame, on several lines.
    const ink = await page.locator('#board').evaluate(new Function('c', `${FIT}
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, tol = 2;
      let outside = 0, top = Infinity, bottom = -Infinity;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (data[i] < 128 && data[i + 1] < 128 && data[i + 2] < 128 && data[i + 3] > 128) {
          const bx = (x - ox) / s, by = (y - oy) / s;
          if (bx < 100 - tol || bx >= 500 + tol || by < 100 - tol) outside++; else { top = Math.min(top, by); bottom = Math.max(bottom, by); }
        }
      }
      return {outside, lines: Math.round((bottom - top) / 32)};`));
    assert.equal(ink.outside, 0, label + ': board text is drawn outside its frame');
    assert.ok(ink.lines >= 3, label + ': 200 Japanese characters wrap onto several lines (' + ink.lines + ')');
    assert.deepEqual(page.errors, [], label);
    await page.context().close();
  }
});
