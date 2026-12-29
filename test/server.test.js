import test from 'node:test';
import assert from 'node:assert/strict';
import {createFaceboard} from '../src/server.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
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
