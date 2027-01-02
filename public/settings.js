// A local, same-origin settings surface. Nothing is saved by the browser.
const element=id=>document.getElementById(id);
const panel=element('settings-panel');
const open=element('settings-open');
const close=element('settings-close');
const status=element('settings-status');
const wifiStatus=element('wifi-status');
const refresh=element('wifi-refresh');
const wifiChange=element('wifi-change');
const wifiOptions=element('wifi-options');
const list=element('wifi-list');
const form=element('wifi-form');
const password=element('wifi-password');
const current=element('wifi-current');
const selectedLabel=element('wifi-selected');
const connect=element('wifi-connect');
const kiosk=element('kiosk-toggle');
const returnHome=element('return-home-toggle');
const conversationMemory=element('conversation-memory-toggle');
const themeToggle=element('theme-toggle');
const hint=element('kiosk-hint');
const keyboardCard=element('keyboard-card');
const keyboard=element('keyboard-layout');
const restart=element('restart-app');
const updatesCheck=element('updates-check');
const updatesApply=element('updates-apply');
const updatesGroups=element('updates-groups');
const updatesDetails=element('updates-details');
const updatesMeta=element('updates-meta');
const updatesUser=element('updates-user');
const updatesAdmin=element('updates-admin');
const updatesSummary=element('updates-summary');
const confirmation=element('restart-confirm');
const levelsCard=element('levels-card');
const voiceCard=element('voice-card'),voiceForm=element('voice-form'),voiceProvider=element('voice-provider'),voiceKey=element('voice-key'),voiceKeyRow=element('voice-key-row'),voiceHint=element('voice-hint'),voiceSave=element('voice-save');
const controlUrl=element('control-url'),controlUrlRow=element('control-url-row'),controlToken=element('control-token'),controlTokenRow=element('control-token-row');
let controlConnected=false;
let voiceMode='muse',voiceKeySaved=false;
function renderVoice(){
  voiceKeyRow.hidden=voiceProvider.value!=='gemini';
  voiceKey.disabled=voiceKeyRow.hidden||busy;
  voiceKey.placeholder=voiceKeySaved?'••••••••（保存済み）':'APIキーを貼り付け';
  const custom=voiceProvider.value==='custom';
  controlUrlRow.hidden=!custom;controlTokenRow.hidden=!custom;
  controlUrl.disabled=!custom||busy;controlToken.disabled=!custom||busy;
  controlToken.placeholder=voiceKeySaved?'••••••••（保存済み）':'トークンを貼り付け';
  voiceHint.textContent=custom?(controlConnected?'制御サーバーに接続中です。':'制御サーバーへ接続します。'):(voiceProvider.value==='gemini'?'APIキーは端末に保存されます。':'');
}
function showVoice(data){
  voiceCard.hidden=!data.capabilities.voice;
  voiceMode=['gemini','custom'].includes(data.voice?.provider)?data.voice.provider:'muse';
  voiceKeySaved=data.voice?.keyConfigured===true;
  controlConnected=data.control?.connected===true;
  if(data.control?.url)controlUrl.value=data.control.url;
  voiceProvider.value=voiceMode;voiceKey.value='';controlToken.value='';renderVoice();
}

const levels=Object.fromEntries(['volume','brightness'].map(key=>[key,{row:element(key+'-row'),input:element(key+'-level'),output:element(key+'-value'),value:null}]));
function renderLevel(key,value){
  const level=levels[key],min=key==='brightness'?5:0,max=key==='volume'?200:100;
  level.value=Number.isInteger(value)&&value>=0&&value<=max?Math.max(min,value):null;
  level.row.hidden=level.value===null;
  level.input.value=String(level.value??min);
  level.output.textContent=level.value===null?'':level.value+'%';
  levelsCard.hidden=Object.values(levels).every(item=>item.row.hidden);
}
let pollTimer=null,updatePlan={},updateRunning=false,capabilities={},selected=null,busy=false,kioskMode=false,keyboardMode="simple",returnHomeMode=false,conversationMemoryMode=true,themeMode='light',settingsReady=false,epoch=0;

const request=async input=>{
  const response=await fetch('/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify(input)});
  if(!response.ok)throw Error('settings');
  return response.json();
};
const notice=(text,error=false,target=status)=>{target.textContent=text;target.dataset.error=String(error);};
const wifiNotice=(text,error=false)=>notice(text,error,wifiStatus);
const updatesNotice=(text,error=false)=>notice(text,error,updatesSummary);
function clearSelection(){selected=null;form.hidden=true;password.value='';}
function showWifiOptions(expanded){
  wifiOptions.hidden=!expanded;wifiChange.textContent=expanded?'閉じる':'変更';
  wifiChange.setAttribute('aria-expanded',String(expanded));
  if(!expanded){clearSelection();list.replaceChildren();}
}
function clearUpdateDetails(){
  updatesDetails.hidden=true;updatesDetails.open=false;updatesGroups.hidden=true;
  updatesUser.replaceChildren();updatesAdmin.replaceChildren();updatesMeta.textContent='';
}
function setDisabled(){
  open.disabled=false; // The gear must stay pressable while a scan is busy.
  refresh.disabled=busy||!capabilities.wifi;
  wifiChange.disabled=busy||!capabilities.wifi;
  kiosk.disabled=busy||!capabilities.kiosk;
  returnHome.disabled=busy||!settingsReady;
  conversationMemory.disabled=busy||!settingsReady;
  themeToggle.disabled=busy||!settingsReady;
  restart.disabled=busy||!capabilities.restart;
  updatesCheck.disabled=busy||updateRunning||!capabilities.updates;
  updatesApply.disabled=busy||updateRunning||!Object.keys(updatePlan).length;
  keyboard.disabled=busy||!capabilities.keyboard;
  for(const level of Object.values(levels))level.input.disabled=busy||updateRunning||level.value===null;
  voiceProvider.disabled=busy||!capabilities.voice;
  voiceSave.disabled=busy||!capabilities.voice;
  voiceKey.disabled=voiceKeyRow.hidden||busy;
  controlUrl.disabled=controlUrlRow.hidden||busy;
  controlToken.disabled=controlTokenRow.hidden||busy;
  connect.disabled=busy;
  for(const button of list.querySelectorAll('button'))button.disabled=busy||button.dataset.unsupported==='true';
}
function showNetworks(networks){
  list.replaceChildren();
  for(const network of networks){
    const button=document.createElement('button');button.type='button';button.className='network-entry';
    const name=document.createElement('span');name.textContent=network.ssid;
    const detail=document.createElement('small');detail.textContent=network.active?'接続中':(network.security==='open'?'オープン':(network.security==='psk'?'保護あり':'非対応'))+' · '+network.signal+'%';
    button.append(name,detail);button.dataset.unsupported=String(network.security==='unsupported');button.disabled=true;
    button.addEventListener('click',()=>{
      selected=network;selectedLabel.textContent=network.ssid;password.value='';
      password.hidden=network.security==='open';password.disabled=password.hidden;
      form.hidden=false;if(!password.hidden)password.focus();
    });
    list.append(button);
  }
}
function showVersions(target,rows){
  target.replaceChildren();
  for(const item of rows){
    const line=document.createElement('div');line.className='version-row';
    const name=document.createElement('strong');name.textContent=item.name;
    const unchanged=Boolean(item.current&&item.current===item.candidate);
    const versions=document.createElement('span');versions.textContent=(item.current||'—')+(unchanged?' · ':' → ');
    const candidate=document.createElement('span');candidate.dataset.candidate='';
    candidate.textContent=unchanged?'更新なし':(item.candidate||'未確認');
    versions.append(candidate);line.append(name,versions);
    if(typeof item.blockedReason==='string'&&item.blockedReason){
      const reason=document.createElement('small');reason.dataset.blockedReason='';reason.textContent=item.blockedReason.slice(0,160);line.append(reason);
    }
    target.append(line);
  }
}
function showUpdates(data){
  const result=data.updates;
  updatePlan=Object.fromEntries(result.user.filter(item=>result.updateable?.includes(item.name)&&item.current&&item.candidate&&item.current!==item.candidate).map(item=>[item.name,item.candidate]));
  updatesApply.hidden=!Object.keys(updatePlan).length;
  showVersions(updatesUser,result.user);
  showVersions(updatesAdmin,result.admin);
  const time=new Date(result.checkedAt).toLocaleString('ja-JP');
  const count=Object.keys(updatePlan).length;
  const otherUpdates=[...result.user,...result.admin].some(item=>item.current&&item.candidate&&item.current!==item.candidate&&!Object.hasOwn(updatePlan,item.name));
  const unknown=[...result.user,...result.admin].some(item=>!item.current||!item.candidate)||result.aptCount===null;
  const parts=[];
  if(count)parts.push('更新 '+count+'件');
  if(result.aptCount>0)parts.push('APT '+result.aptCount+'件');
  if(otherUpdates)parts.push('手動確認あり');
  if(unknown)parts.push('未確認あり');
  updatesNotice(parts.join(' · ')||'更新なし');
  updatesMeta.textContent='APT '+(result.aptCount===null?'未確認':result.aptCount===0?'更新なし':result.aptCount+'件')+' · '+time;
  updatesDetails.hidden=false;updatesGroups.hidden=false;
}
function monitorUpdate(){
  clearTimeout(pollTimer);
  const generation=epoch;
  pollTimer=setTimeout(async()=>{
    if(generation!==epoch)return;
    try{
      const data=await request({action:'updateStatus'});
      if(generation!==epoch)return;
      if(data.updateStatus==='complete'||data.updateStatus==='failed'){
        updateRunning=false;
        updatesNotice(data.updateStatus==='complete'?'更新完了':'更新できませんでした',data.updateStatus==='failed');
        clearUpdateDetails();setDisabled();return;
      }
    }catch{/* The service may be restarting. Retry while the dialog is open. */}
    if(generation===epoch)monitorUpdate();
  },2000);
}
function showState(data){
  capabilities=data.capabilities;showVoice(data);
  for(const key of Object.keys(levels))renderLevel(key,capabilities[key]?data[key]:null);
  updateRunning=data.updateStatus==='running';
  if(updateRunning){updatesNotice('更新中…');monitorUpdate();}
  else if(data.updateStatus==='complete')updatesNotice('更新完了');
  else if(data.updateStatus==='failed')updatesNotice('更新できませんでした',true);
  if(!capabilities.updates){updatesNotice('未対応');clearUpdateDetails();}
  else if(!updatesUser.children.length&&!data.updateStatus)updatesNotice('未確認');
  settingsReady=true;returnHomeMode=data.returnHome===true;returnHome.checked=returnHomeMode;
  conversationMemoryMode=data.conversationMemory!==false;conversationMemory.checked=conversationMemoryMode;
  const nextTheme=data.theme==='dark'?'dark':'light';const themeChanged=nextTheme!==themeMode;themeMode=nextTheme;themeToggle.checked=themeMode==='dark';document.documentElement.dataset.theme=themeMode;if(themeChanged)document.dispatchEvent(new Event('faceboard-theme'));
  current.textContent=capabilities.wifi?(data.network||'未接続'):'この端末では利用できません';
  kioskMode=data.kiosk===true;kiosk.checked=kioskMode;
  keyboardCard.hidden=!capabilities.keyboard;
  if(['code','simple','none'].includes(data.keyboard))keyboardMode=data.keyboard;
  keyboard.value=keyboardMode;
  hint.textContent=capabilities.kiosk?'変更するとブラウザが再起動します':'この端末では変更できません';
}
async function run(input,apply,message,feedback=notice){
  if(busy)return;
  const generation=epoch;busy=true;setDisabled();feedback(message);
  try{
    const data=await request(input);
    if(generation===epoch)apply(data);
  }catch{
    if(generation===epoch)feedback(input.action==='connect'?'接続できませんでした。パスワードと電波状況を確認してください。':'操作できませんでした。もう一度お試しください。',true);
  }finally{busy=false;setDisabled();}
}
async function load(){
  for(const key of Object.keys(levels))renderLevel(key,null);
  wifiNotice('');showWifiOptions(false);clearUpdateDetails();updatesNotice('未確認');
  voiceCard.hidden=true;voiceKey.value='';controlToken.value='';capabilities={};updatePlan={};updatesApply.hidden=true;settingsReady=false;keyboardCard.hidden=true;clearSelection();list.replaceChildren();confirmation.hidden=true;current.textContent='';hint.textContent='';
  await run({action:'status'},data=>{showState(data);notice('');},'設定を確認中…');
}
function scan(){clearSelection();return run({action:'scan'},data=>{showState(data);showNetworks(data.networks);wifiNotice(data.networks.length?'接続先を選択してください。':'Wi-Fiが見つかりませんでした。');},'Wi-Fiを検索中…',wifiNotice);}
open.addEventListener('click',()=>{panel.showModal();load();});
close.addEventListener('click',()=>panel.close());
panel.addEventListener('close',()=>{epoch++;clearTimeout(pollTimer);clearSelection();voiceKey.value='';controlToken.value='';confirmation.hidden=true;});
wifiChange.addEventListener('click',()=>{
  const expanded=wifiOptions.hidden;showWifiOptions(expanded);wifiNotice('');
  if(expanded)scan();
});
refresh.addEventListener('click',scan);
for(const [key,level] of Object.entries(levels)){
  level.input.addEventListener('input',()=>{level.output.textContent=level.input.value+'%';});
  level.input.addEventListener('change',()=>{
    const percent=Number(level.input.value);
    run({action:key,percent},data=>{renderLevel(key,data[key]);notice('');},'').then(()=>{
      if(level.value!==null)renderLevel(key,level.value);
    });
  });
}
updatesApply.addEventListener('click',()=>run({action:'applyUpdates',versions:updatePlan},()=>{updatePlan={};updateRunning=true;updatesApply.hidden=true;updatesNotice('更新中…');monitorUpdate();},'更新を準備中…',updatesNotice));
updatesCheck.addEventListener('click',()=>run({action:'updates'},data=>{showUpdates(data);},'更新状況を確認中…',updatesNotice));
element('wifi-cancel').addEventListener('click',clearSelection);
form.addEventListener('submit',event=>{
  event.preventDefault();if(!selected)return;
  const input={action:'connect',ssid:selected.ssid,bssid:selected.bssid,password:password.value};
  password.value='';
  run(input,data=>{clearSelection();showState(data);showWifiOptions(false);wifiNotice('Wi-Fiに接続しました。');},'Wi-Fiに接続中…',wifiNotice);
});
kiosk.addEventListener('change',()=>{
  const enabled=kiosk.checked;
  run({action:'kiosk',enabled},data=>{kioskMode=data.kiosk;kiosk.checked=kioskMode;notice('表示モードの切替を受け付けました。');},'表示モードを変更中…').then(()=>{kiosk.checked=kioskMode;});
});
returnHome.addEventListener('change',()=>{
  const enabled=returnHome.checked;
  run({action:'returnHome',enabled},data=>{returnHomeMode=data.returnHome;notice('ホームの表示設定を保存しました。');},'設定を保存中…').then(()=>{returnHome.checked=returnHomeMode;});
});
conversationMemory.addEventListener('change',()=>{
  const enabled=conversationMemory.checked;
  run({action:'conversationMemory',enabled},data=>{conversationMemoryMode=data.conversationMemory;notice('次の通話からの引き継ぎ設定を保存しました。');},'設定を保存中…').then(()=>{conversationMemory.checked=conversationMemoryMode;});
});
themeToggle.addEventListener('change',()=>{
  const theme=themeToggle.checked?'dark':'light';
  document.documentElement.dataset.theme=theme;
  document.dispatchEvent(new Event('faceboard-theme'));
  run({action:'theme',theme},data=>{themeMode=data.theme;notice(data.osTheme?'OSテーマを変更しました。faceboardも合わせました。':'テーマを保存しました。');},'設定を保存中…').then(()=>{themeToggle.checked=themeMode==='dark';document.documentElement.dataset.theme=themeMode;document.dispatchEvent(new Event('faceboard-theme'));});
});
keyboard.addEventListener('change',()=>{
  const layout=keyboard.value;
  run({action:'keyboard',layout},data=>{showState(data);notice('キーボードを変更しました。');},'キーボードを変更中…').then(()=>{keyboard.value=keyboardMode;});
});
restart.addEventListener('click',()=>{confirmation.hidden=false;});
element('restart-cancel').addEventListener('click',()=>{confirmation.hidden=true;});
element('restart-confirm-button').addEventListener('click',()=>{
  confirmation.hidden=true;run({action:'restart'},()=>{notice('Faceboardを再起動しています…');panel.close();},'再起動を準備中…');
});

voiceProvider.addEventListener('change',()=>{voiceKey.value='';controlToken.value='';renderVoice();});
voiceForm.addEventListener('submit',event=>{
  event.preventDefault();
  const provider=voiceProvider.value,apiKey=provider==='gemini'?voiceKey.value.trim():'';
  voiceKey.value='';
  const input=provider==='custom'?{action:'control',url:controlUrl.value.trim(),token:controlToken.value.trim()}:{action:'voice',provider,apiKey};
  controlToken.value='';
  run(input,data=>{showVoice(data);notice(provider==='custom'?'制御サーバーを登録しました。':'音声AIを切り替えました。');},provider==='custom'?'制御サーバーへ接続中…':'音声AIを切り替え中…')
    .then(()=>{voiceProvider.value=voiceMode;renderVoice();});
});
