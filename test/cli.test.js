import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import net from 'node:net';
import http from 'node:http';
const env={...process.env,DISPLAY:'',WAYLAND_DISPLAY:'',FACEBOARD_BROWSER:'',XDG_STATE_HOME:''};
function launch(args,{input='',overrides={}}={}){
  const p=spawn(process.execPath,['bin/faceboard.js',...args],{env:{...env,...overrides},stdio:['pipe','pipe','pipe']});
  let out='',err='';p.stdout.on('data',c=>out+=c);p.stderr.on('data',c=>err+=c);
  p.stdin.on('error',()=>{});p.stdin.end(input);
  const result=new Promise((resolve,reject)=>{p.on('error',reject);p.on('close',code=>resolve({code,out,err}));});
  return {p,result};
}
async function freePort(){
  const s=net.createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
async function invoke(args,opts){return launch(args,opts).result;}
test('help, unexpected arguments, invalid port, host and timeout',async()=>{
  for(const args of [[],['--help'],['status','--help']]){const r=await invoke(args);assert.equal(r.code,0);assert.match(r.out,/faceboard serve/);}
  const cases=[
    [['status','--host','0.0.0.0'],/Only 127/],
    [['status','--port','xyz'],/Invalid port/],
    [['status','--port','0'],/Invalid port/],
    [['status','--port','65536'],/Invalid port/],
    [['serve','extra'],/Unexpected arguments/],
    [['serve','--open'],/graphical session/],
    [['show','a','b'],/Expected one/],
    [['status','extra'],/Unexpected arguments/],
    [['wait','--timeout','nan'],/Timeout/],
    [['wait','--timeout=-1'],/Timeout/],
    [['wait','--timeout','301'],/Timeout/],
    [['unknown'],/Unknown command/],
    [['show'],/JSON/],
  ];
  for(const [args,pattern] of cases){const r=await invoke(args);assert.equal(r.code,1,args.join(' '));assert.match(r.err,pattern);}
});
test('actual serve CLI supports persistence and file/implicit stdin input',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const port=await freePort(), state=join(dir,'state.json'), example=join(dir,'example.json');
  await writeFile(example,JSON.stringify({faceboard:1,id:'test-screen'}));
  const {p,result}=launch(['serve','--port',String(port),'--state-file',state]);
  t.after(()=>p.kill());
  await once(p.stdout,'data');
  const r=await invoke(['show',example,'--port',String(port)]);
  assert.equal(r.code,0);assert.equal(JSON.parse(r.out).screen.id,'test-screen');
  const stdin=await invoke(['show','--port',String(port)],{input:'{"faceboard":1,"id":"stdin"}',overrides:{XDG_STATE_HOME:dir}});
  assert.equal(JSON.parse(stdin.out).screen.id,'stdin');
  const huge=join(dir,'huge.json');await writeFile(huge,' '.repeat(6200001));
  assert.match((await invoke(['show',huge,'--port',String(port)])).err,/Input too large/);
  assert.match((await invoke(['show','--port',String(port)],{input:'{"faceboard":2}'})).err,/requires faceboard/);
  p.kill('SIGTERM');assert.equal((await result).code,0);
});
test('browser startup command, unavailable launch and both graphical session paths',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-launch-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [flags,overrides] of [
    [['--kiosk','--browser','/bin/true'],{DISPLAY:':123'}],
    [['--open'],{WAYLAND_DISPLAY:'wayland-test',FACEBOARD_BROWSER:'/bin/true'}],
  ]){
    const port=await freePort(), {p,result}=launch(['serve','--port',String(port),'--state-file',join(dir,'state'),...flags],{overrides});
    t.after(()=>p.kill());await once(p.stdout,'data');p.kill('SIGINT');assert.equal((await result).code,0);
  }
  const port=await freePort();const r=await invoke(['serve','--port',String(port),'--open','--browser',join(dir,'missing')],{overrides:{DISPLAY:':123',XDG_STATE_HOME:dir}});
  assert.equal(r.code,1);assert.match(r.err,/Browser launch failed/);
  const missingDefault=await invoke(['serve','--port',String(port),'--open'],{overrides:{DISPLAY:':123',PATH:dir}});
  assert.equal(missingDefault.code,1);assert.match(missingDefault.err,/Browser launch failed/);
});
test('HTTP error without error property is handled',async t=>{
  const server=http.createServer((req,res)=>{res.writeHead(500,{'Content-Type':'application/json'});res.end('{}');});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const r=await invoke(['status','--port',String(server.address().port)]);
  assert.equal(r.code,1);assert.match(r.err,/HTTP 500/);
});
test('default port 2525 serves and receives CLI commands without port flags', {timeout:5000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-default-port-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {p,result}=launch(['serve','--state-file',join(dir,'state.json')]);
  t.after(()=>p.kill());
  const ready=await Promise.race([
    once(p.stdout,'data').then(([data])=>String(data)),
    result.then(r=>{throw Error('Default port server exited: '+r.err);})
  ]);
  assert.match(ready,/http:\/\/127\.0\.0\.1:2525/);
  assert.equal((await(await fetch('http://127.0.0.1:2525/health')).json()).ok,true);
  const shown=await invoke(['show'],{input:'{"faceboard":1,"id":"nico"}'});
  assert.equal(shown.code,0);assert.equal(JSON.parse(shown.out).screen.id,'nico');
  assert.equal(JSON.parse((await invoke(['status'])).out).screen.id,'nico');
  p.kill('SIGTERM');assert.equal((await result).code,0);
});

test('actual serve CLI enables an explicit settings adapter',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-settings-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const command=join(dir,'settings'),mode=join(dir,'mode.json');
  await writeFile(command,'#!/usr/bin/env node\nlet request="";for await(const c of process.stdin)request+=c;console.log(JSON.stringify({ok:true,action:JSON.parse(request).action}));',{mode:0o700});
  const port=await freePort();
  const {p,result}=launch(['serve','--port',String(port),'--state-file',join(dir,'state'),'--settings-command',command,'--display-mode-file',mode]);
  t.after(()=>p.kill());await once(p.stdout,'data');
  const response=await fetch('http://127.0.0.1:'+port+'/settings',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},body:'{"action":"status"}'});
  assert.deepEqual(await response.json(),{ok:true,action:'status',capabilities:{voice:true},control:{selected:false,configured:false,connected:false,url:null,tokenConfigured:false},returnHome:false,theme:'light',conversationMemory:true});
  assert.match(await (await fetch('http://127.0.0.1:'+port)).text(),/data-kiosk="true"/);
  await writeFile(mode,'{"kiosk":false}');
  assert.doesNotMatch(await (await fetch('http://127.0.0.1:'+port)).text(),/data-kiosk="true"/);
  p.kill('SIGTERM');assert.equal((await result).code,0);
});
