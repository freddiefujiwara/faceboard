// A local, same-origin settings surface. Nothing is saved by the browser.
const element=id=>document.getElementById(id);
const panel=element('settings-panel');
const open=element('settings-open');
const close=element('settings-close');
const status=element('settings-status');
const refresh=element('wifi-refresh');
const list=element('wifi-list');
const form=element('wifi-form');
const password=element('wifi-password');
const current=element('wifi-current');
const selectedLabel=element('wifi-selected');
const connect=element('wifi-connect');
const kiosk=element('kiosk-toggle');
const returnHome=element('return-home-toggle');
const hint=element('kiosk-hint');
const keyboardCard=element('keyboard-card');
const keyboard=element('keyboard-layout');
const restart=element('restart-app');
const confirmation=element('restart-confirm');
let capabilities={},selected=null,busy=false,kioskMode=false,keyboardMode="simple",returnHomeMode=false,settingsReady=false,epoch=0;

const request=async input=>{
  const response=await fetch('/settings',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify(input)});
  if(!response.ok)throw Error('settings');
  return response.json();
};
const notice=(text,error=false)=>{status.textContent=text;status.dataset.error=String(error);};
function clearSelection(){selected=null;form.hidden=true;password.value='';}
function setDisabled(){
  open.disabled=busy;
  refresh.disabled=busy||!capabilities.wifi;
  kiosk.disabled=busy||!capabilities.kiosk;
  returnHome.disabled=busy||!settingsReady;
  restart.disabled=busy||!capabilities.restart;
  keyboard.disabled=busy||!capabilities.keyboard;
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
function showState(data){
  capabilities=data.capabilities;
  settingsReady=true;returnHomeMode=data.returnHome===true;returnHome.checked=returnHomeMode;
  current.textContent=capabilities.wifi?(data.network||'未接続'):'この端末では利用できません';
  kioskMode=data.kiosk===true;kiosk.checked=kioskMode;
  keyboardCard.hidden=!capabilities.keyboard;
  if(['code','simple','none'].includes(data.keyboard))keyboardMode=data.keyboard;
  keyboard.value=keyboardMode;
  hint.textContent=capabilities.kiosk?'変更するとブラウザを再起動します。':'この端末では変更できません。';
}
async function run(input,apply,message){
  if(busy)return;
  const generation=epoch;busy=true;setDisabled();notice(message);
  try{
    const data=await request(input);
    if(generation===epoch)apply(data);
  }catch{
    if(generation===epoch)notice(input.action==='connect'?'接続できませんでした。パスワードと電波状況を確認してください。':'操作できませんでした。もう一度お試しください。',true);
  }finally{busy=false;setDisabled();}
}
async function load(){
  capabilities={};settingsReady=false;keyboardCard.hidden=true;clearSelection();list.replaceChildren();confirmation.hidden=true;current.textContent='';hint.textContent='';
  await run({action:'status'},data=>{showState(data);notice('');},'設定を確認中…');
  if(panel.open&&capabilities.wifi)scan();
}
function scan(){clearSelection();return run({action:'scan'},data=>{showState(data);showNetworks(data.networks);notice(data.networks.length?'接続先を選択してください。':'Wi-Fiが見つかりませんでした。');},'Wi-Fiを検索中…');}
open.addEventListener('click',()=>{panel.showModal();load();});
close.addEventListener('click',()=>panel.close());
panel.addEventListener('close',()=>{epoch++;clearSelection();confirmation.hidden=true;});
refresh.addEventListener('click',scan);
element('wifi-cancel').addEventListener('click',clearSelection);
form.addEventListener('submit',event=>{
  event.preventDefault();if(!selected)return;
  const input={action:'connect',ssid:selected.ssid,bssid:selected.bssid,password:password.value};
  password.value='';
  run(input,data=>{clearSelection();showState(data);showNetworks(data.networks||[]);notice('Wi-Fiに接続しました。');},'Wi-Fiに接続中…');
});
kiosk.addEventListener('change',()=>{
  const enabled=kiosk.checked;
  run({action:'kiosk',enabled},data=>{kioskMode=data.kiosk;kiosk.checked=kioskMode;notice('表示モードの切替を受け付けました。');},'表示モードを変更中…').then(()=>{kiosk.checked=kioskMode;});
});
returnHome.addEventListener('change',()=>{
  const enabled=returnHome.checked;
  run({action:'returnHome',enabled},data=>{returnHomeMode=data.returnHome;notice('ホームの表示設定を保存しました。');},'設定を保存中…').then(()=>{returnHome.checked=returnHomeMode;});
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
