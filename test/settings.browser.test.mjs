import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {createFaceboard} from '../src/server.js';

test('real browser: gear, Wi-Fi list, password, display mode and confirmation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-settings-browser-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const helper=join(dir,'settings');
  const log=join(dir,'actions');
  await writeFile(helper,`#!/usr/bin/env node
  import fs from 'node:fs';
  let s='';for await(const c of process.stdin)s+=c;
  const x=JSON.parse(s);
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({...x,password:x.password===undefined?undefined:x.password==='test-password'})+'\\n');
  if(x.action==='connect'&&x.password==='bad-password'){console.log('{"ok":false}');process.exit(0);}
  const capabilities={wifi:true,kiosk:true,restart:true,keyboard:true};
  const networks=[{ssid:'Shop Wi-Fi',bssid:'12:34:56:78:9a:bc',security:'psk',signal:90},{ssid:'Guest',bssid:'12:34:56:78:9a:bd',security:'open',signal:45},{ssid:'Enterprise',bssid:'12:34:56:78:9a:be',security:'unsupported',signal:50}];
  console.log(JSON.stringify({ok:true,capabilities,network:x.action==='connect'?x.ssid:null,kiosk:x.action==='kiosk'?x.enabled:true,keyboard:x.action==='keyboard'?x.layout:'code',networks}));
  `,{mode:0o700});
  const app=createFaceboard({settingsCommand:helper});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const external=[];await page.route('**/*',route=>{if(route.request().url().startsWith(base))return route.continue();external.push(route.request().url());return route.abort();});
  await page.goto(base);
  const gear=page.getByRole('button',{name:'設定',exact:true});
  const box=await gear.boundingBox();
  assert.ok(box.x<25&&box.y>700,'gear is at bottom left');
  await gear.click();
  await page.getByRole('heading',{name:'設定',exact:true}).waitFor();
  const brand=page.getByRole('img',{name:'faceboard',exact:true});
  await brand.waitFor();
  await brand.evaluate(img=>img.decode());
  assert.deepEqual(await brand.evaluate(img=>[img.naturalWidth,img.naturalHeight]),[300,49]);
  const logo=await brand.getAttribute('src');
  assert.match(logo,/^data:image\/png;base64,/);
  assert.equal(createHash('sha256').update(Buffer.from(logo.split(',')[1],'base64')).digest('hex'),'2c3bf8b6eb2af7f8a3564a3ef8ac624be41286f7c376a5bcd9273636902d0066','same PNG as Faceboard UI 1.0.4 wordmark');
  assert.equal(await page.locator('.settings-kicker').count(),0);

  await page.waitForFunction(()=>!document.querySelector('#wifi-change').disabled);
  assert.equal(await page.locator('#wifi-list button').count(),0);
  assert.equal(await page.locator('#wifi-options').isVisible(),false);
  await page.getByRole('button',{name:'変更',exact:true}).click();
  await page.getByRole('button',{name:/Shop Wi-Fi/}).waitFor();
  assert.equal(await page.locator('#wifi-status').textContent(),'接続先を選択してください。');
  assert.equal(await page.locator('#settings-status').textContent(),'');
  assert.ok((await page.locator('#wifi-status').boundingBox()).y<(await page.locator('#wifi-list').boundingBox()).y);
  assert.ok(await page.getByRole('button',{name:/Enterprise/}).isDisabled());
  // Screenshots are optional QA evidence, generated only with an explicit path.
  if(process.env.SETTINGS_SCREENSHOT)await page.screenshot({path:process.env.SETTINGS_SCREENSHOT});
  await page.getByRole('button',{name:/Shop Wi-Fi/}).click();
  await page.getByLabel('Shop Wi-Fi').fill('bad-password');
  await page.getByRole('button',{name:'接続',exact:true}).click();
  await page.getByText(/接続できませんでした/).waitFor();
  assert.match(await page.locator('#wifi-status').textContent(),/接続できませんでした/);
  assert.equal(await page.locator('#settings-status').textContent(),'');
  assert.equal(await page.locator('#wifi-password').inputValue(),'');
  await page.getByLabel('Shop Wi-Fi').fill('test-password');
  await page.getByRole('button',{name:'接続',exact:true}).click();
  const wifiStatus=page.locator('#wifi-status');
  await page.waitForFunction(()=>document.querySelector('#wifi-status').textContent==='Wi-Fiに接続しました。');
  assert.equal(await wifiStatus.evaluate(el=>el.closest('section')?.contains(document.querySelector('#wifi-list'))),true);
  assert.equal(await page.locator('#settings-status').textContent(),'');
  assert.equal(await page.locator('#wifi-current').textContent(),'Shop Wi-Fi');
  assert.equal(await page.locator('#wifi-password').inputValue(),'');
  await page.getByRole('switch',{name:/キオスクモード/}).uncheck();
  await page.getByText('表示モードの切替を受け付けました。').waitFor();
  await page.getByLabel(/画面キーボード/).selectOption('simple');
  await page.getByText('キーボードを変更しました。').waitFor();
  assert.equal(await page.locator('#keyboard-layout').inputValue(),'simple');
  await page.locator('#restart-app').click();
  await page.getByRole('button',{name:'キャンセル'}).click();
  assert.equal(await page.locator('#restart-confirm').isVisible(),false);
  await page.locator('#restart-app').click();
  await page.locator('#restart-confirm-button').click();
  await page.locator('#settings-panel').waitFor({state:'hidden'});
  const requests=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(requests.map(x=>x.action),['status','status','scan','connect','connect','kiosk','keyboard','restart']);
  assert.deepEqual(requests[4],{action:'connect',ssid:'Shop Wi-Fi',bssid:'12:34:56:78:9a:bc',password:true});
  assert.deepEqual(requests[5],{action:'kiosk',enabled:false});
  assert.deepEqual(requests[6],{action:'keyboard',layout:'simple'});
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[],'all requests remain local');
});
test('real browser: missing device adapter is safe, narrow touch layout and back',async t=>{
  const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await page.goto('http://127.0.0.1:'+app.server.address().port);
  await page.getByRole('button',{name:'設定',exact:true}).click();
  await page.getByText('この端末では利用できません').waitFor();
  assert.ok(await page.locator('#wifi-change').isDisabled());
  assert.ok(await page.getByRole('switch',{name:/キオスクモード/}).isDisabled());
  assert.equal(await page.locator('#keyboard-card').isVisible(),false);
  assert.ok(await page.locator('#restart-app').isDisabled());
  assert.equal(await page.locator('#settings-panel').evaluate(e=>e.scrollWidth<=e.clientWidth),true);
  const brand=page.getByRole('img',{name:'faceboard',exact:true});
  await brand.evaluate(img=>img.decode());
  const brandBox=await brand.boundingBox();
  const backBox=await page.getByRole('button',{name:'戻る'}).boundingBox();
  assert.ok(brandBox.width>0&&brandBox.x+brandBox.width<=backBox.x,'logo and back button do not overlap');

  await page.getByRole('button',{name:'戻る'}).click();
  assert.equal(await page.locator('#settings-panel').isVisible(),false);
});

test('real browser: cursor hidden across kiosk screen and dialog, visible in normal mode',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'settings-mode-browser-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const mode=join(dir,'mode.json');
  const app=createFaceboard({displayModeFile:mode});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const cursor=selector=>page.locator(selector).evaluate(el=>getComputedStyle(el).cursor);
  const base='http://127.0.0.1:'+app.server.address().port;
  await page.goto(base);
  assert.equal(await cursor('#board'),'none');
  assert.equal(await cursor('#settings-open'),'none');
  await page.getByRole('button',{name:'設定',exact:true}).click();
  assert.equal(await cursor('#settings-close'),'none');
  await page.getByRole('button',{name:'戻る'}).click();
  await writeFile(mode,'{"kiosk":false}');
  await page.reload();
  assert.notEqual(await cursor('#board'),'none');
  assert.equal(await cursor('#settings-open'),'pointer');
  await page.getByRole('button',{name:'設定',exact:true}).click();
  assert.equal(await cursor('#settings-close'),'pointer');
  await writeFile(mode,'{"kiosk":true}');
  await page.reload();
  assert.equal(await cursor('#board'),'none');
});

test('real browser: return home toggle resets the board only after voice controls return to idle',async t=>{
  const app=createFaceboard();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
  await page.goto(base);
  const post=async(route,data)=>assert.equal((await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify(data)})).status,200);
  const mic={id:'microphone',label:'マイク',icon:'microphone',enabled:true},cross={id:'microphone',label:'×',enabled:true};
  const board={faceboard:1,layout:'content',id:'demo-return',board:{schema:1,demo:true,objects:[{id:'card',type:'rect',x:0,y:0,w:1200,h:675,color:'#123456'}]}};
  const toggle=page.getByRole('switch',{name:/通話終了時にホームへ戻る/});
  const settings=async()=>{await page.getByRole('button',{name:'設定',exact:true}).click();await toggle.waitFor();await page.waitForFunction(()=>!document.querySelector('#return-home-toggle').disabled);};
  await settings();assert.equal(await toggle.isChecked(),false);
  const carry=page.getByRole('switch',{name:/会話を引き継ぐ/});
  assert.equal(await carry.isChecked(),true);
  await carry.uncheck();await page.getByText('次の通話からの引き継ぎ設定を保存しました。').waitFor();
  assert.equal((await(await fetch(base+'/conversation-memory',{headers:{'X-Faceboard':'1'}})).json()).enabled,false);
  await carry.check();await page.getByText('次の通話からの引き継ぎ設定を保存しました。').waitFor();
  assert.equal((await(await fetch(base+'/conversation-memory',{headers:{'X-Faceboard':'1'}})).json()).enabled,true);
  const style=locator=>locator.evaluate(el=>{const s=getComputedStyle(el),knob=getComputedStyle(el,'::after');return [s.appearance,s.width,s.height,s.borderRadius,knob.width,knob.height,s.backgroundColor,knob.left];});
  const kiosk=page.getByRole('switch',{name:/キオスクモード/});
  assert.deepEqual(await style(toggle),await style(kiosk));
  assert.deepEqual(await style(toggle),['none','50px','29px','22px','21px','21px','rgb(197, 210, 217)','4px']);
  await toggle.check();await page.getByText('ホームの表示設定を保存しました。').waitFor();
  assert.deepEqual((await style(toggle)).slice(-2),['rgb(82, 109, 125)','25px']);
  await page.getByRole('button',{name:'戻る'}).click();
  await post('/overlay',{buttons:[cross]});await post('/screen',board);
  await page.waitForFunction(()=>document.querySelector('#screen').dataset.layout==='content');
  await post('/status',{id:board.id,face:{state:'idle'},caption:'おやすみなさい'});
  await page.getByText('おやすみなさい',{exact:true}).waitFor();
  assert.equal(await page.locator('#screen').getAttribute('data-layout'),'content');
  await post('/overlay',{buttons:[mic]});
  await page.waitForFunction(()=>document.querySelector('#screen').dataset.layout==='face');
  await page.reload();await settings();assert.equal(await toggle.isChecked(),true);
  await toggle.uncheck();await page.getByText('ホームの表示設定を保存しました。').waitFor();
  await page.getByRole('button',{name:'戻る'}).click();
  await post('/overlay',{buttons:[cross]});await post('/screen',board);
  await page.waitForFunction(()=>document.querySelector('#screen').dataset.layout==='content');
  await post('/overlay',{buttons:[mic]});
  await page.getByRole('button',{name:'マイク',exact:true}).waitFor();
  assert.equal(await page.locator('#screen').getAttribute('data-layout'),'content');
});

test('real browser: update inventory is on demand and separates permissions',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-update-browser-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const helper=join(dir,'settings'),log=join(dir,'actions');
  await writeFile(helper,`#!/usr/bin/env node
  import fs from 'node:fs';
  let s='';for await(const c of process.stdin)s+=c;
  const x=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},x.action+'\\n');
  if(x.action==='applyUpdates'){if(JSON.stringify(x.versions)!==JSON.stringify({faceboard:'1.0.11'}))process.exit(1);console.log(JSON.stringify({ok:true,updateStatus:'running'}));}
  else if(x.action==='updateStatus')console.log(JSON.stringify({ok:true,updateStatus:'complete'}));
  else if(x.action==='updates')console.log(JSON.stringify({ok:true,updates:{checkedAt:'2026-12-30T06:00:00Z',user:[{name:'faceboard',source:'npm',current:'1.0.10',candidate:'1.0.11'},{name:'Node.js',source:'mise',current:'24.24.0',candidate:'24.25.0'},{name:'Python',source:'mise',current:'3.14.11',candidate:'3.14.11'},{name:'faceboard-gemini',current:'0.1.3',candidate:'0.1.4',blockedReason:'Museに切り替えてから更新'}],admin:[{name:'Labwc',source:'APT cache',current:'0.9.3',candidate:null}],aptCount:2,updateable:['faceboard']}}));
  else console.log(JSON.stringify({ok:true,capabilities:{wifi:false,kiosk:false,restart:false,updates:true}}));
  `,{mode:0o700});
  const app=createFaceboard({settingsCommand:helper});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  for(const viewport of [{width:1280,height:800},{width:390,height:844}]){
    const page=await browser.newPage({viewport,hasTouch:true});
    await page.goto('http://127.0.0.1:'+app.server.address().port);
    await page.getByRole('button',{name:'設定',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('#updates-check').disabled);
    assert.equal(await page.locator('#updates-user .version-row').count(),0);
    await page.getByRole('button',{name:'確認',exact:true}).click();
    await page.locator('#updates-details').waitFor();
    assert.equal(await page.locator('#updates-details').evaluate(e=>e.open),false);
    await page.getByText('バージョンの詳細',{exact:true}).click();
    const user=page.getByRole('region',{name:/ユーザー権限/});
    const admin=page.getByRole('region',{name:/管理者権限/});
    await user.getByText('Node.js').waitFor();
    assert.match(await user.innerText(),/24.24.0[\s\S]*24.25.0/);
    assert.match(await user.innerText(),/Python[\s\S]*3.14.11 · 更新なし/);
    assert.equal(await user.getByText('Museに切り替えてから更新',{exact:true}).isVisible(),true);
    assert.match(await admin.innerText(),/Labwc[\s\S]*0.9.3 → 未確認/);
    assert.match(await page.locator('#updates-summary').innerText(),/2件/);
    assert.equal(await page.locator('#settings-panel').evaluate(e=>e.scrollWidth<=e.clientWidth),true);
    const update=page.getByRole('button',{name:'更新',exact:true});
    const check=page.getByRole('button',{name:'確認',exact:true});
    assert.equal(await update.evaluate(el=>el.parentElement===document.querySelector('#updates-check').parentElement),true);
    const ub=await update.boundingBox(),cb=await check.boundingBox();
    assert.equal(ub.y,cb.y);assert.ok(ub.x>cb.x);
    assert.equal(await page.locator('#settings-status').textContent(),'');
    await page.getByRole('button',{name:'更新',exact:true}).click();
    await page.getByText('更新完了',{exact:true}).first().waitFor();
    assert.equal(await page.locator('#updates-apply').isVisible(),false);
    await page.close();
  }
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['status','status','updates','applyUpdates','updateStatus','status','updates','applyUpdates','updateStatus']);
});

test('real browser: touch-sized volume and brightness sliders use the local settings route and readback',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-levels-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const helper=join(dir,'helper'),log=join(dir,'log');
  await writeFile(helper,`#!/usr/bin/env node
  import fs from 'node:fs';
  let s='';for await(const c of process.stdin)s+=c;
  const x=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(x)+'\\n');
  if(x.action==='volume'||x.action==='brightness'){
    if(x.percent===44) console.log(JSON.stringify({ok:false}));
    else console.log(JSON.stringify({ok:true,[x.action]:x.percent}));
  }else console.log(JSON.stringify({ok:true,capabilities:{wifi:false,volume:true,brightness:true},volume:70,brightness:45}));
  `,{mode:0o700});
  const app=createFaceboard({settingsCommand:helper});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  await page.goto('http://127.0.0.1:'+app.server.address().port);
  await page.getByRole('button',{name:'設定',exact:true}).click();
  const volume=page.getByRole('slider',{name:'音量',exact:true}),brightness=page.getByRole('slider',{name:'明るさ',exact:true});
  await volume.waitFor();await brightness.waitFor();
  assert.equal(await volume.inputValue(),'70');
  assert.equal(await brightness.inputValue(),'45');
  assert.ok((await volume.boundingBox()).height>=44);
  await volume.fill('85');await page.waitForFunction(()=>document.querySelector('#volume-value').textContent==='85%'&&!document.querySelector('#volume-level').disabled);
  await brightness.fill('44');await page.getByText(/操作できませんでした/).waitFor();
  assert.equal(await brightness.inputValue(),'45');
  await brightness.fill('65');await page.waitForFunction(()=>document.querySelector('#brightness-value').textContent==='65%'&&!document.querySelector('#brightness-level').disabled);
  assert.equal(await page.locator('#settings-panel').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n').map(JSON.parse),[{action:'status'},{action:'status'},{action:'volume',percent:85},{action:'brightness',percent:44},{action:'brightness',percent:65}]);
});

test('real browser: minimal layout keeps daily controls visible, hides optional details until requested',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-minimal-layout-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const helper=join(dir,'helper'),log=join(dir,'actions');
  await writeFile(helper,`#!/usr/bin/env node
  import fs from 'node:fs';
  let s='';for await(const c of process.stdin)s+=c;
  const x=JSON.parse(s);fs.appendFileSync(${JSON.stringify(log)},x.action+'\\n');
  if(x.action==='updates')console.log(JSON.stringify({ok:true,updates:{checkedAt:'2026-12-30T06:00:00Z',user:[{name:'faceboard',current:'1.0.12',candidate:'1.0.12'},{name:'Node.js',current:'24.24.0',candidate:'24.24.0'}],admin:[{name:'Labwc',current:'0.9.3',candidate:'0.9.3'}],aptCount:0,updateable:[]}}));
  else console.log(JSON.stringify({ok:true,capabilities:{wifi:true,kiosk:true,restart:true,keyboard:true,updates:true,volume:true,brightness:true},network:'Home Wi-Fi',kiosk:true,returnHome:true,keyboard:'simple',volume:65,brightness:40,networks:[]}));
  `,{mode:0o700});
  const app=createFaceboard({settingsCommand:helper});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  for(const viewport of [{width:1280,height:800},{width:390,height:844}]){
    const page=await browser.newPage({viewport,hasTouch:true});
    await page.goto('http://127.0.0.1:'+app.server.address().port);
    await page.getByRole('button',{name:'設定',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('#updates-check').disabled);
    assert.equal(await page.locator('#wifi-options').isVisible(),false);
    assert.equal(await page.locator('#updates-details').isVisible(),false);
    assert.equal(await page.locator('#wifi-current').textContent(),'Home Wi-Fi');
    await page.getByRole('button',{name:'確認',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#updates-summary').textContent==='更新なし');
    assert.equal(await page.locator('#updates-apply').isVisible(),false);
    assert.equal(await page.locator('#updates-groups').isVisible(),false);
    const geometry=await page.locator('#settings-panel').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,height:el.clientHeight,scrollHeight:el.scrollHeight,sections:[...el.querySelectorAll('.settings-grid > section,.maintenance-card')].map(x=>({top:x.getBoundingClientRect().top,left:x.getBoundingClientRect().left,bottom:x.getBoundingClientRect().bottom,right:x.getBoundingClientRect().right}))}));
    assert.ok(geometry.scrollWidth<=geometry.width);
    const [device,display,maintenance]=geometry.sections;
    if(viewport.width>750){
      assert.equal(device.top,display.top);assert.ok(device.right<=display.left);
      assert.ok(maintenance.top>=device.bottom&&maintenance.top>=display.bottom);
      assert.ok(geometry.scrollHeight<=geometry.height,'default landscape view fits without scrolling');
    }else assert.ok(device.bottom<=display.top&&display.bottom<=maintenance.top);
    const screenshot=process.env.MINIMAL_SETTINGS_SCREENSHOT_PREFIX;
    if(screenshot)await page.screenshot({path:screenshot+'-'+viewport.width+'.png'});
    await page.getByText('バージョンの詳細',{exact:true}).click();
    assert.equal(await page.locator('#updates-groups').isVisible(),true);
    await page.getByText('バージョンの詳細',{exact:true}).click();
    assert.equal(await page.locator('#updates-groups').isVisible(),false);
    await page.close();
  }
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['status','status','updates','status','updates']);
});

test('real browser: provider choice, masked key, switch back without re-entering',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'faceboard-voice-browser-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const helper=join(dir,'settings'),state=join(dir,'voice.json');
  await writeFile(helper,`#!/usr/bin/env node
  import fs from 'node:fs';
  let raw='';for await(const c of process.stdin)raw+=c;
  const x=JSON.parse(raw),file=${JSON.stringify(state)};
  let current=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{provider:'muse',keyConfigured:false};
  if(x.action==='voice'){
    if(x.provider==='gemini'&&!x.apiKey&&!current.keyConfigured){console.log('{"ok":false}');process.exit(0);}
    current={provider:x.provider,keyConfigured:current.keyConfigured||x.apiKey==='fixture-key'};
    fs.writeFileSync(file,JSON.stringify(current),{mode:0o600});
  }
  console.log(JSON.stringify({ok:true,capabilities:{voice:true,wifi:false,kiosk:false,restart:false},voice:current}));`,{mode:0o700});
  const app=createFaceboard({settingsCommand:helper});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  const external=[],payloads=[];page.on('response',async r=>{if(r.url()===base+'/settings')payloads.push(await r.text());});
  await page.route('**/*',route=>{if(route.request().url().startsWith(base))return route.continue();external.push(route.request().url());return route.abort();});
  await page.goto(base);await page.getByRole('button',{name:'設定',exact:true}).click();
  const provider=page.locator('#voice-provider');await provider.waitFor({timeout:8000});
  assert.equal(await provider.inputValue(),'muse');assert.equal(await page.locator('#voice-key-row').isVisible(),false);
  await provider.selectOption('gemini');const key=page.locator('#voice-key');
  assert.equal(await key.getAttribute('type'),'password');assert.equal(await key.inputValue(),'');
  await key.fill('fixture-key');await page.locator('#voice-save').click();
  await page.getByText('音声AIを切り替えました。').waitFor();assert.equal(await key.inputValue(),'');
  assert.match(await key.getAttribute('placeholder'),/保存済み/);
  if(process.env.VOICE_SETTINGS_SCREENSHOT)await page.screenshot({path:process.env.VOICE_SETTINGS_SCREENSHOT});
  await provider.selectOption('muse');await page.locator('#voice-save').click();await page.waitForFunction(()=>document.querySelector('#voice-save').disabled===false);
  assert.equal(await key.isVisible(),false);
  await provider.selectOption('gemini');assert.equal(await key.inputValue(),'');
  await page.locator('#voice-save').click();await page.waitForFunction(()=>document.querySelector('#voice-save').disabled===false);
  assert.equal(await provider.inputValue(),'gemini');
  assert.deepEqual(JSON.parse(await readFile(state,'utf8')),{provider:'gemini',keyConfigured:true});
  assert.ok(payloads.every(x=>!x.includes('fixture-key')));assert.equal(external.length,0);
});

test('real Chromium: grounded response page keeps Google suggestions intact and private',async t=>{
  const {createSearchDisplay}=await import('../providers/gemini/browser.mjs');
  let address;
  const display=createSearchDisplay({open:async url=>{address=url;}});
  t.after(()=>display.close());
  const suggestions='<style>.suggestion{color:blue}</style><div class="suggestion"><a href="https://www.google.com/search?q=weather">天気</a></div>';
  await display.show('東京は晴れです。',suggestions);
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  const external=[];
  await page.route('**/*',route=>{if(route.request().url()===address)return route.continue();external.push(route.request().url());return route.abort();});
  await page.goto(address);
  assert.equal(await page.getByText('東京は晴れです。',{exact:true}).count(),1);
  const link=page.getByRole('link',{name:'天気'});await link.waitFor();
  assert.equal(await link.getAttribute('href'),'https://www.google.com/search?q=weather');
  assert.equal(await page.locator('.suggestion').count(),1);
  assert.deepEqual(external,[]);
});
