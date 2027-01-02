import http from 'node:http';
import {createSettings,readKioskMode} from './settings.js';
import {createBrowser} from './browser.js';
import {createControlClient,controlInput} from './control.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MAX_BYTES, idleScreen, normalizeScreen, updateStatus, normalizeOverlayPatch, normalizeNotice } from './schema.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
// The Board JSON renderer comes from the installed board-json package. It is
// served under the /board-json/ paths the pages import, so the browser
// still loads everything from this server under its script-src 'self' policy.
const boardJsonDir = path.dirname(fileURLToPath(import.meta.resolve('board-json')));
// Serve only the standalone browser module, not the Node tool entry point.
const faceboardUiDir = path.dirname(fileURLToPath(import.meta.resolve('faceboard-ui')));
const js='text/javascript; charset=utf-8';
const assets = new Map([['/',[path.join(publicDir,'index.html'),'text/html; charset=utf-8']], ['/app.js',[path.join(publicDir,'app.js'),js]], ['/faceboard-ui/initial-boards.mjs',[path.join(faceboardUiDir,'initial-boards.mjs'),js]], ['/board-adapter.js',[path.join(publicDir,'board-adapter.js'),js]], ['/style.css',[path.join(publicDir,'style.css'),'text/css; charset=utf-8']], ['/settings.css',[path.join(publicDir,'settings.css'),'text/css; charset=utf-8']], ['/settings.js',[path.join(publicDir,'settings.js'),js]],
  ...['animation','geometry','index','renderer','shapes','validation'].map(name=>['/board-json/'+name+'.mjs',[path.join(boardJsonDir,name+'.mjs'),js]])]);
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; script-src 'self' 'sha256-l9vNOg6UxKIKu0Rb8Myv8xTQ9EhKfruEzjiXiZveTyU='; style-src 'self'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
const httpError = (status, message) => Object.assign(new Error(message), {status});
function json(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {...headers, 'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}
async function body(req,limit=MAX_BYTES) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw httpError(415, 'Expected application/json');
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > limit) {req.resume(); throw httpError(413, 'Request too large');}
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw httpError(400, 'Invalid JSON'); }
}
function load(stateFile) {
  if (!stateFile || !fs.existsSync(stateFile)) return idleScreen();
  return normalizeScreen(JSON.parse(fs.readFileSync(stateFile, 'utf8')));
}
function readPreferences(filename) {
  const fallback={returnHome:false,theme:'light',conversationMemory:true,controlSelected:false,controlUrl:'',controlToken:''};
  if (!filename) return fallback;
  try {
    const value=JSON.parse(fs.readFileSync(filename,'utf8'))??{};
    let control={url:'',token:''};
    try { control=controlInput({url:value.controlUrl??'',token:value.controlToken??''}); } catch { /* unregistered */ }
    return {returnHome:value.returnHome===true,theme:value.theme==='dark'?'dark':'light',conversationMemory:value.conversationMemory!==false,
      controlSelected:value.controlSelected===true&&!!control.url,controlUrl:control.url,controlToken:control.token};
  } catch { return fallback; }
}
function save(stateFile, screen) {
  if (!stateFile) return;
  fs.mkdirSync(path.dirname(stateFile), {recursive:true, mode:0o700});
  const tmp = stateFile + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(screen), {mode:0o600, flag:'wx'});
    fs.renameSync(tmp, stateFile);
  } finally { fs.rmSync(tmp, {force:true}); }
}
export function createFaceboard({stateFile=null, heartbeatMs=15000, settingsCommand=null, displayModeFile=null, kiosk=false, browserProfileDirs=[], browserCdpUrl=null, browserLogFile=null, browser=null, browserConnect=null, controlConnect=null, confirmTimeoutMs=60000}={}) {
  const settings=createSettings(settingsCommand);
  readKioskMode(displayModeFile,kiosk);
  // Keep this preference separate from the displayed board. A missing or
  // invalid settings file retains the previous (keep content) behavior.
  const preferenceFile=stateFile ? stateFile+'.preferences.json' : null;
  let {returnHome,theme,conversationMemory,controlSelected,controlUrl,controlToken}=readPreferences(preferenceFile);
  const savePreferences=()=>save(preferenceFile,{returnHome,theme,conversationMemory,controlSelected,controlUrl,controlToken});
  // The OS theme is the source of truth when the device adapter reports
  // one; the saved preference is only a first-paint cache and the fallback
  // for standalone displays without an adapter.
  const syncOsTheme=result=>{
    if(!['light','dark'].includes(result.osTheme))return false;
    if(result.osTheme!==theme){theme=result.osTheme;savePreferences();}
    return true;
  };
  // Settings requests wait for the startup sync so they never hit the
  // adapter's busy guard or read a stale theme.
  const startupSync=settingsCommand?settings({action:'status'}).then(syncOsTheme,()=>{}):null;
  const instanceId = randomUUID();
  let screen = load(stateFile);
  let revision = randomUUID();
  let pressed = null;
  let confirmWaiter = null;
  let delivered = false;
  let interactionOpen = screen.buttons.length > 0;
  const streams = new Set();
  const waiters = new Set();
  let overlay={caption:null,buttons:[],avatar:null,revision:randomUUID()};
  // At most six actions: each configured button can be pressed only once
  // before an explicit buttons patch clears this queue.
  const overlayQueue=[];
  const overlayWaiters=new Set();
  function addOverlayWaiter(res,timeout) {
    if (overlayWaiters.size>=16) return json(res,429,{error:'Too many overlay waiters'});
    const waiter={finish(value){clearTimeout(timer);overlayWaiters.delete(waiter);json(res,200,value);}};
    const timer=setTimeout(()=>waiter.finish({reason:'timeout'}),timeout*1000);
    overlayWaiters.add(waiter);
    res.on('close',()=>{clearTimeout(timer);overlayWaiters.delete(waiter);});
  }
  function patchOverlay(input) {
    const patch=normalizeOverlayPatch(input);
    if (Object.hasOwn(patch,'buttons')) {
      // A new explicit control configuration cancels undelivered old actions.
      // The voice control becomes a close button during a call and a
      // microphone again only when the provider returns to waiting.
      // Do not infer call end from an idle face, a transcript or a button press.
      const callEnded=overlay.buttons.some(b=>b.id==='microphone'&&b.label==='×')&&
        patch.buttons.some(b=>b.id==='microphone'&&b.icon==='microphone'&&b.enabled);
      if(returnHome&&callEnded)replace(idleScreen());
      overlayQueue.length=0;
      overlay={...overlay,...patch,revision:randomUUID()};
    } else overlay={...overlay,...patch};
    publish('overlay',overlay);
    return overlay;
  }
  function pressOverlay(input) {
    if (!input || input.revision!==overlay.revision || !overlay.buttons.some(b=>b.id===input.id&&b.enabled)) throw httpError(409,'Inactive overlay button');
    const action={id:input.id};
    overlay={...overlay,buttons:overlay.buttons.map(b=>b.id===input.id?{...b,enabled:false}:b),revision:randomUUID()};
    if (overlayWaiters.size) overlayWaiters.values().next().value.finish(action);
    else overlayQueue.push(action);
    publish('overlay',overlay);
    return {ok:true};
  }
  const snapshot = () => ({screen, revision, pressed});
  function publish(event = 'screen', value = snapshot()) {
    const data = 'event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n';
    for (const stream of streams) {
      if (stream.destroyed || stream.writableLength > MAX_BYTES * 2) stream.destroy();
      else stream.write(data);
    }
  }
  function finishWaiters(reason) {
    for (const waiter of [...waiters]) waiter.finish({reason});
  }
  function replace(next) {
    save(stateFile, next);
    finishWaiters('screen_changed');
    screen = next; revision = randomUUID(); pressed = null; delivered = false;
    interactionOpen = screen.buttons.length > 0;
    publish();
    return snapshot();
  }
  function addWaiter(res, timeout) {
    if (waiters.size >= 16) return json(res, 429, {error:'Too many waiters'});
    let timer;
    const waiter = {finish(value) {clearTimeout(timer); waiters.delete(waiter); json(res,200,value);}};
    waiters.add(waiter);
    timer = setTimeout(() => {
      if (waiters.size === 1) interactionOpen = false;
      waiter.finish({reason:'timeout'});
    }, timeout * 1000);
    res.on('close', () => {clearTimeout(timer); waiters.delete(waiter);});
  }
  // Browser control: intent arrives here, CDP stays inside createBrowser.
  // Risky actions (submit/purchase/delete/upload) wait for a Yes/No press
  // on this screen; the previous screen is restored afterwards.
  let controlClient = null;
  const browserControl = browser ?? createBrowser({
    profileDirs: browserProfileDirs, cdpUrl: browserCdpUrl, ...(browserConnect?{connect:browserConnect}:{}),
    publish: event => { publish('browser', event); controlClient?.event(event); },
    log: entry => {
      if (!browserLogFile) return;
      fs.mkdirSync(path.dirname(browserLogFile), {recursive:true, mode:0o700});
      fs.appendFileSync(browserLogFile, JSON.stringify(entry) + '\n', {mode:0o600});
    },
    confirm: ({actor, label}) => new Promise(resolve => {
      const previous = screen;
      const finish = answer => { confirmWaiter = null; clearTimeout(timer); replace(previous); resolve(answer); };
      const timer = setTimeout(() => finish(false), confirmTimeoutMs);
      timer.unref?.();
      confirmWaiter = finish;
      replace(normalizeScreen({faceboard:1, id:'browser-confirm', layout:'face',
        caption: actor + 'が「' + label + '」を実行しようとしています。よろしいですか？',
        buttons:[{id:'yes', label:'はい'}, {id:'no', label:'いいえ'}]}));
    }),
    showScreenshot: async (dataUrl, page) => {
      replace(normalizeScreen({faceboard:1, layout:'content', caption: page.title || page.url,
        board:{schema:1, demo:true, objects:[{id:'shot', type:'image', x:0, y:0, w:1200, h:675, src:dataUrl}]}}));
    },
  });
  controlClient = createControlClient({browser: browserControl, ...(controlConnect?{connect:controlConnect}:{}),
    publish: event => publish('browser', event),
    log: entry => { if (!browserLogFile) return; fs.mkdirSync(path.dirname(browserLogFile), {recursive:true, mode:0o700}); fs.appendFileSync(browserLogFile, JSON.stringify(entry) + '\n', {mode:0o600}); }});
  if (controlSelected) controlClient.configure({url:controlUrl, token:controlToken});
  const controlStatus = () => ({selected:controlSelected, ...controlClient.status()});
  const server = http.createServer(async (req,res) => {
    try {
      const port = server.address()?.port;
      const host = req.headers.host;
      if (!['127.0.0.1:'+port, 'localhost:'+port].includes(host)) throw httpError(403, 'Invalid Host');
      if (req.headers.origin && req.headers.origin !== 'http://'+host) throw httpError(403,'Invalid Origin');
      if (req.headers['sec-fetch-site'] === 'cross-site') throw httpError(403,'Cross-site request');
      const url = new URL(req.url, 'http://'+host);
      const route = url.pathname;
      if (req.method === 'GET') {
        if (assets.has(route)) {
          const [file,type] = assets.get(route);
          const bytes=fs.readFileSync(file);
          if(route==='/'){
            const kioskAttr=readKioskMode(displayModeFile,kiosk)?' data-kiosk="true"':'';
            const page=bytes.toString('utf8').replace('<html lang="ja">','<html lang="ja" data-theme="'+theme+'"'+kioskAttr+'>');
            res.writeHead(200,{...headers,'Content-Type':type});return res.end(page);
          }
          res.writeHead(200,{...headers,'Content-Type':type}); return res.end(bytes);
        }
        if(route==='/conversation-memory'){
          if(req.headers['x-faceboard']!=='1')throw httpError(403,'Missing faceboard header');
          return json(res,200,{enabled:conversationMemory});
        }
        if (route === '/health') return json(res,200,{ok:true});
        if (route === '/state') return json(res,200,snapshot());
        if (route === '/overlay') return json(res,200,overlay);
        if (route === '/events') {
          if (streams.size >= 16) throw httpError(429,'Too many streams');
          res.writeHead(200,{...headers,'Content-Type':'text/event-stream','Connection':'keep-alive'});
          res.write('event: screen\ndata: '+JSON.stringify(snapshot())+'\nid: '+instanceId+'\n\n');
          res.write('event: overlay\ndata: '+JSON.stringify(overlay)+'\n\n');
          streams.add(res); res.on('close',()=>streams.delete(res)); return;
        }
        if (route === '/wait' || route === '/overlay/wait') {
          if (req.headers['x-faceboard'] !== '1') throw httpError(403,'Missing faceboard header');
          const timeout = Number(url.searchParams.get('timeout') ?? '30');
          if (!Number.isFinite(timeout) || timeout < 0 || timeout > 300) throw httpError(400,'Timeout must be 0–300 seconds');
          if (route==='/overlay/wait') {
            if (overlayQueue.length) return json(res,200,overlayQueue.shift());
            return addOverlayWaiter(res,timeout);
          }
          if (pressed && !delivered) {delivered=true; return json(res,200,pressed);}
          if (pressed) return json(res,200,{reason:'already_delivered'});
          return addWaiter(res,timeout);
        }
      }
      if (req.method === 'GET' && route === '/browser/status') {
        if (req.headers['x-faceboard'] !== '1') throw httpError(403,'Missing faceboard header');
        return json(res,200,browserControl.status());
      }
      if (req.method === 'POST' && route === '/browser') {
        if (req.headers['x-faceboard'] !== '1') throw httpError(403,'Missing faceboard header');
        if (Number(req.headers['content-length']) > 65536) throw httpError(413,'Request too large');
        const input = await body(req, 65536);
        const result = await browserControl.run(input);
        return json(res, result.accepted ? 202 : 200, result);
      }
      if(req.method==='POST'&&route==='/settings'){
        if(req.headers['x-faceboard']!=='1')throw httpError(403,'Missing faceboard header');
        if(Number(req.headers['content-length'])>4096)throw httpError(413,'Request too large');
        const input=await body(req,4096);
        if(input?.action==='conversationMemory'){
          if(typeof input.enabled!=='boolean')throw httpError(400,'Invalid conversation memory setting');
          // Do not change runtime state if preference persistence failed.
          save(preferenceFile,{returnHome,theme,conversationMemory:input.enabled,controlSelected,controlUrl,controlToken});
          conversationMemory=input.enabled;
          return json(res,200,{ok:true,conversationMemory});
        }
        if(input?.action==='control'){
          const token=input.token===''&&input.url===controlUrl?controlToken:input.token;
          const control=controlInput({url:input.url,token});
          controlSelected=true;controlUrl=control.url;controlToken=control.token;
          savePreferences();
          controlClient.configure(control);
          return json(res,200,{ok:true,capabilities:{voice:true},voice:{provider:'custom',keyConfigured:!!controlToken},control:controlStatus(),returnHome,theme,conversationMemory});
        }
        if(startupSync)await startupSync;
        if(input?.action==='returnHome'){
          if(typeof input.enabled!=='boolean')throw httpError(400,'Invalid return home setting');
          returnHome=input.enabled;
          savePreferences();
          return json(res,200,{ok:true,returnHome});
        }
        if(input?.action==='theme'){
          if(!['light','dark'].includes(input.theme))throw httpError(400,'Invalid theme setting');
          let osTheme=null;
          if(settingsCommand){
            try{const result=await settings({action:'osTheme',theme:input.theme});if(syncOsTheme(result))osTheme=theme;}catch{/* Older adapters cannot change the OS theme; keep the display theme only. */}
          }
          if(!osTheme){theme=input.theme;savePreferences();}
          return json(res,200,{ok:true,theme,osTheme});
        }
        const result=await settings(input);
        syncOsTheme(result);
        if(input.action==='voice'&&controlSelected){
          controlSelected=false;savePreferences();controlClient.configure(null);
        }
        const voice=controlSelected?{provider:'custom',keyConfigured:!!controlToken}:result.voice;
        return json(res,200,{...result,capabilities:{...result.capabilities,voice:true},voice,control:controlStatus(),returnHome,theme,conversationMemory});
      }
      if (req.method === 'POST' && ['/screen','/status','/press','/overlay','/overlay/press','/notice'].includes(route)) {
        if (req.headers['x-faceboard'] !== '1') throw httpError(403,'Missing faceboard header');
        if (Number(req.headers['content-length']) > MAX_BYTES) throw httpError(413,'Request too large');
        const input = await body(req);
        if (route === '/notice') {
          const text=normalizeNotice(input);
          // One-shot SSE event, not part of persisted or reconnect state.
          publish('notice',{text,expiresAt:Date.now()+2000});
          return json(res,200,{ok:true});
        }
        if (route === '/overlay') return json(res,200,patchOverlay(input));
        if (route === '/overlay/press') return json(res,200,pressOverlay(input));
        if (route === '/screen') {
          if ((interactionOpen || (pressed && !delivered)) && url.searchParams.get('force') !== '1') {
            throw httpError(409, 'An interaction is active; wait for it or explicitly replace it with force=1');
          }
          return json(res,200,replace(normalizeScreen(input)));
        }
        if (route === '/status') {
          const next = updateStatus(screen,input);
          screen=next;
          publish('status',{revision,face:screen.face,caption:screen.caption});
          return json(res,200,snapshot());
        }
        if (!input || input.screenId !== screen.id || input.revision !== revision || !screen.buttons.some(b=>b.id===input.buttonId)) throw httpError(409,'Inactive screen or button');
        if (pressed) throw httpError(409,'A button has already been pressed');
        interactionOpen=false;
        pressed={screenId:screen.id,buttonId:input.buttonId};
        if (confirmWaiter) { delivered=true; confirmWaiter(input.buttonId==='yes'); }
        else if (waiters.size) {
          delivered=true;
          const [first,...rest]=[...waiters]; first.finish(pressed);
          for (const waiter of rest) waiter.finish({reason:'already_delivered'});
        }
        publish('pressed',{revision,pressed});
        return json(res,200,{ok:true});
      }
      json(res,404,{error:'Not found'});
    } catch (err) {
      json(res,err.status ?? 400,{error:err.status ? err.message : 'Invalid input or state: '+err.message});
    }
  });
  const heartbeat = setInterval(()=>{for (const res of streams) if (!res.destroyed && res.writableLength < MAX_BYTES) res.write(': heartbeat\n\n');},heartbeatMs);
  heartbeat.unref();
  let closing;
  return {server, close() {
    if (closing) return closing;
    clearInterval(heartbeat); finishWaiters('server_closed'); browserControl.close(); controlClient.close();
    for(const waiter of [...overlayWaiters]) waiter.finish({reason:'server_closed'});
    for (const res of streams) res.end();
    closing = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    return closing;
  }};
}
