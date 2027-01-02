import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createSettings,settingsInput} from '../src/settings.js';
import {createFaceboard} from '../src/server.js';

const valid={action:'connect',ssid:'phone',bssid:'01:23:45:67:89:ab',password:'example-pass'};
test('settings input validates and allowlists every field',()=>{
  for(const value of [null,[],1,{}, {action:'shell'},{...valid,ssid:1},{...valid,ssid:''},{...valid,ssid:'a'.repeat(33)},{...valid,ssid:'a\n'},{...valid,bssid:1},{...valid,bssid:'fake'},{...valid,password:1},{...valid,password:'x'.repeat(129)},{...valid,password:'\n'},{action:'kiosk',enabled:'true'}])assert.throws(()=>settingsInput(value),/Invalid/);
  assert.deepEqual(settingsInput({...valid,extra:'ignored'}),valid);
  assert.deepEqual(settingsInput({action:'kiosk',enabled:false,extra:'ignored'}),{action:'kiosk',enabled:false});
  assert.deepEqual(settingsInput({action:'status',password:'ignored'}),{action:'status'});
  for(const layout of ['code','simple','none'])assert.deepEqual(settingsInput({action:'keyboard',layout,ignored:true}),{action:'keyboard',layout});
  assert.throws(()=>settingsInput({action:'keyboard',layout:'shell'}),/Invalid/);
  for(const [provider,apiKey] of [['muse',''],['gemini',''],['gemini','test-key_123']])assert.deepEqual(settingsInput({action:'voice',provider,apiKey,ignored:true}),{action:'voice',provider,apiKey});
  for(const [provider,apiKey] of [['bad',''],['gemini',null],['gemini','x'.repeat(257)],['gemini','x y'],['muse','x']])assert.throws(()=>settingsInput({action:'voice',provider,apiKey}),/Invalid voice setting/);
  for(const theme of ['light','dark'])assert.deepEqual(settingsInput({action:'osTheme',theme,ignored:true}),{action:'osTheme',theme});
  assert.throws(()=>settingsInput({action:'osTheme',theme:'sepia'}),/Invalid OS theme/);
  for(const [action,min,max] of [['volume',0,200],['brightness',5,100]]){
    for(const percent of [min,max,50])assert.deepEqual(settingsInput({action,percent,command:'ignored'}),{action,percent});
    for(const percent of [null,true,'42',42.5,min-1,max+1,undefined])assert.throws(()=>settingsInput({action,percent}),/Invalid level/);
  }
  assert.deepEqual(settingsInput({action:'updates',command:'sudo apt'}),{action:'updates'});
  assert.deepEqual(settingsInput({action:'updateStatus'}),{action:'updateStatus'});
  assert.deepEqual(settingsInput({action:'applyUpdates',versions:{faceboard:'1.0.11'},command:'sudo apt'}),{action:'applyUpdates',versions:{faceboard:'1.0.11'}});
  assert.deepEqual(settingsInput({action:'applyUpdates',versions:{'faceboard-gemini':'0.1.4'}}),{action:'applyUpdates',versions:{'faceboard-gemini':'0.1.4'}});
  for(const versions of [null, [], {}, {foo:'1.2.3'}, {faceboard:1}, {faceboard:'x'}, {faceboard:'1'.repeat(31)+'.0.0'}])assert.throws(()=>settingsInput({action:'applyUpdates',versions}),/Invalid update plan/);
});
async function fixture(t,source){
  const dir=await mkdtemp(join(tmpdir(),'settings-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'device');
  await writeFile(file,'#!/usr/bin/env node\n'+source,{mode:0o700});
  return file;
}
test('optional command, subprocess stdin, invalid responses and concurrency',async t=>{
  assert.throws(()=>createSettings('relative'),/absolute path/);
  const absent=createSettings(null);
  assert.deepEqual((await absent({action:'status'})).capabilities,{wifi:false,kiosk:false,restart:false});
  await assert.rejects(absent({action:'scan'}),/not available/);
  const file=await fixture(t,`
  let s=''; for await(const c of process.stdin)s+=c;
  const data=JSON.parse(s);
  if(data.action==='scan')console.log('bad json');
  else if(data.action==='restart')console.log('{"ok":false,"detail":"hidden"}');
  else if(data.action==='kiosk')console.log('null');
  else if(data.action==='updates')console.log(JSON.stringify({ok:true,appRoot:process.env.FACEBOARD_APP_ROOT}));
  else {await new Promise(r=>setTimeout(r,30));console.log(JSON.stringify({ok:true,action:data.action,valid:data.password==='example-pass',args:process.argv.length}));}
  `);
  const settings=createSettings(file);
  const pending=settings(valid);
  await assert.rejects(settings({action:'status'}),/busy/);
  assert.deepEqual(await pending,{ok:true,action:'connect',valid:true,args:2});
  await assert.rejects(settings({action:'scan'}),/Invalid device settings response/);
  await assert.rejects(settings({action:'restart'}),/Device action failed/);
  await assert.rejects(settings({action:'kiosk',enabled:true}),/Invalid device settings response/);
  assert.equal((await settings({action:'status'})).action,'status');
  assert.equal((await settings({action:'updates'})).appRoot,new URL('../',import.meta.url).pathname);
  await assert.rejects(createSettings(file+'-missing')({action:'status'}),/not available/);
  const empty=await fixture(t,'console.log("{}");');
  await assert.rejects(createSettings(empty)({action:'status'}),/Invalid device settings response/);
});
test('settings HTTP route and assets are local, bounded, opt-in',async t=>{
  const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const post=(data,headers={})=>fetch(base+'/settings',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  assert.equal((await post({action:'status'},{'X-Faceboard':'0'})).status,403);
  assert.equal((await post({action:'status'},{Origin:'https://example.com'})).status,403);
  assert.equal((await post({action:'status',extra:'x'.repeat(5000)})).status,413);
  assert.equal((await post({action:'shell'})).status,400);
  assert.equal((await post({action:'connect',...valid})).status,503);
  assert.equal((await post({action:'status'})).status,200);
  const chunked=await fetch(base+'/settings',{method:'POST',headers:{'X-Faceboard':'1','Content-Type':'application/json'},duplex:'half',body:new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('x'.repeat(5000)));controller.close();}})});
  assert.equal(chunked.status,413);
  for(const asset of ['/settings.css','/settings.js'])assert.equal((await fetch(base+asset)).status,200);
});

test('display mode is opt-in, safe on invalid files and reflected in actual HTML',async t=>{
  const {readKioskMode}=await import('../src/settings.js');
  const dir=await mkdtemp(join(tmpdir(),'faceboard-display-mode-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'mode.json');
  assert.equal(readKioskMode(null),false);
  assert.equal(readKioskMode(null,true),true);
  assert.throws(()=>readKioskMode('relative'),/absolute path/);
  assert.equal(readKioskMode(file),true);
  const app=createFaceboard({displayModeFile:file});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const page=async()=>await (await fetch(base)).text();
  assert.match(await page(),/data-kiosk="true"/);
  await writeFile(file,'{"kiosk":false}');
  assert.doesNotMatch(await page(),/data-kiosk="true"/);
  await writeFile(file,'{"kiosk":true}');
  assert.match(await page(),/data-kiosk="true"/);
  for(const malformed of ['oops','{}','null','{"kiosk":"false"}']){
    await writeFile(file,malformed);
    assert.equal(readKioskMode(file),true);
  }
});
