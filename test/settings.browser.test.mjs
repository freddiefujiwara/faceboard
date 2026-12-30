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

  await page.getByRole('button',{name:/Shop Wi-Fi/}).waitFor();
  assert.ok(await page.getByRole('button',{name:/Enterprise/}).isDisabled());
  // Screenshots are optional QA evidence, generated only with an explicit path.
  if(process.env.SETTINGS_SCREENSHOT)await page.screenshot({path:process.env.SETTINGS_SCREENSHOT});
  await page.getByRole('button',{name:/Shop Wi-Fi/}).click();
  await page.getByLabel('Shop Wi-Fi').fill('bad-password');
  await page.getByRole('button',{name:'接続',exact:true}).click();
  await page.getByText(/接続できませんでした/).waitFor();
  assert.equal(await page.locator('#wifi-password').inputValue(),'');
  await page.getByLabel('Shop Wi-Fi').fill('test-password');
  await page.getByRole('button',{name:'接続',exact:true}).click();
  await page.getByText('Wi-Fiに接続しました。').waitFor();
  assert.equal(await page.locator('#wifi-current').textContent(),'Shop Wi-Fi');
  assert.equal(await page.locator('#wifi-password').inputValue(),'');
  await page.getByRole('switch',{name:/キオスクモード/}).uncheck();
  await page.getByText('表示モードの切替を受け付けました。').waitFor();
  await page.getByLabel(/画面キーボード/).selectOption('simple');
  await page.getByText('キーボードを変更しました。').waitFor();
  assert.equal(await page.locator('#keyboard-layout').inputValue(),'simple');
  await page.getByRole('button',{name:/アプリを再起動/}).click();
  await page.getByRole('button',{name:'キャンセル'}).click();
  assert.equal(await page.locator('#restart-confirm').isVisible(),false);
  await page.getByRole('button',{name:/アプリを再起動/}).click();
  await page.getByRole('button',{name:'再起動',exact:true}).click();
  await page.locator('#settings-panel').waitFor({state:'hidden'});
  const requests=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(requests.map(x=>x.action),['status','scan','connect','connect','kiosk','keyboard','restart']);
  assert.deepEqual(requests[3],{action:'connect',ssid:'Shop Wi-Fi',bssid:'12:34:56:78:9a:bc',password:true});
  assert.deepEqual(requests[4],{action:'kiosk',enabled:false});
  assert.deepEqual(requests[5],{action:'keyboard',layout:'simple'});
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
  assert.ok(await page.getByRole('button',{name:'再検索'}).isDisabled());
  assert.ok(await page.getByRole('switch',{name:/キオスクモード/}).isDisabled());
  assert.equal(await page.locator('#keyboard-card').isVisible(),false);
  assert.ok(await page.getByRole('button',{name:/アプリを再起動/}).isDisabled());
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
  else if(x.action==='updates')console.log(JSON.stringify({ok:true,updates:{checkedAt:'2026-12-30T06:00:00Z',user:[{name:'faceboard',source:'npm',current:'1.0.10',candidate:'1.0.11'},{name:'Node.js',source:'mise',current:'24.24.0',candidate:'24.25.0'},{name:'Python',source:'mise',current:'3.14.11',candidate:'3.14.11'}],admin:[{name:'Labwc',source:'APT cache',current:'0.9.3',candidate:null}],aptCount:2,updateable:['faceboard']}}));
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
    const user=page.getByRole('region',{name:/ユーザー権限/});
    const admin=page.getByRole('region',{name:/管理者権限/});
    await user.getByText('Node.js').waitFor();
    assert.match(await user.innerText(),/24.24.0[\s\S]*24.25.0/);
    assert.match(await user.innerText(),/Python[\s\S]*3.14.11 · 更新なし/);
    assert.match(await admin.innerText(),/Labwc[\s\S]*0.9.3 → 未確認/);
    assert.match(await page.locator('#updates-summary').innerText(),/2件/);
    assert.equal(await page.locator('#settings-panel').evaluate(e=>e.scrollWidth<=e.clientWidth),true);
    await page.getByRole('button',{name:'更新',exact:true}).click();
    await page.getByText('更新完了',{exact:true}).first().waitFor();
    assert.equal(await page.locator('#updates-apply').isVisible(),false);
    await page.close();
  }
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['status','updates','applyUpdates','updateStatus','status','updates','applyUpdates','updateStatus']);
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
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n').map(JSON.parse),[{action:'status'},{action:'volume',percent:85},{action:'brightness',percent:44},{action:'brightness',percent:65}]);
});
