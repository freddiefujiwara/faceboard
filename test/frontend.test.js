import test from 'node:test';
import assert from 'node:assert/strict';
class Element {
  constructor(){this.dataset={};this.children=[];this.textContent='';this.disabled=false;this.hidden=false;this.handlers={};this.classes=new Set();this.classList={toggle:(name,force)=>force?this.classes.add(name):this.classes.delete(name),contains:name=>this.classes.has(name)};}
  querySelectorAll(){return this.children;}
  replaceChildren(){this.children=[];}
  append(el){this.children.push(el);}
  addEventListener(type,fn){this.handlers[type]=fn;}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('frontend renders Board JSON, handles actions, stale events and reconnects',async t=>{
  const ids=['screen','face','face-state','caption','content','buttons','board','connection'];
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
  let rafCallback=null;
  const raf=cb=>{rafCallback=cb;return 1;};
  let sse;
  class Events {
    constructor(path){assert.equal(path,'/events');this.handlers={};sse=this;}
    addEventListener(type,fn){this.handlers[type]=fn;}
    emit(type,data){this.handlers[type]({data:JSON.stringify(data)});}
  }
  const pendingImages=[];
  class Img {
    set src(src){this.value=src;pendingImages.push(this);}
  }
  let request;
  const old={document:globalThis.document,EventSource:globalThis.EventSource,Image:globalThis.Image,fetch:globalThis.fetch,requestAnimationFrame:globalThis.requestAnimationFrame,cancelAnimationFrame:globalThis.cancelAnimationFrame,matchMedia:globalThis.matchMedia,addEventListener:globalThis.addEventListener};
  let resizeHandler;
  Object.assign(globalThis,{
    document:{querySelector:s=>els[s.slice(1)],createElement:tag=>{assert.equal(tag,'button');return new Element();}},
    EventSource:Events,Image:Img,
    addEventListener:(type,fn)=>{assert.equal(type,'resize');resizeHandler=fn;},
    fetch:async (...args)=>request(...args),requestAnimationFrame:raf,cancelAnimationFrame:()=>{rafCallback=null;},matchMedia:undefined
  });
  t.after(()=>Object.assign(globalThis,old));
  await import('../public/app.js');
  resizeHandler(); // before the first screen there is nothing to repaint
  const face={expression:'normal',state:'idle'};
  const base={id:'a',layout:'face',face,caption:'',board:null,buttons:[]};
  sse.emit('screen',{screen:{...base,face:{expression:'normal',state:'speaking'}},revision:'speaking',pressed:null});
  sse.emit('screen',{screen:base,revision:'idle',pressed:null});
  assert.equal(els.screen.dataset.hasButtons,'false');
  assert.equal(els.content.hidden,false);assert.equal(els.face.hidden,false);assert.equal(els.face.classList.contains('visually-hidden'),true);
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='待機中'));
  assert(calls.some(x=>x[0]==='ellipse'));
  const blink=rafCallback;rafCallback=null;blink(performance.now()+100);
  assert.ok(rafCallback);
  globalThis.matchMedia=()=>({matches:true});
  sse.emit('status',{revision:'idle',face:{expression:'normal',state:'speaking'},caption:''});
  await flush();
  assert(calls.some(x=>x[0]==='text'&&x[1]==='発話中'));
  assert.equal(rafCallback,null);
  globalThis.matchMedia=()=>({matches:false});
  sse.emit('status',{revision:'idle',face,caption:''});
  await flush();assert.ok(rafCallback);
  const stalePaint=rafCallback;calls.length=0;
  const object=(type,fields={})=>({type,x:1,y:2,w:25,h:10,...fields});
  const drawing={orientation:'portrait',objects:[object('rect',{color:'#112233'}),object('line'),object('text',{text:'abcd\nef'}),object('text'),object('text',{x:670,y:1199,text:'abcd'}),object('text',{x:675,text:'skip'}),object('text',{y:1200,text:'skip'}),object('image',{src:'data:image/png;base64,AAAA'}),object('image',{src:'data:image/png;base64,BBBB'}),object('future')]};
  const screen={...base,layout:'content',board:drawing,caption:'Choose',buttons:[{id:'yes',label:'はい'}]};
  const snapshot={screen,revision:'r1',pressed:null};
  sse.emit('screen',snapshot);
  assert.equal(els.content.hidden,false);assert.equal(els.face.hidden,false);assert.equal(els.face.classList.contains('visually-hidden'),false);assert.equal(els.screen.dataset.hasButtons,'true');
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
  assert.equal(els.face.dataset.state,'speaking');assert.equal(els.caption.textContent,'Speaking');
  const oldButton=els.buttons.children[0];
  sse.onerror();assert.equal(oldButton.disabled,true);oldButton.handlers.click();
  assert.equal(els.connection.dataset.disconnected,'true');assert.match(els.connection.textContent,/接続が切れました/);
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
  resolveRequest({ok:false});await flush();assert.match(els.connection.textContent,/回答を確認できません/);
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
});
