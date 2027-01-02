import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Browser control through one persistent CDP connection.
//
// Voice assistants and remote agents send intent to the faceboard server;
// only this module talks to Chromium. The DevTools endpoint is discovered
// from the browser profile's DevToolsActivePort file (a random loopback
// port plus an unguessable path), so no fixed debugging port is exposed.
// Element numbers come from snapshots and stay stable while the element
// persists; snapshots after the first return only the difference.

const error = (status, message) => Object.assign(new Error(message), {status});
const ACTIONS = {
  open: ['url'], tabs: [], switch: ['tab'], home: [], snapshot: ['full'],
  click: ['element'], fill: ['element', 'text'], scroll: ['direction', 'amount', 'element'],
  upload: ['element', 'path'], screenshot: ['returnData'],
};
const RISKY = /送信|購入|注文|支払|削除|申し込|予約する|submit|send|buy|purchase|checkout|pay|delete|remove|order/i;
const MAX_ELEMENTS = 200;

// In-page snapshot: tag interactive elements with a persistent key so the
// same element keeps its number across diffs. Password values are never
// read. Labels are capped so a page cannot flood the caller.
const SNAPSHOT_SCRIPT = `(() => {
  const key = '__faceboardKey';
  window.__faceboardSeq = window.__faceboardSeq || 0;
  const label = e => (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.innerText || e.value && e.type !== 'password' && ['button','submit'].includes(e.type) && e.value || e.placeholder || e.name || e.id || e.title || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
  const visible = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const found = [...document.querySelectorAll('a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[contenteditable="true"]')].filter(visible).slice(0, ${MAX_ELEMENTS});
  const elements = found.map(e => {
    if (!e[key]) e[key] = 'e' + (++window.__faceboardSeq);
    e.setAttribute('data-faceboard-key', e[key]);
    const r = e.getBoundingClientRect();
    return {key: e[key], tag: e.tagName.toLowerCase(), type: e.type || '', role: e.getAttribute('role') || '',
      label: label(e), href: e.href ? e.href.split(/[?#]/)[0] : '', disabled: !!e.disabled,
      checked: 'checked' in e ? !!e.checked : undefined, form: !!e.form,
      x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};
  });
  const captcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],.g-recaptcha,.h-captcha');
  return {title: document.title.slice(0, 200), url: location.href, captcha, elements};
})()`;

const elementScript = key => `(() => {
  const e = document.querySelector('[data-faceboard-key="${key}"]');
  if (!e) return null;
  e.scrollIntoView({block: 'center'});
  const r = e.getBoundingClientRect();
  const label = (e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.innerText || e.value && ['button','submit'].includes(e.type) && e.value || e.placeholder || e.name || e.id || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
  return {tag: e.tagName.toLowerCase(), type: e.type || '', label, disabled: !!e.disabled, form: !!e.form,
    autocomplete: e.autocomplete || '', x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};
})()`;

const fillScript = (key, text) => `(() => {
  const e = document.querySelector('[data-faceboard-key="${key}"]');
  if (!e) return 'missing';
  if (e.type === 'password') return 'password';
  e.focus();
  if (e.isContentEditable) { document.execCommand('selectAll'); document.execCommand('insertText', false, ${JSON.stringify(text)}); }
  else {
    const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(text)});
    e.dispatchEvent(new InputEvent('input', {bubbles: true}));
    e.dispatchEvent(new Event('change', {bubbles: true}));
  }
  return 'ok';
})()`;

const scrollScript = (direction, amount) => `(() => {
  const dx = ${direction === 'left' ? -amount : direction === 'right' ? amount : 0};
  const dy = ${direction === 'up' ? -amount : direction === 'down' ? amount : 0};
  scrollBy({left: dx, top: dy, behavior: 'instant'});
  return {x: scrollX, y: scrollY};
})()`;

function maskUrl(value) {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) ? u.origin + u.pathname : u.protocol + u.pathname; } catch { return ''; }
}
function validUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw error(400, 'Invalid URL');
  let u; try { u = new URL(value); } catch { throw error(400, 'Invalid URL'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw error(400, 'Invalid URL');
  return u.href;
}
export function browserInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'Invalid browser request');
  const fields = ACTIONS[value.action];
  if (!fields) throw error(400, 'Invalid browser action');
  const allowed = new Set(['action', 'actor', 'async', ...fields]);
  if (Object.keys(value).some(k => !allowed.has(k))) throw error(400, 'Invalid browser request');
  const actor = value.actor ?? 'local';
  if (typeof actor !== 'string' || !/^[a-z][a-z0-9-]{0,19}$/.test(actor)) throw error(400, 'Invalid actor');
  if (value.async !== undefined && typeof value.async !== 'boolean') throw error(400, 'Invalid async flag');
  const input = {action: value.action, actor, async: value.async === true};
  const integer = (name, required) => {
    if (value[name] === undefined && !required) return;
    if (!Number.isInteger(value[name]) || value[name] < 1) throw error(400, 'Invalid ' + name);
    input[name] = value[name];
  };
  if (value.action === 'open') input.url = validUrl(value.url);
  if (value.action === 'switch') integer('tab', true);
  if (['click', 'fill', 'upload'].includes(value.action)) integer('element', true);
  if (value.action === 'scroll') {
    integer('element', false);
    const direction = value.direction ?? 'down';
    if (!['up', 'down', 'left', 'right'].includes(direction)) throw error(400, 'Invalid direction');
    const amount = value.amount ?? 600;
    if (!Number.isInteger(amount) || amount < 1 || amount > 10000) throw error(400, 'Invalid amount');
    input.direction = direction; input.amount = amount;
  }
  if (value.action === 'fill') {
    if (typeof value.text !== 'string' || value.text.length > 4000) throw error(400, 'Invalid text');
    input.text = value.text;
  }
  if (value.action === 'upload') {
    if (typeof value.path !== 'string' || !path.isAbsolute(value.path) || value.path.length > 1024) throw error(400, 'Invalid path');
    input.path = value.path;
  }
  if (value.action === 'snapshot') {
    if (value.full !== undefined && typeof value.full !== 'boolean') throw error(400, 'Invalid full flag');
    input.full = value.full === true;
  }
  if (value.action === 'screenshot') {
    if (value.returnData !== undefined && typeof value.returnData !== 'boolean') throw error(400, 'Invalid returnData flag');
    input.returnData = value.returnData === true;
  }
  return input;
}

export function createBrowser(options = {}) {
  const profileDirs = options.profileDirs ?? [];
  const homeUrl = options.homeUrl ?? 'http://127.0.0.1:2525/';
  const publish = options.publish ?? (() => {});
  const confirm = options.confirm ?? (async () => false);
  const showScreenshot = options.showScreenshot ?? (async () => {});
  const log = options.log ?? (() => {});
  const connect = options.connect ?? (url => new WebSocket(url));
  const readFile = options.readFile ?? (file => fs.readFileSync(file, 'utf8'));
  const stat = options.stat ?? fs.statSync;
  const uploadDirs = options.uploadDirs ?? ['Downloads', 'Pictures', 'Documents'].map(d => path.join(os.homedir(), d));
  const callTimeoutMs = options.callTimeoutMs ?? 20000;
  const reconnectMs = options.reconnectMs ?? 1000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 5000;
  const loadTimeoutMs = options.loadTimeoutMs ?? 15000;
  const keepAliveMs = options.keepAliveMs ?? 30000;

  let socket = null, connecting = null, closed = false, nextId = 0, seq = 0;
  let activeTargetId = null, revision = 0, busy = null, chain = Promise.resolve();
  let reconnectTimer = null, diffTimer = null, keepAlive = null;
  const pending = new Map(), sessions = new Map(), tabNumbers = new Map();
  const elementNumbers = new Map(), elementsByNumber = new Map();
  let nextTab = 1, nextElement = 1, lastSnapshot = null, loadWaiters = [];

  const status = () => ({connected: !!socket, busy, revision});
  function discover() {
    let best = null;
    for (const dir of profileDirs) {
      const file = path.join(dir, 'DevToolsActivePort');
      try {
        const [port, wsPath] = readFile(file).trim().split('\n');
        if (!/^\d+$/.test(port) || !wsPath?.startsWith('/devtools/')) continue;
        const mtime = stat(file).mtimeMs;
        if (!best || mtime > best.mtime) best = {mtime, url: `ws://127.0.0.1:${port}${wsPath}`};
      } catch { /* profile not running */ }
    }
    return best?.url ?? null;
  }
  function call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(error(504, 'Browser timed out')); }, callTimeoutMs);
      timer.unref?.();
      pending.set(id, {resolve, reject, timer});
      socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
    });
  }
  function onMessage(event) {
    let message; try { message = JSON.parse(event.data); } catch { return; }
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id); clearTimeout(waiter.timer);
      if (message.error) waiter.reject(error(502, 'Browser error: ' + message.error.message));
      else waiter.resolve(message.result);
      return;
    }
    handleEvent(message);
  }
  function handleEvent(message) {
    const {method, params, sessionId} = message;
    if (method === 'Target.targetDestroyed') {
      tabNumbers.delete(params.targetId);
      if (params.targetId === activeTargetId) activeTargetId = null;
      publish({type: 'tabs-changed'});
    } else if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') {
      publish({type: 'tabs-changed'});
    } else if (method === 'Page.loadEventFired' || method === 'Page.domContentEventFired') {
      loadWaiters = loadWaiters.filter(w => !w(sessionId));
      scheduleDiff();
    } else if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      publish({type: 'navigation', url: maskUrl(params.frame.url)});
      scheduleDiff();
    } else if (method === 'DOM.documentUpdated') scheduleDiff();
  }
  function scheduleDiff() {
    if (!lastSnapshot || diffTimer) return;
    diffTimer = setTimeout(() => {
      diffTimer = null;
      snapshot(lastSnapshot.targetId, false).then(diff => {
        if (diff.added.length || diff.changed.length || diff.removed.length) publish({type: 'snapshot', ...diff});
      }, () => {});
    }, 150);
    diffTimer.unref?.();
  }
  async function ensureConnected() {
    if (socket) return;
    const url = options.cdpUrl ?? discover();
    if (!url) throw error(503, 'Browser is not available');
    connecting ??= (async () => {
      const ws = connect(url);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(error(503, 'Browser connection timed out')), connectTimeoutMs);
        timer.unref?.();
        ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, {once: true});
        ws.addEventListener('error', () => { clearTimeout(timer); reject(error(503, 'Browser is not available')); }, {once: true});
      });
      socket = ws;
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', () => {
        if (socket !== ws) return;
        socket = null; sessions.clear();
        for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error(503, 'Browser disconnected')); }
        pending.clear();
        publish({type: 'disconnected'});
        if (!closed) {
          reconnectTimer = setTimeout(() => { reconnectTimer = null; ensureConnected().then(() => publish({type: 'connected'}), () => {}); }, reconnectMs);
          reconnectTimer.unref?.();
        }
      });
      await call('Target.setDiscoverTargets', {discover: true});
      publish({type: 'connected'});
    })();
    try { await connecting; } finally { connecting = null; }
  }
  async function pages() {
    const {targetInfos} = await call('Target.getTargets');
    const list = targetInfos.filter(t => t.type === 'page');
    for (const t of list) if (!tabNumbers.has(t.targetId)) tabNumbers.set(t.targetId, nextTab++);
    return list;
  }
  const tabInfo = t => ({tab: tabNumbers.get(t.targetId), title: t.title.slice(0, 200), url: maskUrl(t.url), active: t.targetId === activeTargetId});
  async function activePage() {
    const list = await pages();
    let page = list.find(t => t.targetId === activeTargetId)
      ?? list.find(t => maskUrl(t.url) !== maskUrl(homeUrl)) ?? list[0];
    if (!page) {
      const {targetId} = await call('Target.createTarget', {url: 'about:blank'});
      page = {targetId, title: '', url: 'about:blank'};
      tabNumbers.set(targetId, nextTab++);
    }
    activeTargetId = page.targetId;
    return page;
  }
  async function session(targetId) {
    if (!sessions.has(targetId)) {
      const {sessionId} = await call('Target.attachToTarget', {targetId, flatten: true});
      sessions.set(targetId, sessionId);
      await call('Page.enable', {}, sessionId);
      await call('Runtime.enable', {}, sessionId);
      await call('DOM.enable', {}, sessionId);
    }
    return sessions.get(targetId);
  }
  async function evaluate(targetId, expression) {
    const sessionId = await session(targetId);
    const result = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, sessionId);
    if (result.exceptionDetails) throw error(502, 'Page evaluation failed');
    return result.result.value;
  }
  function operable(page) {
    if (maskUrl(page.url) === maskUrl(homeUrl)) throw error(409, 'The faceboard tab cannot be operated');
    return page;
  }
  async function snapshot(targetId, full) {
    const raw = await evaluate(targetId, SNAPSHOT_SCRIPT);
    const previous = lastSnapshot?.targetId === targetId ? lastSnapshot.byKey : new Map();
    const byKey = new Map(), added = [], changed = [], all = [];
    for (const item of raw.elements) {
      const mapKey = targetId + ':' + item.key;
      if (!elementNumbers.has(mapKey)) elementNumbers.set(mapKey, nextElement++);
      const number = elementNumbers.get(mapKey);
      const element = {element: number, tag: item.tag, type: item.type, role: item.role, label: item.label,
        href: item.href, disabled: item.disabled, ...(item.checked === undefined ? {} : {checked: item.checked})};
      elementsByNumber.set(number, {targetId, key: item.key, ...element});
      const hash = JSON.stringify(element);
      byKey.set(item.key, {number, hash});
      all.push(element);
      if (!previous.has(item.key)) added.push(element);
      else if (previous.get(item.key).hash !== hash) changed.push(element);
    }
    const removed = [...previous.entries()].filter(([key]) => !byKey.has(key)).map(([, v]) => v.number);
    for (const number of removed) elementsByNumber.delete(number);
    lastSnapshot = {targetId, byKey, captcha: raw.captcha};
    revision++;
    return {page: {title: raw.title, url: maskUrl(raw.url)}, revision, captcha: raw.captcha,
      ...(full ? {elements: all} : {added, changed, removed})};
  }
  async function elementInfo(number) {
    const known = elementsByNumber.get(number);
    if (!known) throw error(409, 'Unknown element; take a snapshot first');
    const page = operable((await pages()).find(t => t.targetId === known.targetId) ?? {url: homeUrl});
    if (lastSnapshot?.captcha) throw error(409, 'CAPTCHA is showing; hand it to the user');
    const info = await evaluate(known.targetId, elementScript(known.key));
    if (!info) throw error(409, 'Element is gone; take a snapshot again');
    return {known, page, info};
  }
  const waitLoad = sessionId => new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), loadTimeoutMs); timer.unref?.();
    loadWaiters.push(sid => {
      if (sid !== sessionId) return false;
      clearTimeout(timer); resolve(true); return true;
    });
  });
  async function execute(input) {
    await ensureConnected();
    switch (input.action) {
      case 'tabs': {
        const list = await pages();
        if (!list.some(t => t.targetId === activeTargetId)) await activePage();
        return {tabs: (await pages()).map(tabInfo)};
      }
      case 'home': {
        const list = await pages();
        let home = list.find(t => maskUrl(t.url) === maskUrl(homeUrl));
        if (!home) {
          const {targetId} = await call('Target.createTarget', {url: homeUrl});
          home = {targetId, title: '', url: homeUrl};
          tabNumbers.set(targetId, nextTab++);
        }
        await call('Target.activateTarget', {targetId: home.targetId});
        activeTargetId = home.targetId;
        return {tab: tabInfo(home)};
      }
      case 'switch': {
        const list = await pages();
        const page = list.find(t => tabNumbers.get(t.targetId) === input.tab);
        if (!page) throw error(404, 'Unknown tab');
        await call('Target.activateTarget', {targetId: page.targetId});
        activeTargetId = page.targetId;
        return {tab: tabInfo(page)};
      }
      case 'open': {
        if (maskUrl(input.url) === maskUrl(homeUrl)) return execute({...input, action: 'home'});
        const list = await pages();
        let page = list.find(t => t.url === input.url);
        if (!page) {
          const {targetId} = await call('Target.createTarget', {url: 'about:blank'});
          page = {targetId, title: '', url: 'about:blank'};
          tabNumbers.set(targetId, nextTab++);
          const sessionId = await session(targetId);
          const loaded = waitLoad(sessionId);
          const result = await call('Page.navigate', {url: input.url}, sessionId);
          if (result.errorText) throw error(502, 'Navigation failed');
          await loaded;
          page = (await pages()).find(t => t.targetId === targetId) ?? page;
        }
        await call('Target.activateTarget', {targetId: page.targetId});
        activeTargetId = page.targetId;
        scheduleDiff();
        return {tab: tabInfo(page)};
      }
      case 'snapshot': {
        const page = operable(await activePage());
        return snapshot(page.targetId, input.full || !lastSnapshot || lastSnapshot.targetId !== page.targetId);
      }
      case 'click': {
        const {known, page, info} = await elementInfo(input.element);
        if (info.disabled) throw error(409, 'Element is disabled');
        const risky = info.type === 'submit' || RISKY.test(info.label);
        if (risky && !await confirm({actor: input.actor, action: 'click', label: info.label, url: maskUrl(page.url)})) {
          throw error(403, 'Confirmation was declined');
        }
        const sessionId = await session(known.targetId);
        for (const type of ['mousePressed', 'mouseReleased']) {
          await call('Input.dispatchMouseEvent', {type, x: info.x, y: info.y, button: 'left', clickCount: 1}, sessionId);
        }
        scheduleDiff();
        return {clicked: input.element, label: info.label};
      }
      case 'fill': {
        const {known, info} = await elementInfo(input.element);
        if (info.type === 'password' || /cc-|one-time-code/.test(info.autocomplete)) {
          throw error(403, 'Password and payment fields are not filled');
        }
        const result = await evaluate(known.targetId, fillScript(known.key, input.text));
        if (result !== 'ok') throw error(409, 'Element cannot be filled');
        scheduleDiff();
        return {filled: input.element, label: info.label};
      }
      case 'scroll': {
        if (input.element) {
          const {info} = await elementInfo(input.element);
          return {scrolledTo: input.element, label: info.label};
        }
        const page = operable(await activePage());
        return evaluate(page.targetId, scrollScript(input.direction, input.amount));
      }
      case 'upload': {
        const {known, page, info} = await elementInfo(input.element);
        if (info.type !== 'file') throw error(400, 'Element is not a file input');
        const resolved = path.resolve(input.path);
        if (!uploadDirs.some(dir => resolved.startsWith(path.resolve(dir) + path.sep))) {
          throw error(403, 'File is outside the allowed upload folders');
        }
        if (!stat(resolved).isFile()) throw error(400, 'File not found');
        if (!await confirm({actor: input.actor, action: 'upload', label: path.basename(resolved), url: maskUrl(page.url)})) {
          throw error(403, 'Confirmation was declined');
        }
        const sessionId = await session(known.targetId);
        const {root} = await call('DOM.getDocument', {}, sessionId);
        const {nodeId} = await call('DOM.querySelector', {nodeId: root.nodeId, selector: `[data-faceboard-key="${known.key}"]`}, sessionId);
        if (!nodeId) throw error(409, 'Element is gone; take a snapshot again');
        await call('DOM.setFileInputFiles', {files: [resolved], nodeId}, sessionId);
        scheduleDiff();
        return {uploaded: path.basename(resolved), element: input.element};
      }
      case 'screenshot': {
        const page = operable(await activePage());
        const sessionId = await session(page.targetId);
        const {data} = await call('Page.captureScreenshot', {format: 'jpeg', quality: 75}, sessionId);
        const dataUrl = 'data:image/jpeg;base64,' + data;
        await showScreenshot(dataUrl, {title: page.title, url: maskUrl(page.url)});
        return {shown: true, page: {title: page.title, url: maskUrl(page.url)}, ...(input.returnData ? {dataUrl} : {})};
      }
    }
  }
  function run(value) {
    const input = browserInput(value);
    const id = ++seq;
    const task = chain.then(async () => {
      busy = {id, actor: input.actor, action: input.action};
      const started = Date.now();
      log({at: new Date(started).toISOString(), id, actor: input.actor, action: input.action, phase: 'start'});
      try {
        const result = await execute(input);
        busy = null;
        log({at: new Date().toISOString(), id, actor: input.actor, action: input.action, phase: 'ok', ms: Date.now() - started});
        return {id, ...result};
      } catch (err) {
        busy = null;
        log({at: new Date().toISOString(), id, actor: input.actor, action: input.action, phase: 'error', ms: Date.now() - started, error: String(err?.message ?? err)});
        throw err;
      }
    });
    chain = task.catch(() => {});
    if (!input.async) return task;
    task.then(
      result => publish({type: 'result', ok: true, result}),
      err => publish({type: 'result', ok: false, id, error: String(err?.message ?? err)}),
    );
    return Promise.resolve({accepted: true, id});
  }
  keepAlive = setInterval(() => { if (socket && !busy) call('Browser.getVersion').catch(() => {}); }, keepAliveMs);
  keepAlive.unref?.();
  return {
    run, status,
    close() {
      closed = true;
      clearInterval(keepAlive); clearTimeout(reconnectTimer); clearTimeout(diffTimer);
      socket?.close(); socket = null;
    },
  };
}
