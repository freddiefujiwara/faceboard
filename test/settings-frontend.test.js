import test from 'node:test';
import assert from 'node:assert/strict';
const flush=()=>new Promise(resolve=>setImmediate(resolve));
class Element{
  constructor(){this.children=[];this.handlers={};this.dataset={};this.hidden=false;this.open=false;this.disabled=false;this.value='';}
  addEventListener(type,handler){this.handlers[type]=handler;}
  fire(type){return this.handlers[type]?.({preventDefault(){}});}
  replaceChildren(){this.children=[];}
  append(...items){this.children.push(...items);}
  querySelectorAll(){return this.children;}
  setAttribute(name,value){this[name]=value;}
  focus(){this.focused=true;}
  showModal(){this.open=true;}
  close(){this.open=false;this.fire('close');}
}
test('settings view exercises all actions, failures, cancellation and stale responses',async t=>{
  const ids=['voice-card','voice-form','voice-provider','voice-key','voice-key-row','voice-hint','voice-save','levels-card','volume-row','volume-level','volume-value','brightness-row','brightness-level','brightness-value','settings-panel','settings-open','settings-close','settings-status','wifi-status','wifi-change','wifi-options','wifi-refresh','wifi-list','wifi-form','wifi-password','wifi-current','wifi-selected','wifi-connect','kiosk-toggle','return-home-toggle','conversation-memory-toggle','theme-toggle','updates-check','updates-apply','updates-groups','updates-details','updates-meta','updates-user','updates-admin','updates-summary','kiosk-hint','keyboard-card','keyboard-layout','restart-app','restart-confirm','wifi-cancel','restart-cancel','restart-confirm-button'];
  const els=Object.fromEntries(ids.map(id=>[id,new Element()]));
  const get=id=>els[id];
  const yes={wifi:true,kiosk:true,restart:true,keyboard:true,updates:true,volume:true,brightness:true,voice:true},no={wifi:false,kiosk:false,restart:false};
  const network=(ssid,security,active=false)=>({ssid,security,active,bssid:'12:34:56:78:9a:bc',signal:50});
  const rows=[network('Connected','psk',true),network('Personal','psk'),network('Guest','open'),network('Enterprise','unsupported')];
  let handler;
  const original={document:globalThis.document,fetch:globalThis.fetch,setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout};
  let timer;
  globalThis.setTimeout=fn=>{timer=fn;return 1;};
  globalThis.clearTimeout=()=>{timer=null;};
  let themeEvents=0;globalThis.document={getElementById:get,createElement:()=>new Element(),documentElement:{dataset:{}},dispatchEvent:event=>{assert.equal(event.type,'faceboard-theme');themeEvents++;}};
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'/settings');
    assert.equal(options.headers['X-Faceboard'],'1');
    return handler(JSON.parse(options.body));
  };
  t.after(()=>Object.assign(globalThis,original));
  const success=data=>({ok:true,json:async()=>data});
  const result=(capabilities=yes,extra={})=>({capabilities,kiosk:true,keyboard:"code",network:null,networks:rows,volume:82,brightness:65,...extra});
  handler=()=>success(result(no,{kiosk:null}));
  await import('../public/settings.js');
  get('settings-open').fire('click');await flush();
  assert.equal(get('wifi-current').textContent,'この端末では利用できません');
  assert.equal(get('levels-card').hidden,true);
  assert.equal(get('wifi-refresh').disabled,true);
  assert.equal(get('keyboard-card').hidden,true);assert.equal(get('voice-card').hidden,true);
  assert.equal(get('updates-check').disabled,true);
  get('settings-close').fire('click');
  assert.equal(get('settings-panel').open,false);

  handler=input=>success(input.action==='status'?result(yes,{network:'Connected'}):result());
  get('settings-open').fire('click');await flush();await flush();
  assert.equal(get('wifi-current').textContent,'Connected');
  assert.equal(get('wifi-options').hidden,true);
  assert.equal(get('wifi-list').children.length,0);
  assert.equal(get('voice-card').hidden,false);
  assert.equal(get('voice-provider').value,'muse');
  assert.equal(get('voice-key-row').hidden,true);
  get('voice-provider').value='gemini';get('voice-provider').fire('change');
  assert.equal(get('voice-key-row').hidden,false);
  get('voice-key').value=' test_key ';
  handler=input=>{assert.deepEqual(input,{action:'voice',provider:'gemini',apiKey:'test_key'});return success(result(yes,{voice:{provider:'gemini',keyConfigured:true}}));};
  get('voice-form').fire('submit');await flush();assert.equal(get('voice-key').value,'');
  assert.equal(get('voice-provider').value,'gemini');assert.match(get('voice-key').placeholder,/保存済み/);
  get('voice-provider').value='muse';get('voice-provider').fire('change');
  handler=()=>({ok:false});get('voice-form').fire('submit');await flush();
  assert.equal(get('voice-provider').value,'gemini');
  handler=input=>{assert.deepEqual(input,{action:'voice',provider:'muse',apiKey:''});return success(result(yes,{voice:{provider:'muse',keyConfigured:true}}));};
  get('voice-provider').value='muse';get('voice-provider').fire('change');get('voice-form').fire('submit');await flush();
  assert.equal(get('voice-provider').value,'muse');
  handler=input=>success(input.action==='status'?result(yes,{network:'Connected'}):result());
  get('settings-status').textContent='';

  get('wifi-change').fire('click');await flush();
  assert.equal(get('wifi-options').hidden,false);
  assert.equal(get('wifi-current').textContent,'未接続');
  assert.equal(get('wifi-list').children.length,4);
  assert.equal(get('wifi-status').textContent,'接続先を選択してください。');
  assert.equal(get('settings-status').textContent,'');
  assert.equal(get('levels-card').hidden,false);
  assert.equal(get('volume-value').textContent,'82%');
  assert.equal(get('brightness-value').textContent,'65%');
  assert.equal(get('volume-level').disabled,false);
  get('volume-level').value='43';get('volume-level').fire('input');
  assert.equal(get('volume-value').textContent,'43%');
  handler=input=>{assert.deepEqual(input,{action:'volume',percent:43});return success({volume:43});};
  get('volume-level').fire('change');await flush();assert.equal(get('volume-value').textContent,'43%');
  get('brightness-level').value='40';get('brightness-level').fire('input');
  handler=()=>({ok:false});get('brightness-level').fire('change');await flush();
  assert.equal(get('brightness-value').textContent,'65%');
  handler=input=>{assert.deepEqual(input,{action:'brightness',percent:44});return success({brightness:45});};
  get('brightness-level').value='44';get('brightness-level').fire('change');await flush();
  assert.equal(get('brightness-value').textContent,'45%');
  assert.equal(get('wifi-list').children[3].disabled,true);
  const choose=index=>get('wifi-list').children[index].fire('click');
  get('wifi-form').fire('submit');assert.equal(get('wifi-form').hidden,true);
  choose(1);assert.equal(get('wifi-password').focused,true);
  get('wifi-password').value='will-be-cleared';
  get('wifi-cancel').fire('click');assert.equal(get('wifi-password').value,'');
  choose(2);assert.equal(get('wifi-password').hidden,true);
  get('wifi-cancel').fire('click');
  choose(1);get('wifi-password').value='test-password';
  handler=input=>{assert.equal(input.password,'test-password');return {ok:false};};
  get('wifi-form').fire('submit');await flush();
  assert.match(get('wifi-status').textContent,/接続できません/);
  assert.equal(get('wifi-password').value,'');
  handler=()=>success(result(yes,{network:'Personal',networks:undefined}));
  get('wifi-password').value='retry';
  get('wifi-form').fire('submit');await flush();
  assert.equal(get('wifi-current').textContent,'Personal');
  assert.equal(get('wifi-status').textContent,'Wi-Fiに接続しました。');
  assert.equal(get('wifi-form').hidden,true);
  handler=()=>success(result(yes,{networks:[]}));
  assert.equal(get('wifi-options').hidden,true);
  get('wifi-change').fire('click');await flush();assert.match(get('wifi-status').textContent,/見つかりません/);
  get('wifi-change').fire('click');assert.equal(get('wifi-options').hidden,true);
  get('wifi-change').fire('click');await flush();
  handler=()=>success(result());
  get('wifi-refresh').fire('click');await flush();
  choose(2);handler=()=>success(result(yes,{network:'Guest'}));get('wifi-form').fire('submit');await flush();
  assert.equal(get('wifi-current').textContent,'Guest');

  get('kiosk-toggle').checked=false;handler=input=>success(result(yes,{kiosk:input.enabled}));get('kiosk-toggle').fire('change');await flush();assert.equal(get('kiosk-toggle').checked,false);
  handler=()=>({ok:false});get('kiosk-toggle').checked=true;get('kiosk-toggle').fire('change');await flush();assert.equal(get('kiosk-toggle').checked,false);
  assert.match(get('settings-status').textContent,/操作できません/);
  assert.equal(get('keyboard-card').hidden,false);
  get('keyboard-layout').value='simple';handler=input=>{assert.deepEqual(input,{action:'keyboard',layout:'simple'});return success(result(yes,{keyboard:'simple'}));};get('keyboard-layout').fire('change');await flush();assert.equal(get('keyboard-layout').value,'simple');
  get('keyboard-layout').value='none';handler=()=>({ok:false});get('keyboard-layout').fire('change');await flush();assert.equal(get('keyboard-layout').value,'simple');
  get('return-home-toggle').checked=true;handler=input=>{assert.deepEqual(input,{action:'returnHome',enabled:true});return success({ok:true,returnHome:true});};get('return-home-toggle').fire('change');await flush();assert.equal(get('return-home-toggle').checked,true);
  handler=()=>({ok:false});get('return-home-toggle').checked=false;get('return-home-toggle').fire('change');await flush();assert.equal(get('return-home-toggle').checked,true);
  assert.equal(get('conversation-memory-toggle').checked,true);
  get('conversation-memory-toggle').checked=false;handler=input=>{assert.deepEqual(input,{action:'conversationMemory',enabled:false});return success({ok:true,conversationMemory:false});};get('conversation-memory-toggle').fire('change');await flush();assert.equal(get('conversation-memory-toggle').checked,false);
  get('conversation-memory-toggle').checked=true;handler=()=>({ok:false});get('conversation-memory-toggle').fire('change');await flush();assert.equal(get('conversation-memory-toggle').checked,false);
  assert.equal(get('theme-toggle').checked,false);assert.equal(document.documentElement.dataset.theme,'light');
  get('theme-toggle').checked=true;handler=input=>{assert.deepEqual(input,{action:'theme',theme:'dark'});return success({ok:true,theme:'dark'});};get('theme-toggle').fire('change');await flush();
  assert.equal(get('theme-toggle').checked,true);assert.equal(document.documentElement.dataset.theme,'dark');
  get('theme-toggle').checked=false;handler=()=>({ok:false});get('theme-toggle').fire('change');await flush();
  assert.equal(get('theme-toggle').checked,true,'failed save reverts the toggle');
  assert.equal(document.documentElement.dataset.theme,'dark','failed save reverts the theme');
  assert.equal(themeEvents,4,'theme change repaints the board behind the dialog');
  get('theme-toggle').checked=false;handler=input=>{assert.deepEqual(input,{action:'theme',theme:'light'});return success({ok:true,theme:'light',osTheme:'light'});};get('theme-toggle').fire('change');await flush();
  assert.equal(get('theme-toggle').checked,false);assert.match(get('settings-status').textContent,/OSテーマを変更しました/);
  assert.equal(themeEvents,6);
  assert.equal(get('updates-check').disabled,false);
  handler=input=>{assert.deepEqual(input,{action:'updates'});return success({updates:{checkedAt:'2026-12-30T06:00:00Z',user:[{name:'Node.js',source:'mise',current:'24.0.0',candidate:'24.1.0'},{name:'Python',source:'mise',current:'3.14.11',candidate:'3.14.11'},{name:'voice-adapter',current:'0.1.3',candidate:'0.1.4',blockedReason:'別の音声AIに切り替えて更新してください'},{name:'empty-reason',current:'1.0.0',candidate:'1.0.0',blockedReason:''}],admin:[{name:'OS',source:'OS',current:null,candidate:null}],aptCount:null}});};
  get('updates-check').fire('click');await flush();
  assert.equal(get('updates-apply').hidden,true);
  assert.equal(get('updates-user').children[0].children[0].textContent,'Node.js');
  assert.equal(get('updates-admin').children[0].children[1].textContent,'— → ');
  assert.equal(get('updates-admin').children[0].children[1].children[0].textContent,'未確認');
  assert.equal(get('updates-user').children[1].children[1].textContent,'3.14.11 · ');
  assert.equal(get('updates-user').children[1].children[1].children[0].textContent,'更新なし');
  assert.equal(get('updates-user').children[2].children[2].textContent,'別の音声AIに切り替えて更新してください');
  assert.equal(get('updates-user').children[3].children.length,2);
  assert.match(get('updates-summary').textContent,/未確認あり/);assert.match(get('updates-summary').textContent,/手動確認あり/);assert.match(get('updates-meta').textContent,/APT 未確認/);assert.equal(get('updates-details').open,false);assert.equal(get('updates-details').hidden,false);
  handler=()=>success({updates:{checkedAt:'2026-12-30T06:00:00Z',user:[],admin:[],aptCount:0}});get('updates-check').fire('click');await flush();assert.equal(get('updates-summary').textContent,'更新なし');
  handler=()=>success({updates:{checkedAt:'2026-12-30T06:00:00Z',user:[],admin:[],aptCount:2}});get('updates-check').fire('click');await flush();assert.match(get('updates-summary').textContent,/APT 2件/);
  handler=()=>success({updates:{checkedAt:'2026-12-30T06:00:00Z',user:[{name:'faceboard',source:'npm',current:'1.0.10',candidate:'1.0.11'},{name:'unknown',current:null,candidate:null},{name:'unchanged',current:'1.0.0',candidate:'1.0.0'}],admin:[],aptCount:0,updateable:['faceboard','unknown','unchanged']}});
  get('updates-check').fire('click');await flush();assert.equal(get('updates-apply').hidden,false);assert.equal(get('updates-apply').disabled,false);
  handler=input=>{assert.deepEqual(input,{action:'applyUpdates',versions:{faceboard:'1.0.11'}});return success({ok:true,updateStatus:'running'});};
  get('updates-apply').fire('click');await flush();assert.equal(get('updates-apply').hidden,true);assert.equal(get('updates-check').disabled,true);
  handler=input=>{assert.deepEqual(input,{action:'updateStatus'});return {ok:false};};await timer();
  handler=()=>success({updateStatus:'running'});await timer();
  handler=()=>success({updateStatus:'complete'});await timer();assert.equal(get('updates-summary').textContent,'更新完了');
  get('settings-close').fire('click');handler=()=>success(result(yes,{updateStatus:'running'}));get('settings-open').fire('click');await flush();await flush();
  handler=()=>success({updateStatus:'failed'});await timer();assert.equal(get('updates-summary').dataset.error,'true');
  get('settings-close').fire('click');handler=()=>success(result(yes,{updateStatus:'failed'}));get('settings-open').fire('click');await flush();await flush();
  assert.equal(get('updates-summary').textContent,'更新できませんでした');
  get('settings-close').fire('click');handler=()=>success(result(yes,{updateStatus:'running'}));get('settings-open').fire('click');await flush();await flush();
  const staleTimer=timer;get('settings-close').fire('click');await staleTimer();handler=()=>success(result(yes,{updateStatus:'running'}));get('settings-open').fire('click');await flush();await flush();
  let pollFinish;handler=()=>new Promise(resolve=>pollFinish=resolve);const pendingPoll=timer();get('settings-close').fire('click');pollFinish(success({updateStatus:'complete'}));await pendingPoll;
  handler=()=>success(result(yes,{updateStatus:'complete',theme:'dark'}));get('settings-open').fire('click');await flush();await flush();
  assert.equal(get('updates-summary').textContent,'更新完了');assert.equal(get('updates-check').disabled,false);
  assert.equal(get('theme-toggle').checked,true);assert.equal(document.documentElement.dataset.theme,'dark');
  get('restart-app').fire('click');assert.equal(get('restart-confirm').hidden,false);
  get('restart-cancel').fire('click');assert.equal(get('restart-confirm').hidden,true);
  get('restart-app').fire('click');handler=()=>success({ok:true});get('restart-confirm-button').fire('click');await flush();assert.equal(get('settings-panel').open,false);

  let finish;
  handler=()=>new Promise(resolve=>finish=resolve);
  get('settings-open').fire('click');get('wifi-refresh').fire('click');
  assert.equal(get('settings-open').disabled,false,'gear stays pressable while busy');
  get('settings-close').fire('click');finish(success(result()));await flush();assert.equal(get('settings-panel').open,false);
  handler=()=>new Promise(resolve=>finish=resolve);
  get('settings-open').fire('click');get('settings-close').fire('click');finish({ok:false});await flush();
  handler=()=>({ok:false});get('settings-open').fire('click');await flush();assert.equal(get('settings-status').dataset.error,'true');
});
