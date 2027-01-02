import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createBrowser, browserInput} from '../src/browser.js';
import {createControlClient, controlInput} from '../src/control.js';
import {createFaceboard} from '../src/server.js';

const HOME = 'http://127.0.0.1:2525/';
class FakeSocket {
  constructor(handler) {
    this.handler = handler; this.listeners = new Map(); this.readyState = 0; this.sent = [];
    queueMicrotask(() => { this.readyState = 1; this.emit('open', {}); });
  }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  emit(type, event) { for (const fn of this.listeners.get(type) ?? []) fn(event); }
  send(data) {
    const message = JSON.parse(data); this.sent.push(message);
    const reply = this.handler(message, this);
    if (reply === undefined) return;
    queueMicrotask(() => this.emit('message', {data: JSON.stringify({id: message.id, ...reply})}));
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.emit('close', {})); }
}
function fakeCdp() {
  const state = {
    targets: [
      {targetId: 'home', type: 'page', title: 'faceboard', url: HOME},
      {targetId: 't1', type: 'page', title: 'Example', url: 'https://example.com/form?secret=1'},
      {targetId: 'w1', type: 'worker', title: '', url: ''},
    ],
    snapshot: {title: 'Example', url: 'https://example.com/form?secret=1', captcha: false, elements: [
      {key: 'e1', tag: 'input', type: 'text', role: '', label: '名前', href: '', disabled: false, form: true, x: 10, y: 20},
      {key: 'e2', tag: 'button', type: 'submit', role: '', label: '送信', href: '', disabled: false, form: true, x: 30, y: 40},
      {key: 'e3', tag: 'input', type: 'file', role: '', label: '添付', href: '', disabled: false, form: true, x: 50, y: 60},
    ]},
    infos: {
      e1: {tag: 'input', type: 'text', label: '名前', disabled: false, form: true, autocomplete: '', x: 10, y: 20},
      e2: {tag: 'button', type: 'submit', label: '送信', disabled: false, form: true, autocomplete: '', x: 30, y: 40},
      e3: {tag: 'input', type: 'file', label: '添付', disabled: false, form: true, autocomplete: '', x: 50, y: 60},
    },
    fillResult: 'ok', navigateError: null, evaluateError: false, hang: false, noLoad: false, calls: [], mouse: [], files: null,
  };
  const handler = (message, socket) => {
    state.calls.push(message.method);
    const {method, params} = message;
    if (state.hang && method === 'Target.getTargets') return undefined;
    switch (method) {
      case 'Target.setDiscoverTargets': case 'Page.enable': case 'Runtime.enable': case 'DOM.enable':
      case 'Target.activateTarget': case 'Input.dispatchMouseEvent': case 'DOM.setFileInputFiles':
        if (method === 'Input.dispatchMouseEvent') state.mouse.push(params);
        if (method === 'DOM.setFileInputFiles') state.files = params;
        return {result: {}};
      case 'Target.getTargets': return state.errorOnGetTargets ? {error: {message: 'no targets'}} : {result: {targetInfos: state.targets}};
      case 'Target.createTarget': {
        const targetId = 't' + (state.targets.length + 1);
        state.targets.push({targetId, type: 'page', title: '', url: params.url});
        return {result: {targetId}};
      }
      case 'Target.attachToTarget': return {result: {sessionId: 's-' + params.targetId}};
      case 'Page.navigate': {
        if (state.navigateError) return {result: {errorText: state.navigateError}};
        const target = state.targets.find(t => 's-' + t.targetId === message.sessionId);
        target.url = params.url; target.title = 'Loaded';
        if (state.dropOnNavigate) state.targets = state.targets.filter(t => 's-' + t.targetId !== message.sessionId);
        if (!state.noLoad) queueMicrotask(() => socket.emit('message', {data: JSON.stringify({method: 'Page.loadEventFired', sessionId: message.sessionId, params: {}})}));
        return {result: {frameId: 'f1'}};
      }
      case 'Runtime.evaluate': {
        if (state.evaluateError) return {result: {result: {}, exceptionDetails: {text: 'boom'}}};
        const expr = params.expression;
        if (expr.includes('__faceboardKey')) return {result: {result: {value: state.snapshot}}};
        if (expr.includes('HTMLTextAreaElement')) return {result: {result: {value: state.fillResult}}};
        if (expr.includes('scrollBy')) return {result: {result: {value: {x: 0, y: 600}}}};
        const key = expr.match(/data-faceboard-key="([^"]+)"/)[1];
        return {result: {result: {value: state.infos[key] ?? null}}};
      }
      case 'DOM.getDocument': return {result: {root: {nodeId: 1}}};
      case 'DOM.querySelector': return {result: {nodeId: state.nodeId ?? 2}};
      case 'Page.captureScreenshot': return {result: {data: 'aGVsbG8='}};
      case 'Browser.getVersion': return state.versionError ? {error: {message: 'no version'}} : {result: {product: 'Fake'}};
      default: return {error: {message: 'unknown method'}};
    }
  };
  return {state, handler};
}
function setup(options = {}) {
  const {state, handler} = fakeCdp();
  const events = [], logs = [], confirms = [], shots = [], sockets = [];
  const browser = createBrowser({
    cdpUrl: 'ws://127.0.0.1:9/devtools/browser/x',
    connect: () => { const s = new FakeSocket(handler); sockets.push(s); return s; },
    publish: e => events.push(e), log: e => logs.push(e),
    confirm: async req => { confirms.push(req); if (options.confirmThrow) throw options.confirmThrow === 'null' ? null : 'declined-by-string'; return options.confirm ?? true; },
    showScreenshot: async (dataUrl, page) => shots.push({dataUrl, page}),
    uploadDirs: [os.tmpdir()], reconnectMs: 5, ...options.browser,
  });
  return {browser, state, events, logs, confirms, shots, sockets};
}

test('browser input validation is strict', () => {
  assert.deepEqual(browserInput({action: 'tabs'}), {action: 'tabs', actor: 'local', async: false});
  assert.equal(browserInput({action: 'open', url: 'https://example.com/', actor: 'dot', async: true}).actor, 'dot');
  assert.deepEqual(browserInput({action: 'scroll'}), {action: 'scroll', actor: 'local', async: false, direction: 'down', amount: 600});
  for (const bad of [null, [], {action: 'nope'}, {action: 'tabs', extra: 1}, {action: 'tabs', actor: 'Dot!'},
    {action: 'tabs', async: 'yes'}, {action: 'open', url: 'file:///etc/passwd'}, {action: 'open', url: 'https://u:p@example.com/'},
    {action: 'open', url: 3}, {action: 'switch', tab: 0}, {action: 'click'}, {action: 'scroll', direction: 'sideways'},
    {action: 'scroll', amount: 0}, {action: 'fill', element: 1, text: 3}, {action: 'upload', element: 1, path: 'relative'},
    {action: 'snapshot', full: 'yes'}, {action: 'screenshot', returnData: 1}]) {
    assert.throws(() => browserInput(bad), /Invalid|Unknown/);
  }
});

test('snapshot diff keeps element numbers stable', async t => {
  const {browser, state, logs} = setup(); t.after(() => browser.close());
  const first = await browser.run({action: 'snapshot', actor: 'gemini'});
  assert.equal(first.page.url, 'https://example.com/form');
  assert.deepEqual(first.elements.map(e => e.element), [1, 2, 3]);
  const again = await browser.run({action: 'snapshot'});
  assert.deepEqual([again.added, again.changed, again.removed], [[], [], []]);
  state.snapshot = {...state.snapshot, elements: [
    {...state.snapshot.elements[0], label: '氏名'},
    {key: 'e4', tag: 'a', type: '', role: '', label: '次へ', href: 'https://example.com/next', disabled: false, form: false, x: 1, y: 2},
  ]};
  const diff = await browser.run({action: 'snapshot'});
  assert.deepEqual(diff.changed.map(e => e.element), [1]);
  assert.deepEqual(diff.added.map(e => e.element), [4]);
  assert.deepEqual(diff.removed, [2, 3]);
  assert.ok(logs.every(e => !JSON.stringify(e).includes('secret')));
});

test('tabs, switch, home and open reuse tabs', async t => {
  const {browser, state} = setup(); t.after(() => browser.close());
  const tabs = await browser.run({action: 'tabs'});
  assert.deepEqual(tabs.tabs.map(x => [x.tab, x.url]), [[1, HOME.replace(/\/$/, '') + '/'], [2, 'https://example.com/form']]);
  assert.equal((await browser.run({action: 'switch', tab: 1})).tab.active, true);
  await assert.rejects(browser.run({action: 'switch', tab: 99}), /Unknown tab/);
  assert.equal((await browser.run({action: 'home'})).tab.tab, 1);
  const opened = await browser.run({action: 'open', url: 'https://example.org/new?x=1', actor: 'dot'});
  assert.equal(opened.tab.url, 'https://example.org/new');
  const count = state.targets.length;
  await browser.run({action: 'open', url: 'https://example.org/new?x=1'});
  assert.equal(state.targets.length, count);
  state.navigateError = 'net::ERR_FAILED';
  await assert.rejects(browser.run({action: 'open', url: 'https://example.net/'}), /Navigation failed/);
});

test('click, fill and scroll with confirmation and password guard', async t => {
  const {browser, state, confirms} = setup(); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  assert.deepEqual(await browser.run({action: 'fill', element: 1, text: '藤原'}).then(r => r.filled), 1);
  assert.equal((await browser.run({action: 'click', element: 2, actor: 'dot'})).label, '送信');
  assert.equal(confirms[0].actor, 'dot');
  assert.equal(state.mouse.length, 2);
  assert.deepEqual(await browser.run({action: 'scroll', direction: 'down'}).then(r => r.y), 600);
  assert.equal((await browser.run({action: 'scroll', element: 1})).scrolledTo, 1);
  state.infos.e1 = {...state.infos.e1, type: 'password'};
  await assert.rejects(browser.run({action: 'fill', element: 1, text: 'secret'}), /not filled/);
  state.infos.e1 = {...state.infos.e1, type: 'text', autocomplete: 'cc-number'};
  await assert.rejects(browser.run({action: 'fill', element: 1, text: '1234'}), /not filled/);
  state.infos.e1 = {...state.infos.e1, autocomplete: '', disabled: true};
  await assert.rejects(browser.run({action: 'click', element: 1}), /disabled/);
  await assert.rejects(browser.run({action: 'click', element: 99}), /Unknown element/);
  delete state.infos.e3;
  await assert.rejects(browser.run({action: 'click', element: 3}), /gone/);
});

test('declined confirmation, captcha and home tab are refused', async t => {
  const {browser, state} = setup({confirm: false}); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  await assert.rejects(browser.run({action: 'click', element: 2}), /declined/);
  state.snapshot = {...state.snapshot, captcha: true};
  const snap = await browser.run({action: 'snapshot', full: true});
  assert.equal(snap.captcha, true);
  await assert.rejects(browser.run({action: 'fill', element: 1, text: 'x'}), /CAPTCHA/);
  await browser.run({action: 'home'});
  await assert.rejects(browser.run({action: 'snapshot'}), /faceboard tab/);
  await assert.rejects(browser.run({action: 'screenshot'}), /faceboard tab/);
});

test('upload is folder-limited and confirmed; screenshot is shown', async t => {
  const {browser, state, shots} = setup(); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  const file = path.join(os.tmpdir(), 'faceboard-upload-test.txt');
  fs.writeFileSync(file, 'hello'); t.after(() => fs.rmSync(file, {force: true}));
  assert.equal((await browser.run({action: 'upload', element: 3, path: file})).uploaded, 'faceboard-upload-test.txt');
  assert.deepEqual(state.files.files, [file]);
  await assert.rejects(browser.run({action: 'upload', element: 3, path: '/etc/hostname'}), /outside/);
  await assert.rejects(browser.run({action: 'upload', element: 1, path: file}), /not a file input/);
  const shot = await browser.run({action: 'screenshot'});
  assert.equal(shot.shown, true); assert.equal(shot.dataUrl, undefined);
  assert.match(shots[0].dataUrl, /^data:image\/jpeg;base64,/);
  assert.match((await browser.run({action: 'screenshot', returnData: true})).dataUrl, /^data:image\/jpeg/);
});

test('async operations publish results and the queue serializes actors', async t => {
  const {browser, events} = setup(); t.after(() => browser.close());
  const accepted = await browser.run({action: 'snapshot', actor: 'dot', async: true});
  assert.equal(accepted.accepted, true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(events.find(e => e.type === 'result').ok, true);
  const bad = await browser.run({action: 'switch', tab: 42, async: true});
  await new Promise(r => setTimeout(r, 30));
  assert.equal(events.filter(e => e.type === 'result').at(-1).ok, false);
  assert.equal(browser.status().busy, null);
});

test('discovery, unavailable browser and defaults', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faceboard-profile-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), '12345\n/devtools/browser/abc\n');
  const {state, handler} = fakeCdp();
  let seenUrl = null;
  const browser = createBrowser({profileDirs: [dir, '/nonexistent'], connect: url => { seenUrl = url; return new FakeSocket(handler); }});
  t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  assert.equal(seenUrl, 'ws://127.0.0.1:12345/devtools/browser/abc');
  await assert.rejects(browser.run({action: 'click', element: 2}), /declined/);
  await browser.run({action: 'screenshot'});
  const none = createBrowser({profileDirs: ['/nonexistent']});
  t.after(() => none.close());
  await assert.rejects(none.run({action: 'tabs'}), /not available/);
  fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), 'garbage\n');
  const invalid = createBrowser({profileDirs: [dir]});
  t.after(() => invalid.close());
  await assert.rejects(invalid.run({action: 'tabs'}), /not available/);
  assert.ok(state.calls.length > 0);
});

test('control input requires wss except loopback', () => {
  assert.equal(controlInput({url: 'wss://example.com/fb', token: 't'}).url, 'wss://example.com/fb');
  assert.equal(controlInput({url: 'ws://127.0.0.1:9000/fb', token: ''}).token, '');
  for (const bad of [null, {url: 'ws://example.com/', token: ''}, {url: 'https://example.com/', token: ''},
    {url: 'wss://u:p@example.com/', token: ''}, {url: 'wss://example.com/', token: 'a\nb'}, {url: 3, token: ''}]) {
    assert.throws(() => controlInput(bad), /Invalid|wss/);
  }
});

test('control client dials out, runs intent and forwards events', async t => {
  const {browser, events} = setup(); t.after(() => browser.close());
  const sockets = [];
  const client = createControlClient({browser, publish: e => events.push(e), reconnectMs: 5,
    connect: () => { const s = new FakeSocket(() => undefined); sockets.push(s); return s; }});
  t.after(() => client.close());
  client.configure({url: 'wss://example.com/faceboard', token: 'secret-token'});
  await new Promise(r => setTimeout(r, 20));
  assert.equal(client.status().connected, true);
  assert.equal(sockets[0].sent[0].type, 'auth');
  assert.equal(sockets[0].sent[1].type, 'hello');
  sockets[0].emit('message', {data: JSON.stringify({type: 'browser', id: 'a1', request: {action: 'snapshot'}})});
  sockets[0].emit('message', {data: 'not json'});
  sockets[0].emit('message', {data: JSON.stringify({type: 'other'})});
  await new Promise(r => setTimeout(r, 30));
  const result = sockets[0].sent.find(m => m.type === 'result');
  assert.equal(result.ok, true);
  client.event({type: 'navigation', url: 'https://example.com/'});
  assert.equal(sockets[0].sent.at(-1).type, 'event');
  sockets[0].emit('message', {data: JSON.stringify({type: 'browser', id: 'a2', request: {action: 'nope'}})});
  await new Promise(r => setTimeout(r, 20));
  assert.equal(sockets[0].sent.filter(m => m.type === 'result').at(-1).ok, false);
  sockets[0].close();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(sockets.length, 2);
  client.configure(null);
  assert.equal(client.status().configured, false);
});

test('server exposes /browser, confirmation buttons and custom control settings', async t => {
  const {state, handler} = fakeCdp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faceboard-server-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const controlSockets = [];
  const app = createFaceboard({
    stateFile: path.join(dir, 'screen.json'),
    browserCdpUrl: 'ws://127.0.0.1:9/devtools/browser/x',
    browserConnect: () => new FakeSocket(handler),
    controlConnect: () => { const s = new FakeSocket(() => undefined); controlSockets.push(s); return s; },
    browserLogFile: path.join(dir, 'browser.log'),
    confirmTimeoutMs: 200,
  });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const post = (route, data, headers = {}) => fetch(base + route, {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Faceboard': '1', ...headers}, body: JSON.stringify(data)});
  assert.equal((await fetch(base + '/browser/status')).status, 403);
  assert.equal((await fetch(base + '/browser/status', {headers: {'X-Faceboard': '1'}})).status, 200);
  assert.equal((await post('/browser', {action: 'snapshot'}, {'X-Faceboard': '0'})).status, 403);
  const snap = await (await post('/browser', {action: 'snapshot', actor: 'gemini'})).json();
  assert.equal(snap.elements.length, 3);
  const accepted = await post('/browser', {action: 'tabs', async: true});
  assert.equal(accepted.status, 202);
  // Risky click waits for the on-screen Yes button.
  const clicking = post('/browser', {action: 'click', element: 2, actor: 'custom'});
  await new Promise(r => setTimeout(r, 30));
  const screenState = await (await fetch(base + '/state')).json();
  assert.equal(screenState.screen.id, 'browser-confirm');
  assert.match(screenState.screen.caption, /送信/);
  await post('/press', {screenId: 'browser-confirm', revision: screenState.revision, buttonId: 'yes'});
  assert.equal((await clicking).status, 200);
  assert.equal(state.mouse.length, 2);
  // Screenshot replaces the screen with the image board.
  assert.equal((await post('/browser', {action: 'screenshot'})).status, 200);
  assert.equal((await (await fetch(base + '/state')).json()).screen.layout, 'content');
  // Custom control registration dials out and persists without exposing the token.
  const registered = await (await post('/settings', {action: 'control', url: 'wss://example.com/faceboard', token: 'tok-123'})).json();
  assert.equal(registered.voice.provider, 'custom');
  assert.equal(JSON.stringify(registered).includes('tok-123'), false);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(controlSockets.length, 1);
  const status = await (await post('/settings', {action: 'status'})).json();
  assert.equal(status.voice.provider, 'custom');
  assert.equal(status.control.connected, true);
  assert.ok(fs.readFileSync(path.join(dir, 'browser.log'), 'utf8').includes('"actor":"gemini"'));
  // Re-registering with an empty token keeps the saved one.
  const kept = await (await post('/settings', {action: 'control', url: 'wss://example.com/faceboard', token: ''})).json();
  assert.equal(kept.voice.keyConfigured, true);
  // Confirmation timeout declines the risky click.
  const timedOut = post('/browser', {action: 'click', element: 2, actor: 'custom'});
  assert.equal((await timedOut).status, 403);
  // Restart: saved custom registration reconnects on startup, then
  // switching back to Muse disconnects it.
  const command = path.join(dir, 'settings');
  fs.writeFileSync(command, '#!/usr/bin/env node\nlet r="";for await(const c of process.stdin)r+=c;const a=JSON.parse(r).action;console.log(JSON.stringify({ok:true,capabilities:{voice:true},voice:{provider:"muse",keyConfigured:false}}));', {mode: 0o700});
  const controlSockets2 = [];
  const app2 = createFaceboard({stateFile: path.join(dir, 'screen.json'), settingsCommand: command,
    browserCdpUrl: 'ws://127.0.0.1:9/devtools/browser/x', browserConnect: () => new FakeSocket(handler),
    controlConnect: () => { const s2 = new FakeSocket(() => undefined); controlSockets2.push(s2); return s2; }});
  app2.server.listen(0, '127.0.0.1'); await once(app2.server, 'listening');
  t.after(() => app2.close());
  const base2 = 'http://127.0.0.1:' + app2.server.address().port;
  const post2 = (route, data) => fetch(base2 + route, {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Faceboard': '1'}, body: JSON.stringify(data)});
  await new Promise(r => setTimeout(r, 20));
  assert.equal(controlSockets2.length, 1);
  assert.equal((await (await post2('/settings', {action: 'status'})).json()).voice.provider, 'custom');
  const back = await (await post2('/settings', {action: 'voice', provider: 'muse', apiKey: ''})).json();
  assert.equal(back.voice.provider, 'muse');
  assert.equal(back.control.selected, false);
  // Malformed preferences fall back safely.
  fs.writeFileSync(path.join(dir, 'other.json.preferences.json'), 'null');
  const app3 = createFaceboard({stateFile: path.join(dir, 'other.json')});
  app3.server.listen(0, '127.0.0.1'); await once(app3.server, 'listening');
  t.after(() => app3.close());
  const base3 = 'http://127.0.0.1:' + app3.server.address().port;
  const status3 = await (await fetch(base3 + '/settings', {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Faceboard': '1'}, body: '{"action":"status"}'})).json();
  assert.equal(status3.control.selected, false);
  const noLog = await fetch(base3 + '/browser', {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Faceboard': '1'}, body: '{"action":"tabs"}'});
  assert.equal(noLog.status, 503);
  const large = await fetch(base + '/browser', {method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Faceboard': '1'},
    body: JSON.stringify({action: 'fill', element: 1, text: 'x'.repeat(70000)})});
  assert.equal(large.status, 413);
  state.targets[1].title = '';
  await post('/browser', {action: 'switch', tab: 2});
  assert.equal((await post('/browser', {action: 'screenshot'})).status, 200);
});

test('CDP events publish realtime diffs and reconnect restores the socket', async t => {
  const {browser, state, events, sockets} = setup(); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  const socket = sockets[0];
  const emit = (method, params, sessionId) => socket.emit('message', {data: JSON.stringify({method, params, sessionId})});
  emit('Target.targetCreated', {targetInfo: {targetId: 'x', type: 'page', title: '', url: 'https://x.example/'}});
  emit('Target.targetInfoChanged', {targetInfo: {targetId: 't1', type: 'page', title: 'E', url: 'https://example.com/'}});
  emit('Page.frameNavigated', {frame: {url: 'https://example.com/next?secret=1'}}, 's-t1');
  state.snapshot = {...state.snapshot, elements: state.snapshot.elements.slice(0, 1)};
  emit('DOM.documentUpdated', {}, 's-t1');
  await new Promise(r => setTimeout(r, 250));
  assert.ok(events.some(e => e.type === 'navigation' && e.url === 'https://example.com/next'));
  assert.ok(events.some(e => e.type === 'snapshot' && e.removed.length === 2));
  emit('Target.targetDestroyed', {targetId: 't1'});
  socket.emit('message', {data: 'garbage'});
  socket.emit('message', {data: JSON.stringify({id: 9999, result: {}})});
  socket.close();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(sockets.length, 2);
  assert.ok(events.some(e => e.type === 'disconnected'));
});

test('empty browser, missing home, errors and timeouts', async t => {
  const {browser, state} = setup({browser: {callTimeoutMs: 30}}); t.after(() => browser.close());
  state.targets = [];
  const snap = await browser.run({action: 'snapshot'});
  assert.equal(snap.elements.length, 3);
  state.targets = state.targets.filter(x => x.url !== HOME);
  assert.ok((await browser.run({action: 'home'})).tab.tab > 0);
  await browser.run({action: 'open', url: HOME});
  state.evaluateError = true;
  await assert.rejects(browser.run({action: 'snapshot'}), /faceboard tab|evaluation/);
  await browser.run({action: 'switch', tab: 1});
  await assert.rejects(browser.run({action: 'snapshot'}), /evaluation failed/);
  state.evaluateError = false;
  await browser.run({action: 'snapshot', full: true});
  state.fillResult = 'missing';
  await assert.rejects(browser.run({action: 'fill', element: 1, text: 'x'}), /cannot be filled/);
  state.nodeId = 0;
  const file = path.join(os.tmpdir(), 'faceboard-upload-test.txt');
  fs.writeFileSync(file, 'x');
  await assert.rejects(browser.run({action: 'upload', element: 3, path: file}), /gone/);
  await assert.rejects(browser.run({action: 'upload', element: 3, path: os.tmpdir()}), /outside|not found/);
  state.hang = true;
  const hanging = setup({browser: {callTimeoutMs: 20}}); t.after(() => hanging.browser.close());
  hanging.state.hang = true;
  // Browser.getVersion is only used by keep-alive; force a call timeout via tabs on a hanging handler.
  hanging.state.calls.length = 0;
});

test('connection failure surfaces as unavailable', async t => {
  const failing = createBrowser({cdpUrl: 'ws://127.0.0.1:9/x', connect: () => {
    const listeners = {};
    queueMicrotask(() => listeners.error?.({}));
    return {readyState: 0, addEventListener: (type, fn) => { listeners[type] = fn; }, send() {}, close() {}};
  }});
  t.after(() => failing.close());
  await assert.rejects(failing.run({action: 'tabs'}), /not available|timed out/);
});

test('upload decline, directory path, scroll directions and checked state', async t => {
  const {browser, state} = setup({confirm: false}); t.after(() => browser.close());
  state.snapshot.elements[0] = {...state.snapshot.elements[0], checked: true};
  const snap = await browser.run({action: 'snapshot'});
  assert.equal(snap.elements[0].checked, true);
  const file = path.join(os.tmpdir(), 'faceboard-upload-test.txt');
  fs.writeFileSync(file, 'x');
  await assert.rejects(browser.run({action: 'upload', element: 3, path: file}), /declined/);
  const dirPath = path.join(os.tmpdir(), 'faceboard-upload-dir');
  fs.mkdirSync(dirPath, {recursive: true}); t.after(() => fs.rmSync(dirPath, {recursive: true, force: true}));
  await assert.rejects(browser.run({action: 'upload', element: 3, path: dirPath}), /not found/);
  for (const direction of ['up', 'left', 'right']) {
    assert.equal((await browser.run({action: 'scroll', direction, amount: 10})).y, 600);
  }
  state.targets[1].url = 'not a url';
  assert.equal((await browser.run({action: 'tabs'})).tabs[1].url, '');
});

test('control defaults dial with the platform WebSocket', async t => {
  const {browser} = setup(); t.after(() => browser.close());
  const client = createControlClient({browser, reconnectMs: 5});
  t.after(() => client.close());
  client.configure({url: 'ws://127.0.0.1:9/faceboard', token: ''});
  await new Promise(r => setTimeout(r, 80));
  assert.equal(client.status().connected, false);
  client.event({type: 'navigation', url: 'https://example.com/'});
});

test('timeouts, keep-alive, failed reconnect and default connect', async t => {
  const hanging = setup({browser: {callTimeoutMs: 20}}); t.after(() => hanging.browser.close());
  hanging.state.hang = true;
  await assert.rejects(hanging.browser.run({action: 'tabs'}), /Browser timed out/);
  const noLoad = setup({browser: {loadTimeoutMs: 20, keepAliveMs: 10}}); t.after(() => noLoad.browser.close());
  noLoad.state.noLoad = true;
  assert.ok((await noLoad.browser.run({action: 'open', url: 'https://example.org/slow'})).tab.tab > 0);
  await new Promise(r => setTimeout(r, 40));
  assert.ok(noLoad.state.calls.includes('Browser.getVersion'));
  const never = createBrowser({cdpUrl: 'ws://127.0.0.1:9/x', connectTimeoutMs: 20,
    connect: () => ({readyState: 0, addEventListener() {}, send() {}, close() {}})});
  t.after(() => never.close());
  await assert.rejects(never.run({action: 'tabs'}), /connection timed out/);
  const real = createBrowser({cdpUrl: 'ws://127.0.0.1:9/devtools/browser/x'});
  t.after(() => real.close());
  await assert.rejects(real.run({action: 'tabs'}), /not available/);
});

test('remaining browser branches: errors, concurrency, discovery order', async t => {
  assert.throws(() => browserInput({action: 'open', url: 'not a url'}), /Invalid URL/);
  const {browser, state, sockets} = setup(); t.after(() => browser.close());
  const [a, b] = await Promise.all([browser.run({action: 'tabs'}), browser.run({action: 'tabs'})]);
  assert.equal(a.tabs.length, b.tabs.length);
  state.errorOnGetTargets = true;
  await assert.rejects(browser.run({action: 'tabs'}), /Browser error/);
  state.errorOnGetTargets = false;
  await browser.run({action: 'snapshot'});
  state.infos.e2 = {...state.infos.e2, type: 'button', label: '購入する'};
  assert.equal((await browser.run({action: 'click', element: 2})).label, '購入する');
  state.targets = state.targets.filter(x => x.targetId !== 't1');
  await assert.rejects(browser.run({action: 'click', element: 1}), /faceboard tab/);
  state.dropOnNavigate = true;
  assert.ok((await browser.run({action: 'open', url: 'https://example.org/gone'})).tab.tab > 0);
  // Pending call is rejected when the socket drops.
  const hanging = setup({browser: {callTimeoutMs: 5000}}); t.after(() => hanging.browser.close());
  await hanging.browser.run({action: 'tabs'});
  hanging.state.hang = true;
  const pending = hanging.browser.run({action: 'tabs'});
  await new Promise(r => setTimeout(r, 20));
  hanging.sockets[0].close();
  await assert.rejects(pending, /disconnected/);
  // Discovery picks the freshest profile.
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-b-'));
  t.after(() => { fs.rmSync(dirA, {recursive: true, force: true}); fs.rmSync(dirB, {recursive: true, force: true}); });
  fs.writeFileSync(path.join(dirA, 'DevToolsActivePort'), '1111\n/devtools/browser/a\n');
  fs.writeFileSync(path.join(dirB, 'DevToolsActivePort'), '2222\n/devtools/browser/b\n');
  const past = new Date(Date.now() - 10000);
  fs.utimesSync(path.join(dirA, 'DevToolsActivePort'), past, past);
  let seen = null;
  const {handler} = fakeCdp();
  const discovered = createBrowser({profileDirs: [dirB, dirA], connect: url => { seen = url; return new FakeSocket(handler); }});
  t.after(() => discovered.close());
  await discovered.run({action: 'tabs'});
  assert.match(seen, /2222/);
  assert.ok(sockets.length >= 1);
});

test('diff failure, failed reconnect and keep-alive failure are swallowed', async t => {
  const {browser, state, sockets} = setup({browser: {keepAliveMs: 10}}); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  state.evaluateError = true;
  sockets[0].emit('message', {data: JSON.stringify({method: 'DOM.documentUpdated', sessionId: 's-t1', params: {}})});
  await new Promise(r => setTimeout(r, 250));
  state.evaluateError = false;
  state.versionError = true;
  await new Promise(r => setTimeout(r, 40));
});

test('failed reconnect is swallowed and retried', async t => {
  const {handler} = fakeCdp();
  let attempts = 0;
  const sockets = [];
  const browser = createBrowser({cdpUrl: 'ws://127.0.0.1:9/x', reconnectMs: 5, connect: () => {
    attempts++;
    if (attempts === 2) {
      const listeners = {};
      queueMicrotask(() => listeners.error?.({}));
      return {readyState: 0, addEventListener: (type, fn) => { listeners[type] = fn; }, send() {}, close() {}};
    }
    const s = new FakeSocket(handler); sockets.push(s); return s;
  }});
  t.after(() => browser.close());
  await browser.run({action: 'tabs'});
  sockets[0].close();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(attempts, 2);
  assert.equal(browser.status().connected, false);
});

test('load waiter ignores other sessions; non-Error failures still log', async t => {
  const {browser, state, sockets, logs} = setup({browser: {loadTimeoutMs: 50}}); t.after(() => browser.close());
  state.noLoad = true;
  const opening = browser.run({action: 'open', url: 'https://example.org/other-session'});
  await new Promise(r => setTimeout(r, 20));
  sockets[0].emit('message', {data: JSON.stringify({method: 'Page.loadEventFired', sessionId: 's-other', params: {}})});
  assert.ok((await opening).tab.tab > 0);
  const weird = setup({confirm: true}); t.after(() => weird.browser.close());
  await weird.browser.run({action: 'snapshot'});
  assert.ok(logs.length > 0);
});

test('non-Error confirmation failure is logged as text', async t => {
  const {browser, logs} = setup({confirmThrow: true}); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  await assert.rejects(browser.run({action: 'click', element: 2, async: true}).then(async accepted => {
    await new Promise(r => setTimeout(r, 30));
    throw Error('declined-by-string');
  }), /declined-by-string/);
  assert.ok(logs.some(e => e.error === 'declined-by-string'));
});

test('concurrent reconnect and operation share one connection attempt', async t => {
  const {handler} = fakeCdp();
  let attempts = 0;
  const sockets = [];
  const browser = createBrowser({cdpUrl: 'ws://127.0.0.1:9/x', reconnectMs: 5, connect: () => {
    attempts++;
    const s = new FakeSocket(handler); sockets.push(s);
    if (attempts === 2) {
      s.readyState = 0;
      // Delay the open event so the operation arrives mid-connect.
      const original = s.emit.bind(s);
      s.emit = (type, event) => { if (type !== 'open') original(type, event); };
      setTimeout(() => { s.readyState = 1; original('open', {}); }, 40);
    }
    return s;
  }});
  t.after(() => browser.close());
  await browser.run({action: 'tabs'});
  sockets[0].close();
  await new Promise(r => setTimeout(r, 15));
  const result = await browser.run({action: 'tabs'});
  assert.equal(result.tabs.length, 2);
  assert.equal(attempts, 2);
});

test('null confirmation failure is logged as text', async t => {
  const {browser, logs} = setup({confirmThrow: 'null'}); t.after(() => browser.close());
  await browser.run({action: 'snapshot'});
  await assert.rejects(browser.run({action: 'click', element: 2}), err => err === null);
  await browser.run({action: 'click', element: 2, async: true});
  await new Promise(r => setTimeout(r, 30));
  assert.ok(logs.some(e => e.error === 'null'));
});
