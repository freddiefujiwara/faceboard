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
  assert.equal((await post('/press',{screenId:example.id,revision:first.revision,buttonId:'no'})).status,200);
  assert.equal((await (await get('/wait?timeout=0',{'X-Faceboard':'1'})).json()).buttonId,'no');
  const second=await(await post('/screen',example)).json();
  assert.notEqual(first.revision,second.revision);
  assert.equal((await post('/press',{screenId:example.id,revision:first.revision,buttonId:'yes'})).status,409);
  assert.equal((await post('/press',{screenId:example.id,revision:second.revision,buttonId:'invalid'})).status,409);
  assert.deepEqual(await(await get('/wait?timeout=0.01',{'X-Faceboard':'1'})).json(),{reason:'timeout'});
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
  assert.match(await page.text(),/id="face"/);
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
});
