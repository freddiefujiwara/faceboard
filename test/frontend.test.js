import test from 'node:test';
import assert from 'node:assert/strict';
import {idleBoard} from 'faceboard-ui';
class Element {
  constructor(){this.dataset={};this.children=[];this.textContent='';this.disabled=false;this.hidden=false;this.handlers={};this.classes=new Set();this.classList={toggle:(name,force)=>force?this.classes.add(name):this.classes.delete(name),contains:name=>this.classes.has(name)};}
  querySelectorAll(){return this.children;}
  replaceChildren(){this.children=[];}
  append(el){this.children.push(el);}
  addEventListener(type,fn){this.handlers[type]=fn;}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('frontend renders Board JSON, handles actions, stale events and reconnects',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const ids=['screen','face-state','caption','buttons','persistent-controls','mini-board','board','connection'];
  const els=Object.fromEntries(ids.map(k=>[k,new Element()]));
  const calls=[];
  const ctx={
    fillRect:(...a)=>calls.push(['rect',...a]),
    beginPath:()=>calls.push(['begin']),
    moveTo:(...a)=>calls.push(['move',...a]),
    lineTo:(...a)=>calls.push(['line',...a]),
    stroke:()=>calls.push(['stroke']),
    save:()=>{},restore:()=>{},clip:()=>{},rect:(...a)=>calls.push(['clip',...a]),
    measureText:s=>({width:s.length*10}),
    fillText:(...a)=>calls.push(['text',...a]),
    drawImage:(...a)=>calls.push(['image',...a.slice(1)]),
    roundRect:(...a)=>calls.push(['roundRect',...a]),ellipse:(...a)=>calls.push(['ellipse',...a]),
    closePath:()=>calls.push(['close']),fill:()=>calls.push(['fill']),clearRect:()=>{},setTransform:()=>{},
    translate:()=>{},rotate:()=>{},scale:()=>{},globalAlpha:1
  };
  els.board.getContext=()=>ctx;els.board.clientWidth=1200;els.board.clientHeight=675;
  els['mini-board'].getContext=()=>ctx;els['mini-board'].clientWidth=120;els['mini-board'].clientHeight=67;
  let rafCallback=null;
  const raf=cb=>{rafCallback=cb;return 1;};
  let sse;
  class Events {
    constructor(path){assert.equal(path,'/events');this.handlers={};sse=this;}
    addEventListener(type,fn){this.handlers[type]=fn;}
    emit(type,data,lastEventId='instance-a'){this.handlers[type]({data:JSON.stringify(data),lastEventId});}
    close(){this.closed=true;}
  }
  const pendingImages=[];
  const idleImages=new Set(idleBoard.objects.filter(o=>o.type==='image').map(o=>o.src));
  class Img {
    set src(src){this.value=src;if(!idleImages.has(src))pendingImages.push(this);}
    async decode(){assert(idleImages.has(this.value),'only validated built-in images use decode');}
  }
  let request;
  let reloads=0;
  const old={location:globalThis.location,document:globalThis.document,EventSource:globalThis.EventSource,Image:globalThis.Image,fetch:globalThis.fetch,requestAnimationFrame:globalThis.requestAnimationFrame,cancelAnimationFrame:globalThis.cancelAnimationFrame,matchMedia:globalThis.matchMedia,addEventListener:globalThis.addEventListener};
  let resizeHandler,themeHandler;
  Object.assign(globalThis,{
    location:{reload:()=>reloads++},
    document:{querySelector:s=>els[s.slice(1)],createElement:tag=>{assert.equal(tag,'button');return new Element();},documentElement:{dataset:{theme:'light'}},addEventListener:(type,fn)=>{assert.equal(type,'faceboard-theme');themeHandler=fn;}},
    EventSource:Events,Image:Img,
    addEventListener:(type,fn)=>{assert.equal(type,'resize');resizeHandler=fn;fn();},
    fetch:async (...args)=>request(...args),requestAnimationFrame:raf,cancelAnimationFrame:()=>{rafCallback=null;},matchMedia:undefined
  });
  t.after(()=>Object.assign(globalThis,old));
  await import('../public/app.js');
  resizeHandler(); // initial Canvas already exists
  await flush();
  assert(calls.some(x=>x[0]==='ellipse'),'the face must render before any SSE screen');
  assert(!calls.some(x=>x[0]==='text'),'disconnected: face only, no wording or arrows');
  sse.onerror();await flush();
  assert(!calls.some(x=>x[0]==='text'),'still disconnected: face only');
  calls.length=0;
  const face={expression:'normal',state:'idle'};
  const base={id:'a',layout:'face',face,caption:'',board:null,buttons:[]};
  sse.emit('screen',{screen:{...base,face:{expression:'normal',state:'speaking'}},revision:'speaking',pressed:null});
  sse.emit('screen',{screen:base,revision:'idle',pressed:null});
  assert.equal(els.screen.dataset.hasButtons,'false');
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='Faceboard'),'standalone display keeps its brand');
  assert(!calls.some(x=>x[0]==='text'&&x[1]!=='Faceboard'));
  assert(!calls.some(x=>x[0]==='image'),'no voice guidance before overlay arrives');
  assert.equal(rafCallback,null,'standalone face is still');
  calls.length=0;
  sse.emit('overlay',{caption:null,buttons:[{id:'other',label:'Other',enabled:true}],revision:'not-voice'});
  await flush();assert(!calls.some(x=>x[0]==='image'));assert(!calls.some(x=>x[0]==='text'&&x[1]!=='Faceboard'));
  calls.length=0;
  sse.emit('overlay',{caption:null,buttons:[{id:'wake',label:'マイク',enabled:false,icon:'microphone'}],revision:'voice'});
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='Zzz'));
  assert(calls.some(x=>x[0]==='image'),'idle arrows render');
  assert(!calls.some(x=>x[0]==='text'&&x[1]==='待機中'));
  assert(calls.some(x=>x[0]==='ellipse'));
  const sleeping=rafCallback;rafCallback=null;sleeping(performance.now()+100);
  assert.ok(rafCallback);
  calls.length=0;
  sse.emit('overlay',{caption:null,buttons:[],revision:'no-voice'});
  await flush();assert(!calls.some(x=>x[0]==='image'));assert(!calls.some(x=>x[0]==='text'&&x[1]!=='Faceboard'));
  assert.equal(rafCallback,null);
  calls.length=0;
  sse.emit('overlay',{caption:null,buttons:[{id:'microphone',label:'×',enabled:false}],revision:'active-voice'});
  await flush();assert(calls.some(x=>x[0]==='text'&&x[1]==='Zzz'));
  globalThis.matchMedia=()=>({matches:true});
  calls.length=0;
  sse.emit('status',{revision:'idle',face:{expression:'normal',state:'speaking'},caption:''});
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='Faceboard'));
  assert(!calls.some(x=>x[0]==='text'&&['Zzz','お話ししています'].includes(x[1])));
  assert.equal(rafCallback,null);
  calls.length=0;
  sse.emit('overlay',{caption:'字幕',buttons:[{id:'microphone',label:'マイク',enabled:false,icon:'microphone'}],revision:'speaking-overlay'});
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='Faceboard'),'overlay caption updates must not revert speaking to face-only idle');
  assert(!calls.some(x=>x[0]==='text'&&x[1]==='Zzz'));
  const callButtons=[{id:'microphone',label:'×',enabled:true}];
  sse.emit('overlay',{caption:null,buttons:callButtons,avatar:null,revision:'call-listening'});
  await flush();
  assert.equal(els['face-state'].textContent,'speaking');
  const lipAvatar={schema:2,demo:true,orientation:'landscape',objects:[{id:'lip',type:'ellipse',x:200,y:100,w:100,h:100,color:'#112233'}]};
  sse.emit('overlay',{caption:'発話',buttons:callButtons,avatar:lipAvatar,revision:'call-talking'});
  await flush();
  assert.equal(els['mini-board'].hidden,false);
  sse.emit('overlay',{caption:null,buttons:callButtons,avatar:null,revision:'call-listening'});
  await flush();
  assert.equal(els['mini-board'].hidden,true);
  calls.length=0;
  sse.onerror();await flush();
  assert(!calls.some(x=>x[0]==='text'),'disconnected board omits screen text even after speaking');
  assert(calls.some(x=>x[0]==='ellipse'));
  assert.equal(els['face-state'].textContent,'speaking');
  sse.emit('overlay',{caption:null,buttons:[{id:'microphone',label:'マイク',enabled:true,icon:'microphone'}],revision:'speaking-overlay-2'});
  sse.emit('screen',{screen:base,revision:'idle',pressed:null});await flush();
  globalThis.matchMedia=()=>({matches:false});
  sse.emit('status',{revision:'idle',face,caption:''});
  await flush();assert.ok(rafCallback);
  const stalePaint=rafCallback;calls.length=0;
  const object=(type,fields={})=>({type,x:1,y:2,w:25,h:10,...fields});
  const drawing={orientation:'portrait',objects:[object('rect',{color:'#112233'}),object('line'),object('text',{text:'abcd\nef'}),object('text'),object('text',{x:670,y:1199,text:'abcd'}),object('text',{x:675,text:'skip'}),object('text',{y:1200,text:'skip'}),object('image',{src:'data:image/png;base64,AAAA'}),object('image',{src:'data:image/png;base64,BBBB'}),object('future')]};
  const screen={...base,layout:'content',board:drawing,caption:'Choose',buttons:[{id:'yes',label:'はい'}]};
  const snapshot={screen,revision:'r1',pressed:null};
  sse.emit('screen',snapshot);
  assert.equal(els.screen.dataset.hasButtons,'true');
  assert.equal(els.buttons.children[0].textContent,'はい');
  stalePaint(performance.now()+200);
  pendingImages[0].onload();pendingImages[1].onerror();await flush();
  assert.equal(els.board.width,1200);assert.equal(els.board.height,675);
  assert(calls.some(x=>x[0]==='line'));assert(calls.some(x=>x[0]==='image'));
  assert.deepEqual(calls.filter(x=>x[0]==='text').map(x=>x[1]),['ab','cd','ef','']);
  assert(calls.some(x=>x[0]==='roundRect'));assert(calls.some(x=>x[0]==='clip'&&x[1]===0&&x[2]===0&&x[3]===675&&x[4]===1200));
  // A viewport change repaints the same scene at the new Canvas size.
  els.board.clientWidth=800;els.board.clientHeight=450;resizeHandler();
  assert.equal(els.board.width,800);assert.equal(els.board.height,450);
  els.board.clientWidth=1200;els.board.clientHeight=675;resizeHandler();
  assert.equal(els.board.width,1200);assert.equal(els.board.height,675);
  sse.emit('status',{revision:'stale',face:{expression:'sad',state:'thinking'},caption:'ignore'});
  assert.equal(els.caption.textContent,'Choose');
  sse.emit('status',{revision:'r1',face:{expression:'happy',state:'speaking'},caption:'Speaking'});
  assert.equal(els['face-state'].textContent,'speaking');assert.equal(els.caption.textContent,'Speaking');
  const oldButton=els.buttons.children[0];
  sse.onerror();assert.equal(oldButton.disabled,true);oldButton.handlers.click();
  assert.equal(els.connection.dataset.disconnected,'true');assert.match(els.connection.textContent,/接続が切れました/);assert.equal(els.caption.textContent,els.connection.textContent);assert.equal(els.caption.ariaLive,'off');
  els.board.clientWidth=0;els.board.clientHeight=0;
  sse.emit('screen',{...snapshot,revision:'r2',screen:{...screen,board:{orientation:'landscape',objects:[]}}});await flush();
  els.board.clientWidth=1200;els.board.clientHeight=675;
  assert.equal(els.board.width,1200);assert.equal(els.connection.textContent,'');
  assert.equal(els.connection.dataset.disconnected,undefined);
  oldButton.handlers.click(); // old revision cannot submit
  let resolveRequest, called=0;
  request=(url,options)=>{called++;assert.equal(url,'/press');assert.equal(JSON.parse(options.body).revision,'r2');return new Promise(r=>resolveRequest=r);};
  const currentButton=els.buttons.children[0];currentButton.handlers.click();currentButton.handlers.click();
  assert.equal(called,1);assert.equal(currentButton.disabled,true);
  resolveRequest({ok:false});await flush();assert.match(els.connection.textContent,/回答を確認できません/);assert.equal(els.caption.textContent,els.connection.textContent);
  request=async()=>({ok:true});
  currentButton.handlers.click();await flush();assert.equal(currentButton.disabled,true);
  currentButton.handlers.click(); // already pressed
  sse.emit('pressed',{revision:'stale',pressed:{buttonId:'no'}});
  sse.emit('pressed',{revision:'r2',pressed:{buttonId:'yes'}});
  assert.equal(currentButton.disabled,true);
  sse.emit('screen',{...snapshot,revision:'r3'});
  // Start an asynchronous image render, then replace it with the new screen.
  sse.emit('screen',{...snapshot,revision:'r4',screen:{...screen,board:{orientation:'landscape',objects:[]}}});
  pendingImages[2].onload();pendingImages[3].onerror();await flush();
  assert.equal(els.board.width,1200);
  let finish;
  request=()=>new Promise(r=>finish=r);
  els.buttons.children[0].handlers.click();
  sse.emit('screen',{...snapshot,revision:'r5',screen:{...screen,board:{orientation:'landscape',objects:[]}}});
  finish({ok:true});await flush();
  assert.equal(els.buttons.children[0].disabled,false);
  // Late request failures cannot replace the disconnected or recovered caption.
  request=()=>new Promise(r=>finish=r);
  els.buttons.children[0].handlers.click();sse.onerror();finish({ok:false});await flush();
  assert.equal(els.caption.textContent,'接続が切れました。再接続中…');
  sse.emit('screen',{...snapshot,revision:'r5a'});
  els.buttons.children[0].handlers.click();sse.onerror();sse.emit('screen',{...snapshot,revision:'r5'});finish({ok:false});await flush();
  assert.equal(els.caption.textContent,'Choose');
  const controls=els['persistent-controls'];
  const overlayButtons=[{id:'a',label:'Action',enabled:true,icon:'microphone'},{id:'b',label:'Other',enabled:false}];
  sse.emit('overlay',{caption:'Persistent',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'Persistent');
  assert.equal(controls.children[0].disabled,false);
  assert.equal(controls.children[0].dataset.icon,'microphone');assert.equal(controls.children[0].ariaLabel,'Action');assert.equal(controls.children[0].textContent,'');
  assert.equal(controls.children[1].textContent,'Other');
  assert.equal(els.caption.dataset.live,'true');
  sse.emit('overlay',{caption:'最初の文。次の文。最後のフレーズ',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'最後のフレーズ');
  sse.emit('overlay',{caption:'あ'.repeat(24)+'い'.repeat(8),buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'い'.repeat(8));
  sse.emit('overlay',{caption:'！？',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'！？');
  // Repeated sentences never double up, and re-emitting the same
  // caption does not rewrite the DOM (ピロピロ / left-right sway).
  sse.emit('overlay',{caption:'100。100。',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'100。');
  sse.emit('overlay',{caption:'わかりわかり',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'わかり');
  let captionWrites=0,currentCaption=els.caption.textContent;
  Object.defineProperty(els.caption,'textContent',{get:()=>currentCaption,set:v=>{captionWrites++;currentCaption=v;}});
  sse.emit('overlay',{caption:'わかりわかり',buttons:overlayButtons,revision:'o1'});
  sse.emit('status',{revision:'r5',face,caption:'Fallback'});
  assert.equal(captionWrites,0);
  assert.equal(els.caption.textContent,'わかり');
  assert.equal(controls.children[1].disabled,true);
  const first=controls.children[0];
  sse.emit('overlay',{caption:'Updated',buttons:overlayButtons,revision:'o1'});
  assert.equal(controls.children[0],first);
  assert.equal(els.caption.textContent,'Updated');
  const answer=els.buttons.children[0];
  sse.emit('status',{revision:'r5',face,caption:'Fallback'});
  assert.equal(els.caption.textContent,'Updated');
  assert.equal(els.buttons.children[0],answer);
  sse.emit('notice',{text:'音量 85%',expiresAt:Date.now()+2000});
  assert.equal(els.caption.textContent,'音量 85%');
  t.mock.timers.tick(1000);
  sse.emit('overlay',{caption:'New speech',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'音量 85%');
  sse.emit('notice',{text:'音量 85%',expiresAt:Date.now()+2000});
  t.mock.timers.tick(1100);assert.equal(els.caption.textContent,'音量 85%');
  t.mock.timers.tick(1000);assert.equal(els.caption.textContent,'New speech');
  sse.emit('notice',{text:'stale',expiresAt:Date.now()-1});assert.equal(els.caption.textContent,'New speech');
  t.mock.timers.tick(2100);
  sse.emit('notice',{text:'消音',expiresAt:Date.now()+2000});
  t.mock.timers.tick(2000);assert.equal(els.caption.textContent,'');
  sse.emit('overlay',{caption:'Updated',buttons:overlayButtons,revision:'o1'});
  t.mock.timers.tick(4000);
  sse.emit('overlay',{caption:'Updated',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'Updated');
  t.mock.timers.tick(1000);
  assert.equal(els.caption.textContent,'');
  sse.emit('status',{revision:'r5',face,caption:'Fallback'});
  sse.emit('overlay',{caption:'Updated',buttons:overlayButtons,revision:'o1'});
  assert.equal(els.caption.textContent,'','unchanged text must remain expired');
  sse.emit('overlay',{caption:'Fresh',buttons:overlayButtons,revision:'o1'});
  t.mock.timers.tick(4999);
  assert.equal(els.caption.textContent,'Fresh');
  sse.emit('overlay',{caption:'New phrase',buttons:overlayButtons,revision:'o1'});
  t.mock.timers.tick(1);
  assert.equal(els.caption.textContent,'New phrase','a fresh phrase resets expiry');
  t.mock.timers.tick(5000);
  assert.equal(els.caption.textContent,'');

  controls.children[1].handlers.click();
  sse.onerror();first.handlers.click();assert.equal(first.disabled,true);
  sse.emit('screen',{...snapshot,revision:'r6'});
  first.handlers.click();assert.equal(first.disabled,true);
  sse.emit('overlay',{caption:'',buttons:overlayButtons,revision:'o2'});
  assert.equal(els.caption.textContent,'');
  first.handlers.click(); // stale revision
  let finishControl,controlCalls=0;
  request=(url,options)=>{assert.equal(url,'/overlay/press');assert.deepEqual(JSON.parse(options.body),{id:'a',revision:'o2'});controlCalls++;return new Promise(r=>finishControl=r);};
  const second=controls.children[0];second.handlers.click();second.handlers.click();
  assert.equal(controlCalls,1);assert.equal(second.disabled,true);
  finishControl({ok:false});await flush();assert.match(els.connection.textContent,/操作を確認できません/);assert.equal(els.caption.textContent,els.connection.textContent);
  second.handlers.click();finishControl({ok:true});await flush();assert.equal(second.disabled,true);
  second.handlers.click();
  sse.emit('overlay',{caption:null,buttons:overlayButtons,revision:'o3'});
  assert.equal(els.caption.textContent,'Choose');assert.equal(els.caption.dataset.live,'false');
  request=()=>new Promise(r=>finishControl=r);
  controls.children[0].handlers.click();
  sse.emit('overlay',{caption:'New',buttons:overlayButtons,revision:'o4'});
  finishControl({ok:true});await flush();assert.equal(controls.children[0].disabled,false);
  controls.children[0].handlers.click();sse.onerror();finishControl({ok:false});await flush();
  assert.equal(els.caption.textContent,'接続が切れました。再接続中…');
  sse.emit('screen',{...snapshot,revision:'r6'});sse.emit('overlay',{caption:'New',buttons:overlayButtons,revision:'o4a'});
  controls.children[0].handlers.click();sse.onerror();sse.emit('screen',{...snapshot,revision:'r6'});sse.emit('overlay',{caption:'New',buttons:overlayButtons,revision:'o4a'});finishControl({ok:false});await flush();
  assert.equal(els.caption.textContent,'New');
  sse.emit('overlay',{caption:null,buttons:[{id:'x',label:'×',enabled:true}],revision:'o4b'});
  assert.equal(controls.children[0].textContent,'×');
  assert.equal(controls.children[0].dataset.icon,'close');
  sse.emit('overlay',{caption:null,buttons:[],revision:'o5'});
  assert.equal(controls.children.length,0);
  const mini=els['mini-board'];
  const avatar={schema:2,demo:true,orientation:'landscape',objects:[{id:'avatar-shape',type:'ellipse',x:200,y:100,w:300,h:300,color:'#112233',animation:{durationMs:1000,iterations:'infinite',keyframes:[{t:0,scaleY:1},{t:1000,scaleY:0.5}]}}]};
  sse.emit('overlay',{caption:'Mini',buttons:[],revision:'o5',avatar});
  await flush();assert.equal(mini.hidden,false);assert.equal(mini.width,120);assert.equal(mini.height,67);
  const miniPaint=rafCallback;assert.ok(miniPaint);
  sse.emit('overlay',{caption:'Mini updated',buttons:[],revision:'o5',avatar});
  assert.equal(rafCallback,miniPaint);
  miniPaint(performance.now()+100);
  const staleMini=rafCallback;assert.ok(staleMini);
  globalThis.matchMedia=()=>({matches:true});
  resizeHandler();assert.equal(rafCallback,null);
  sse.emit('overlay',{caption:null,buttons:[],revision:'o5',avatar:null});
  assert.equal(mini.hidden,true);staleMini(performance.now()+100);
  const still={...avatar,objects:[{...avatar.objects[0],animation:undefined}]};
  mini.clientWidth=mini.clientHeight=0;
  sse.emit('overlay',{caption:'Static',buttons:[],revision:'o5',avatar:still});
  await flush();assert.equal(mini.width,1200);assert.equal(mini.height,675);
  assert.equal(rafCallback,null);
  // A hidden or replaced avatar must ignore a late prepareBoard completion.
  sse.emit('overlay',{caption:'Animated',buttons:[],revision:'o5',avatar});
  sse.emit('overlay',{caption:null,buttons:[],revision:'o5',avatar:null});
  await flush();assert.equal(mini.hidden,true);resizeHandler();
  document.documentElement.dataset.theme='dark';
  themeHandler();await flush();
  calls.length=0;
  sse.emit('screen',{screen:base,revision:'dark',pressed:null});
  sse.emit('overlay',{caption:null,buttons:[{id:'microphone',label:'マイク',enabled:true,icon:'microphone'}],revision:'dark-voice'});
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='Zzz'),'dark idle board still renders');
  assert(!calls.some(x=>x[0]==='text'&&x[1]==='Faceboard'),'dark omits the dark wordmark');
  calls.length=0;
  sse.emit('status',{revision:'dark',face,caption:''});
  await flush();
  assert(calls.some(x=>x[0]==='ellipse'),'dark board repaints from cache');
  calls.length=0;themeHandler();await flush();
  assert(calls.some(x=>x[0]==='ellipse'),'theme event repaints the face board');
  document.documentElement.dataset.theme='light';
  sse.onerror();sse.emit('screen',{...snapshot,revision:'same'},'instance-a');assert.equal(reloads,0);
  sse.onerror();sse.emit('screen',{...snapshot,revision:'new'},'instance-b');assert.equal(reloads,1);assert.equal(sse.closed,true);
});
