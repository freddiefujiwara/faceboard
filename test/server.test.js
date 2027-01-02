import test from 'node:test';
import assert from 'node:assert/strict';
import {createFaceboard} from '../src/server.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {readFile,writeFile} from 'node:fs/promises';
const example=JSON.parse(await readFile(new URL('../examples/yes-no.json',import.meta.url),'utf8'));
async function setup(t,stateFile=null){
  const app=createFaceboard({stateFile});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(()=>app.close());
  const port=app.server.address().port;
  const base='http://127.0.0.1:'+port;
  const get=(route,headers={})=>fetch(base+route,{headers});
  const post=(route,data,headers={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1',...headers},body:JSON.stringify(data)});
  return {app,base,port,get,post};
}
async function sse(base){
  const controller=new AbortController();
  const response=await fetch(base+'/events',{signal:controller.signal});
  const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
  return {close:()=>controller.abort(),async next(){
    while(!buffer.includes('\n\n')){const {done,value}=await reader.read();assert(!done);buffer+=decoder.decode(value,{stream:true});}
    const end=buffer.indexOf('\n\n'),message=buffer.slice(0,end);buffer=buffer.slice(end+2);
    const [event,data]=message.split('\n');return [event.slice(7),JSON.parse(data.slice(6))];
  }};
}
test('server pushes initial screens, status and button results over SSE',async t=>{
  const {base,post,get}=await setup(t);
  const stream=await sse(base);t.after(stream.close);
  assert.equal((await stream.next())[1].screen.layout,'face');
  assert.deepEqual(await stream.next(),['overlay',await (await get('/overlay')).json()]);
  const published=await (await post('/screen',example)).json();
  assert.deepEqual(await stream.next(),['screen',published]);
  const status=await post('/status',{id:example.id,face:{state:'listening'},caption:'選択してください'});
  assert.equal(status.status,200);
  const [event,patch]=await stream.next();assert.equal(event,'status');assert.equal(patch.face.state,'listening');
  const wait=get('/wait?timeout=2',{'X-Faceboard':'1'});
  const press={screenId:example.id,revision:published.revision,buttonId:'yes'};
  assert.equal((await post('/press',press)).status,200);
  assert.deepEqual(await (await wait).json(),{screenId:example.id,buttonId:'yes'});
  assert.deepEqual(await stream.next(),['pressed',{revision:published.revision,pressed:{screenId:example.id,buttonId:'yes'}}]);
  assert.equal((await post('/press',press)).status,409);
  assert.deepEqual(await (await get('/wait?timeout=0',{'X-Faceboard':'1'})).json(),{reason:'already_delivered'});
});
test('press before wait is buffered; stale revision and replaced wait rejected',async t=>{
  const {post,get}=await setup(t);
  const first=await (await post('/screen',example)).json();
  assert.equal((await post('/screen',{faceboard:1})).status,409);
  assert.equal((await post('/press',{screenId:example.id,revision:first.revision,buttonId:'no'})).status,200);
  assert.equal((await post('/screen',{faceboard:1})).status,409);
  assert.equal((await (await get('/wait?timeout=0',{'X-Faceboard':'1'})).json()).buttonId,'no');
  const second=await(await post('/screen',example)).json();
  assert.notEqual(first.revision,second.revision);
  assert.equal((await post('/press',{screenId:example.id,revision:first.revision,buttonId:'yes'})).status,409);
  assert.equal((await post('/press',{screenId:example.id,revision:second.revision,buttonId:'invalid'})).status,409);
  assert.deepEqual(await(await get('/wait?timeout=0.01',{'X-Faceboard':'1'})).json(),{reason:'timeout'});
  assert.equal((await post('/screen',{faceboard:1})).status,200);
});
test('cross-origin requests and malformed mutations cannot update local screen',async t=>{
  const {post,get,base}=await setup(t);
  assert.equal((await post('/screen',example,{'X-Faceboard':'0'})).status,403);
  assert.equal((await post('/screen',example,{Origin:'https://attacker.invalid'})).status,403);
  const rejectedHost=await new Promise((resolve,reject)=>{
    const req=http.request(base+'/screen',{method:'POST',headers:{Host:'attacker.invalid','X-Faceboard':'1','Content-Type':'application/json'}},res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);req.end(JSON.stringify(example));
  });
  assert.equal(rejectedHost,403);
  assert.equal((await post('/screen',example,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await post('/screen',{faceboard:2})).status,400);
  assert.equal((await get('/wait?timeout=0')).status,403);
  assert.equal((await get('/state')).status,200);
  assert.equal((await(await get('/state')).json()).screen.layout,'face');
  const page=await fetch(base);assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const html=await page.text();
  assert.match(html,/<canvas id="board"/);
  assert.match(html,/id="assistant-status"/);
  assert.doesNotMatch(html,/id="face"|class="avatar"/);
  assert.match(html,/"faceboard-ui":"\/faceboard-ui\/initial-boards.mjs"/);
  const ui=await get('/faceboard-ui/initial-boards.mjs');
  assert.equal(ui.status,200);
  assert.match(ui.headers.get('content-type'),/javascript/);
  assert.equal(await ui.text(),await readFile(new URL('./initial-boards.mjs',import.meta.resolve('faceboard-ui')),'utf8'));
  assert.equal((await get('/initial-boards.js')).status,404);
  assert.equal((await get('/faceboard-ui/index.mjs')).status,404);
});
test('state persists, but button result does not leak across restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'screen.json');
  const first=await setup(t,file);
  const published=await(await first.post('/screen',example)).json();
  await first.post('/press',{screenId:example.id,revision:published.revision,buttonId:'yes'});
  const second=await setup(t,file);
  const state=await(await second.get('/state')).json();
  assert.equal(state.screen.id,example.id);assert.equal(state.pressed,null);assert.notEqual(state.revision,published.revision);
});
function cli(args,input){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['bin/faceboard.js',...args],{stdio:['pipe','pipe','pipe']});
    let out='',err='';child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
    child.on('error',reject);child.on('exit',code=>{if(code)reject(new Error(err));else resolve(JSON.parse(out));});
    child.stdin.end(input);
  });
}
test('CLI show from stdin, waiting for real HTTP press, idle/status',async t=>{
  const {port,post}=await setup(t);
  const args=['--port',String(port)];
  const published=await cli(['show','-',...args],JSON.stringify(example));
  assert.equal(published.screen.id,example.id);
  const wait=cli(['wait','--timeout','3',...args]);
  assert.equal((await post('/press',{screenId:example.id,revision:published.revision,buttonId:'no'})).status,200);
  assert.equal((await wait).buttonId,'no');
  assert.equal((await cli(['idle',...args])).screen.layout,'face');
  assert.equal((await cli(['status',...args])).screen.layout,'face');
  const thinking=await cli(['thinking','資料を','確認中',...args]);
  assert.equal(thinking.screen.face.state,'thinking');
  assert.equal(thinking.screen.caption,'資料を 確認中');
  await assert.rejects(cli(['thinking',...args]),/progress caption/);
  await cli(['show','-',...args],JSON.stringify(example));
  await assert.rejects(cli(['thinking','進捗',...args]),/interaction is active/);
  assert.equal((await cli(['idle','--force',...args])).screen.layout,'face');
});
test('health, asset routing, same-origin requests and malformed bodies',async t=>{
  const {base,post,get}=await setup(t);
  assert.deepEqual(await(await get('/health')).json(),{ok:true});
  assert.match((await get('/app.js')).headers.get('content-type'),/javascript/);
  assert.match((await get('/style.css')).headers.get('content-type'),/css/);
  // Live captions: fixed-width left-aligned box, large type, so
  // phrase-length changes cannot sway them left/right (ピロピロ).
  const css=await(await get('/style.css')).text();
  const liveCaption=css.match(/#caption\[data-live=true\]\{([^}]+)\}/)[1];
  assert.match(liveCaption,/position:absolute;left:50%;transform:translateX\(-50%\);bottom:max\(12px,env\(safe-area-inset-bottom\)\)/);
  assert.match(liveCaption,/line-height:1\.35;color:#F8FAFA;max-height:3\.4em;overflow:hidden/);
  assert.equal((await get('/no-such-route')).status,404);
  assert.equal((await post('/no-such-route',{})).status,404);
  assert.equal((await post('/screen',example,{'Sec-Fetch-Site':'cross-site'})).status,403);
  const accepted=await post('/screen',example,{Origin:base});assert.equal(accepted.status,200);
  assert.equal((await post('/status',{id:'different'})).status,400);
  for(const timeout of ['no','-1','301'])assert.equal((await get('/wait?timeout='+timeout,{'X-Faceboard':'1'})).status,400);
  assert.equal((await post('/press',null)).status,409);
  assert.equal((await post('/press',{screenId:'not-this'})).status,409);
  const malformed=await fetch(base+'/screen',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:'{broken'});
  assert.equal(malformed.status,400);
  assert.equal((await post('/screen',{tooBig:'x'.repeat(6200001)})).status,413);
});
test('waiters are bounded; first click is delivered once; replacement releases pending waiters',async t=>{
  const {app,post,get}=await setup(t);
  const published=await(await post('/screen',example)).json();
  async function waiting(){
    const ready=once(app.server,'request');
    const pending=get('/wait',{'X-Faceboard':'1'});
    await ready;
    return {pending};
  }
  const waits=[];
  for(let i=0;i<16;i++)waits.push((await waiting()).pending);
  assert.equal((await get('/wait?timeout=0',{'X-Faceboard':'1'})).status,429);
  assert.equal((await post('/press',{screenId:example.id,revision:published.revision,buttonId:'yes'})).status,200);
  const outcomes=await Promise.all(waits.map(async p=>(await p).json()));
  assert.equal(outcomes.filter(o=>o.buttonId==='yes').length,1);
  assert.equal(outcomes.filter(o=>o.reason==='already_delivered').length,15);
  await post('/screen',example);
  const active=(await waiting()).pending;
  assert.equal((await post('/screen',{faceboard:1})).status,409);
  const short=(await waitingWithTimeout()).pending;
  async function waitingWithTimeout(){
    const ready=once(app.server,'request');
    const pending=get('/wait?timeout=0.01',{'X-Faceboard':'1'});
    await ready;
    return {pending};
  }
  assert.deepEqual(await(await short).json(),{reason:'timeout'});
  assert.equal((await post('/screen',{faceboard:1})).status,409);
  assert.equal((await post('/screen?force=1',{faceboard:1})).status,200);
  assert.deepEqual(await(await active).json(),{reason:'screen_changed'});
});
test('SSE capacity, heartbeat and reconnect return current snapshot',async t=>{
  const app=createFaceboard({heartbeatMs:10});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const streams=[];
  for(let i=0;i<16;i++)streams.push(await sse(base));
  t.after(()=>streams.forEach(x=>x.close()));
  assert.equal((await fetch(base+'/events')).status,429);
  streams.forEach(x=>x.close());
  await new Promise(r=>setTimeout(r,30));
  const response=await fetch(base+'/events');const reader=response.body.getReader();
  let text='';while(!text.includes(': heartbeat')){const next=await reader.read();text+=Buffer.from(next.value).toString();}
  assert.match(text,/event: screen/);assert.match(text,/: heartbeat/);await reader.cancel();
});
test('oversized chunked send is refused without updating the screen',async t=>{
  const {base,get}=await setup(t);
  const response=await fetch(base+'/screen',{method:'POST',duplex:'half',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:(async function*(){for(let i=0;i<7;i++)yield 'x'.repeat(1000000);})()});
  assert.equal(response.status,413);
  assert.equal((await(await get('/state')).json()).screen.layout,'face');
});
test('slow SSE client is disconnected instead of accumulating queued updates',async t=>{
  const {app,base,post}=await setup(t);
  let target;
  app.server.on('request',(req,res)=>{if(req.url==='/events')target=res;});
  const stream=await sse(base);
  await stream.next();
  Object.defineProperty(target,'writableLength',{value:12_400_001,configurable:true});
  await post('/screen',example);
  assert.equal(target.destroyed,true);
  stream.close();
});
test('premature send disconnect leaves state unchanged; close is idempotent',async t=>{
  const {app,base,get}=await setup(t);
  const ready=once(app.server,'request');
  const req=http.request(base+'/screen',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'}});
  req.on('error',()=>{});req.write('{');
  await ready;req.destroy();
  await new Promise(r=>setTimeout(r,20));
  assert.equal((await(await get('/state')).json()).screen.layout,'face');
  const first=app.close();assert.equal(app.close(),first);await first;
});

test('persistent overlay is independent of screen, answer and caption status',async t=>{
  const {app,base,post,get}=await setup(t);
  const stream=await sse(base);t.after(stream.close);
  const initial=(await stream.next())[1];
  const empty=(await stream.next())[1];
  assert.deepEqual(empty,{caption:null,buttons:[],avatar:null,revision:empty.revision});
  assert.deepEqual(await(await get('/overlay')).json(),empty);
  const buttons=[{id:'control',label:'Action',enabled:true},{id:'other',label:'Other',enabled:true}];
  let overlay=await(await post('/overlay',{caption:'Hello',buttons})).json();
  assert.notEqual(overlay.revision,empty.revision);
  assert.deepEqual(await stream.next(),['overlay',overlay]);
  const published=await(await post('/screen',example)).json();
  assert.deepEqual(await stream.next(),['screen',published]);
  assert.deepEqual(await(await get('/overlay')).json(),overlay);
  const next=await(await post('/overlay',{caption:'New words'})).json();
  assert.equal(next.revision,overlay.revision);
  assert.deepEqual(next.buttons,overlay.buttons);
  assert.deepEqual(await stream.next(),['overlay',next]);
  overlay=next;
  assert.equal((await post('/status',{id:example.id,caption:'Fallback'})).status,200);
  assert.equal((await stream.next())[0],'status');
  assert.equal((await post('/overlay/press',{id:'other',revision:'stale'})).status,409);
  assert.equal((await post('/overlay/press',{id:'missing',revision:overlay.revision})).status,409);
  assert.equal((await post('/overlay/press',null)).status,409);
  assert.equal((await post('/overlay/press',{id:'control',revision:overlay.revision})).status,200);
  const disabled=(await stream.next())[1];
  assert.equal(disabled.buttons[0].enabled,false);
  assert.equal(disabled.buttons[1].enabled,true);
  assert.notEqual(disabled.revision,overlay.revision);
  assert.equal((await post('/overlay/press',{id:'control',revision:disabled.revision})).status,409);
  assert.equal((await post('/overlay/press',{id:'control',revision:overlay.revision})).status,409);
  assert.equal((await post('/overlay/press',{id:'other',revision:disabled.revision})).status,200);
  overlay=(await stream.next())[1];
  assert.equal((await post('/overlay',{caption:''})).status,200);
  assert.equal((await stream.next())[1].caption,'');
  assert.deepEqual(await(await get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).json(),{id:'control'});
  assert.deepEqual(await(await get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).json(),{id:'other'});
  assert.deepEqual(await(await get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).json(),{reason:'timeout'});
  assert.deepEqual(await(await get('/state')).json(),{...published,screen:{...published.screen,caption:'Fallback'}});
  assert.equal((await post('/press',{screenId:example.id,revision:published.revision,buttonId:'yes'})).status,200);
  assert.equal((await stream.next())[0],'pressed');
  assert.deepEqual(await(await get('/wait?timeout=0',{'X-Faceboard':'1'})).json(),{screenId:example.id,buttonId:'yes'});
  assert.equal((await post('/screen',{faceboard:1})).status,200);
  assert.equal((await stream.next())[0],'screen');
  assert.equal((await post('/overlay',{caption:null})).status,200);
  const saved=(await stream.next())[1];
  assert.equal(saved.caption,null);assert.equal(saved.revision,overlay.revision);
  const reconnect=await sse(base);t.after(reconnect.close);
  assert.equal((await reconnect.next())[0],'screen');
  assert.deepEqual(await reconnect.next(),['overlay',saved]);
});

test('overlay validates strict patches and uses the common security controls',async t=>{
  const {post,get}=await setup(t);
  const empty=await(await get('/overlay')).json();
  for(const input of [null,[],{unexpected:1},{avatar:1},{avatar:{schema:2,demo:true,objects:[{}]}},{caption:1},{caption:'x'.repeat(2001)},{buttons:null},{buttons:Array(7).fill({})},{buttons:[null]},{buttons:[{id:'a',label:'a',enabled:true,exec:'x'}]},{buttons:[{id:'a',label:'a',enabled:true,icon:'<svg>'}]},{buttons:[{id:'a',label:' ',enabled:true}]},{buttons:[{id:'a',label:'a'}]},{buttons:[{id:'a',label:'x'.repeat(121),enabled:true}]},{buttons:[{id:'a!',label:'a',enabled:true}]},{buttons:[{id:'a',label:'a',enabled:true},{id:'a',label:'b',enabled:false}]}]){
    assert.equal((await post('/overlay',input)).status,400,JSON.stringify(input).slice(0,100));
  }
  assert.deepEqual(await(await post('/overlay',{})).json(),empty);
  for(const route of ['/overlay','/overlay/press']){
    assert.equal((await post(route,{}, {'X-Faceboard':'0'})).status,403);
    assert.equal((await post(route,{}, {Origin:'https://attacker.invalid'})).status,403);
    assert.equal((await post(route,{}, {'Content-Type':'text/plain'})).status,415);
  }
  assert.equal((await get('/overlay/wait')).status,403);
  for(const timeout of ['-1','301','NaN']) assert.equal((await get('/overlay/wait?timeout='+timeout,{'X-Faceboard':'1'})).status,400);
  assert.deepEqual(await(await get('/overlay')).json(),empty);
});

test('overlay action waiting is bounded, FIFO and independent of answer waiters',async t=>{
  const {app,post,get,base}=await setup(t);
  async function waiting(path='/overlay/wait'){
    const started=once(app.server,'request');
    const pending=get(path,{'X-Faceboard':'1'});
    await started;return {pending};
  }
  const buttons=Array.from({length:6},(_,i)=>({id:'b'+i,label:'B'+i,enabled:true}));
  let overlay=await(await post('/overlay',{buttons})).json();
  const waiters=[];
  for(let i=0;i<16;i++)waiters.push((await waiting()).pending);
  assert.equal((await get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).status,429);
  const answer=await(await post('/screen',example)).json();
  const screenWait=(await waiting('/wait')).pending;
  assert.equal((await post('/press',{screenId:example.id,revision:answer.revision,buttonId:'yes'})).status,200);
  assert.deepEqual(await(await screenWait).json(),{screenId:example.id,buttonId:'yes'});
  for(let i=0;i<6;i++){
    assert.equal((await post('/overlay/press',{id:'b'+i,revision:overlay.revision})).status,200);
    assert.deepEqual(await(await waiters[i]).json(),{id:'b'+i});
    overlay=await(await get('/overlay')).json();
  }
  // Closing pending requests must release their resources.
  const controller=new AbortController();
  const started=once(app.server,'request');
  const aborted=fetch(base+'/overlay/wait',{headers:{'X-Faceboard':'1'},signal:controller.signal});
  await started;controller.abort();await assert.rejects(aborted);
  const previous=overlay;
  overlay=await(await post('/overlay',{buttons})).json();
  assert.notEqual(overlay.revision,previous.revision);
  await app.close();
  for(const pending of waiters.slice(6)) assert.deepEqual(await(await pending).json(),{reason:'server_closed'});
});

test('explicit buttons updates cancel buffered actions, caption-only updates do not',async t=>{
  const {post,get}=await setup(t);
  const buttons=Array.from({length:6},(_,i)=>({id:'b'+i,label:'B'+i,enabled:true}));
  let overlay=await(await post('/overlay',{buttons})).json();
  for(const button of buttons){
    assert.equal((await post('/overlay/press',{id:button.id,revision:overlay.revision})).status,200);
    overlay=await(await get('/overlay')).json();
  }
  assert.equal(overlay.buttons.filter(b=>b.enabled).length,0);
  const changed=await(await post('/overlay',{caption:'Words'})).json();
  assert.equal(changed.revision,overlay.revision);
  assert.deepEqual(await(await get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).json(),{id:'b0'});
  const cleared=await(await post('/overlay',{buttons:changed.buttons})).json();
  assert.notEqual(cleared.revision,changed.revision);
  assert.deepEqual(await(await get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).json(),{reason:'timeout'});
});

test('overlay and queued actions do not survive server process restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-overlay-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'screen.json');
  const first=await setup(t,file);
  const published=await(await first.post('/screen',example)).json();
  const overlay=await(await first.post('/overlay',{caption:'private',buttons:[{id:'mic',label:'Mic',enabled:true}]})).json();
  assert.equal((await first.post('/overlay/press',{id:'mic',revision:overlay.revision})).status,200);
  await first.app.close();
  const second=await setup(t,file);
  const reset=await(await second.get('/overlay')).json();
  assert.equal(reset.caption,null);assert.equal(reset.avatar,null);assert.deepEqual(reset.buttons,[]);assert.notEqual(reset.revision,overlay.revision);
  assert.equal((await(await second.get('/state')).json()).screen.id,published.screen.id);
  assert.deepEqual(await(await second.get('/overlay/wait?timeout=0',{'X-Faceboard':'1'})).json(),{reason:'timeout'});
});

test('avatar uses validated Board JSON and does not alter controls or screen',async t=>{
  const {base,post,get}=await setup(t);
  const stream=await sse(base);t.after(stream.close);await stream.next();await stream.next();
  const buttons=[{id:'control',label:'Control',enabled:true,icon:'microphone'}];
  const first=await(await post('/overlay',{buttons})).json();await stream.next();
  const avatar={schema:2,demo:true,orientation:'landscape',objects:[{id:'shape',type:'ellipse',x:300,y:100,w:300,h:300,color:'#112233',animation:{durationMs:1000,iterations:'infinite',keyframes:[{t:0,scaleY:1},{t:1000,scaleY:0.5}]}}]};
  const snapshot=await(await post('/overlay',{avatar})).json();
  assert.equal(snapshot.revision,first.revision);
  assert.deepEqual(snapshot.buttons,buttons);
  assert.equal(snapshot.avatar.objects[0].animation.iterations,'infinite');
  assert.deepEqual(await stream.next(),['overlay',snapshot]);
  const current=await(await get('/state')).json();
  await post('/overlay',{caption:'Hello'});await stream.next();
  assert.deepEqual((await(await get('/overlay')).json()).avatar,snapshot.avatar);
  await post('/overlay',{avatar:null});
  assert.equal((await stream.next())[1].avatar,null);
  assert.deepEqual(await(await get('/state')).json(),current);
});

test('notice is a short one-shot event independent of screen and overlay',async t=>{
  const {base,post,get}=await setup(t);
  const stream=await sse(base);t.after(stream.close);
  const before=await stream.next(),overlay=await stream.next();
  assert.equal((await get('/notice')).status,404);
  for(const invalid of [null,[],{}, {other:'x'}, {text:'x',other:1}, {text:1},{text:' '},{text:'x'.repeat(121)}]){
    assert.equal((await post('/notice',invalid)).status,400);
  }
  assert.equal((await post('/notice',{text:'test'},{'X-Faceboard':'0'})).status,403);
  for(const text of ['音量 85%','音量 85%']){
    assert.deepEqual(await (await post('/notice',{text})).json(),{ok:true});
    const [event,notice]=await stream.next();
    assert.equal(event,'notice');assert.equal(notice.text,text);
    assert.ok(notice.expiresAt>Date.now()&&notice.expiresAt<=Date.now()+2000);
  }
  assert.deepEqual(await (await get('/state')).json(),before[1]);
  assert.deepEqual(await (await get('/overlay')).json(),overlay[1]);
  const reconnect=await sse(base);t.after(reconnect.close);
  assert.deepEqual(await reconnect.next(),before);assert.deepEqual(await reconnect.next(),overlay);
  await post('/overlay',{caption:'new'});
  assert.equal((await reconnect.next())[0],'overlay');
});

test('return home is opt-in and follows a completed voice call, not ordinary idle status',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-return-home-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const stateFile=join(dir,'screen.json');
  const mic={id:'microphone',label:'マイク',icon:'microphone',enabled:true};
  const cross={id:'microphone',label:'×',enabled:false};
  const other={id:'other',label:'Other',enabled:true};
  const first=await setup(t,stateFile);
  const {post,get}=first;
  assert.equal((await(await post('/settings',{action:'status'})).json()).returnHome,false);
  assert.equal((await(await post('/settings',{action:'status'})).json()).theme,'light');
  assert.match(await(await get('/')).text(),/data-theme="light"/);
  assert.equal((await post('/settings',{action:'theme',theme:'sepia'})).status,400);
  assert.deepEqual(await(await post('/settings',{action:'theme',theme:'dark'})).json(),{ok:true,theme:'dark',osTheme:null});
  assert.match(await(await get('/')).text(),/data-theme="dark"/);
  assert.equal((await post('/settings',{action:'returnHome',enabled:'true'})).status,400);
  assert.equal((await post('/settings',{action:'returnHome',enabled:true},{'X-Faceboard':'0'})).status,403);
  assert.equal((await post('/settings',{action:'returnHome',enabled:true},{Origin:'https://example.com'})).status,403);
  const configure=async (enabled)=>assert.deepEqual(await(await post('/settings',{action:'returnHome',enabled})).json(),{ok:true,returnHome:enabled});
  const display=async()=>await(await get('/state')).json();
  const controls=async buttons=>assert.equal((await post('/overlay',{buttons})).status,200);
  await post('/screen',example);
  await controls([mic]);await controls([cross]);await controls([mic]);
  assert.equal((await display()).screen.id,example.id);
  await configure(true);
  await controls([mic]);assert.equal((await display()).screen.id,example.id,'initial registration does not reset');
  await controls([cross]);await post('/status',{id:example.id,face:{state:'idle'},caption:'おやすみなさい'});
  assert.equal((await display()).screen.id,example.id,'farewell status does not reset early');
  await controls([{...cross,enabled:true}]);assert.equal((await display()).screen.id,example.id);
  await controls([{...mic,enabled:false}]);assert.equal((await display()).screen.id,example.id,'disabled mic is not ready');
  await controls([cross]);await controls([other,mic]);
  const idle=await display();
  assert.equal(idle.screen.layout,'face');assert.equal(idle.screen.board,null);
  assert.deepEqual(idle.screen.buttons,[]);assert.equal(idle.screen.face.state,'idle');
  assert.deepEqual((await(await get('/overlay')).json()).buttons,[other,mic]);
  assert.equal(JSON.parse(await readFile(stateFile,'utf8')).board,null);
  assert.deepEqual(JSON.parse(await readFile(stateFile+'.preferences.json','utf8')),{returnHome:true,theme:'dark',conversationMemory:true,controlSelected:false,controlUrl:'',controlToken:''});
  await first.app.close();
  const second=await setup(t,stateFile);
  assert.equal((await(await second.post('/settings',{action:'status'})).json()).returnHome,true);
  assert.equal((await(await second.post('/settings',{action:'status'})).json()).theme,'dark','theme survives restart');
  assert.match(await(await second.get('/')).text(),/data-theme="dark"/);
  assert.deepEqual(await(await second.post('/settings',{action:'theme',theme:'light'})).json(),{ok:true,theme:'light',osTheme:null});
  assert.equal(JSON.parse(await readFile(stateFile+'.preferences.json','utf8')).returnHome,true,'theme save keeps returnHome');
  assert.equal((await(await second.get('/state')).json()).screen.board,null);
  await second.post('/settings',{action:'returnHome',enabled:false});
  await second.app.close();
  const third=await setup(t,stateFile);
  assert.equal((await(await third.post('/settings',{action:'status'})).json()).returnHome,false);
  await third.app.close();
  for(const value of ['null','{}','invalid']){
    await writeFile(stateFile+'.preferences.json',value);
    const next=await setup(t,stateFile);
    assert.equal((await(await next.post('/settings',{action:'status'})).json()).returnHome,false);
    assert.equal((await(await next.post('/settings',{action:'status'})).json()).theme,'light');
    await next.app.close();
  }
});

test('OS theme from the device adapter is the source of truth for the display theme',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-os-theme-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const command=join(dir,'device');
  await writeFile(command,`#!/usr/bin/env node
let s='';for await(const c of process.stdin)s+=c;const data=JSON.parse(s);
if(data.action==='osTheme'&&process.env.FAKE_OS_FAIL)console.log('{"ok":false}');
else if(data.action==='osTheme'&&process.env.FAKE_OS_NONE)console.log('{"ok":true}');
else if(data.action==='osTheme')console.log(JSON.stringify({ok:true,osTheme:data.theme}));
else console.log(JSON.stringify({ok:true,capabilities:{osTheme:true},osTheme:process.env.FAKE_OS_THEME||'light'}));
`,{mode:0o700});
  const stateFile=join(dir,'screen.json');
  process.env.FAKE_OS_THEME='dark';t.after(()=>{delete process.env.FAKE_OS_THEME;delete process.env.FAKE_OS_FAIL;delete process.env.FAKE_OS_NONE;});
  const app=createFaceboard({stateFile,settingsCommand:command});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const get=route=>fetch(base+route);
  const post=data=>fetch(base+'/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify(data)});
  // Startup sync: the OS is dark even though no display preference was saved.
  for(let i=0;i<50&&!/data-theme="dark"/.test(await (await get('/')).text());i++)await new Promise(r=>setTimeout(r,20));
  assert.match(await (await get('/')).text(),/data-theme="dark"/,'display follows the OS theme at startup');
  assert.deepEqual(JSON.parse(await readFile(stateFile+'.preferences.json','utf8')),{returnHome:false,theme:'dark',conversationMemory:true,controlSelected:false,controlUrl:'',controlToken:''});
  // Status sync: an OS change made elsewhere is adopted on the next status read.
  process.env.FAKE_OS_THEME='light';
  const status=await (await post({action:'status'})).json();
  assert.equal(status.osTheme,'light');assert.equal(status.theme,'light');
  assert.match(await (await get('/')).text(),/data-theme="light"/);
  // Same OS theme again: no change, still reported.
  assert.equal((await (await post({action:'status'})).json()).theme,'light');
  // Changing the setting changes the OS theme and the display follows.
  assert.deepEqual(await (await post({action:'theme',theme:'dark'})).json(),{ok:true,theme:'dark',osTheme:'dark'});
  assert.match(await (await get('/')).text(),/data-theme="dark"/);
  // An adapter that cannot change the OS theme falls back to the display theme only.
  process.env.FAKE_OS_FAIL='1';
  assert.deepEqual(await (await post({action:'theme',theme:'light'})).json(),{ok:true,theme:'light',osTheme:null});
  delete process.env.FAKE_OS_FAIL;process.env.FAKE_OS_NONE='1';
  assert.deepEqual(await (await post({action:'theme',theme:'dark'})).json(),{ok:true,theme:'dark',osTheme:null});
  delete process.env.FAKE_OS_NONE;
  await app.close();
  // A missing adapter at startup keeps the saved display theme.
  const broken=createFaceboard({stateFile,settingsCommand:join(dir,'missing')});
  broken.server.listen(0,'127.0.0.1');await once(broken.server,'listening');t.after(()=>broken.close());
  const brokenBase='http://127.0.0.1:'+broken.server.address().port;
  assert.match(await (await fetch(brokenBase+'/')).text(),/data-theme="dark"/);
  await new Promise(r=>setTimeout(r,50));
  await broken.close();
});


test('conversation carryover preference defaults on, validates origin and persists independently of other preferences',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'faceboard-conversation-memory-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const stateFile=join(dir,'state.json'),first=await setup(t,stateFile);
 assert.equal((await(await first.post('/settings',{action:'status'})).json()).conversationMemory,true);
 assert.equal((await first.post('/settings',{action:'conversationMemory',enabled:'false'})).status,400);
 assert.equal((await first.post('/settings',{action:'conversationMemory',enabled:false},{Origin:'https://example.com'})).status,403);
 assert.deepEqual(await(await first.post('/settings',{action:'conversationMemory',enabled:false})).json(),{ok:true,conversationMemory:false});
 await first.post('/settings',{action:'theme',theme:'dark'});await first.app.close();
 const second=await setup(t,stateFile);
 assert.equal((await(await second.post('/settings',{action:'status'})).json()).conversationMemory,false);
 assert.equal((await(await second.get('/conversation-memory',{'X-Faceboard':'1'})).json()).enabled,false);
 assert.equal((await second.get('/conversation-memory')).status,403);
 assert.equal((await(await second.post('/settings',{action:'status'})).json()).theme,'dark');
 await second.post('/settings',{action:'conversationMemory',enabled:true});
 assert.equal((await(await second.post('/settings',{action:'status'})).json()).conversationMemory,true);
});
