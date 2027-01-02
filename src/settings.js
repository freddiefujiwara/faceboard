import {execFile} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
const appRoot=fileURLToPath(new URL('../',import.meta.url));

const unavailable={ok:true,capabilities:{wifi:false,kiosk:false,restart:false},network:null,kiosk:null};
const error=(status,message)=>Object.assign(new Error(message),{status});
const actions=new Set(['status','scan','connect','kiosk','restart','keyboard','updates','applyUpdates','updateStatus','volume','brightness','osTheme','voice']);

export function settingsInput(value) {
  if (!value || typeof value!=='object' || Array.isArray(value) || !actions.has(value.action)) throw error(400,'Invalid settings request');
  if (value.action==='connect') {
    const {ssid,bssid,password}=value;
    if(typeof ssid!=='string'||!ssid||Buffer.byteLength(ssid)>32||/[\x00-\x1f\x7f]/u.test(ssid)||
       typeof bssid!=='string'||!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(bssid)||
       typeof password!=='string'||password.length>128||/[\x00-\x1f\x7f]/u.test(password)) throw error(400,'Invalid Wi-Fi input');
    return {action:value.action,ssid,bssid,password};
  }
  if(value.action==='kiosk'){
    if(typeof value.enabled!=='boolean')throw error(400,'Invalid display mode');
    return {action:value.action,enabled:value.enabled};
  }
  if(value.action==='volume'||value.action==='brightness'){
    const min=value.action==='brightness'?5:0,max=value.action==='volume'?200:100;
    if(!Number.isInteger(value.percent)||value.percent<min||value.percent>max)throw error(400,'Invalid level');
    return {action:value.action,percent:value.percent};
  }
  if(value.action==='voice'){
    const {provider,apiKey}=value;
    if(!['muse','gemini'].includes(provider)||typeof apiKey!=='string'||apiKey.length>256||
       !/^[A-Za-z0-9_-]*$/.test(apiKey)||(provider==='muse'&&apiKey))throw error(400,'Invalid voice setting');
    return {action:'voice',provider,apiKey};
  }
  if(value.action==='osTheme'){
    if(!['light','dark'].includes(value.theme))throw error(400,'Invalid OS theme');
    return {action:value.action,theme:value.theme};
  }
  if(value.action==='keyboard'){
    if(!['code','simple','none'].includes(value.layout))throw error(400,'Invalid keyboard layout');
    return {action:value.action,layout:value.layout};
  }
  if(value.action==='applyUpdates'){
    const names=new Set(['faceboard','faceboard-ui','faceboard-muse','faceboard-gemini','faceboard-setup','board-json','board-json-ui','Node.js','mise','Python']);
    const versions=value.versions;
    if(!versions||typeof versions!=='object'||Array.isArray(versions)||!Object.keys(versions).length||
       Object.entries(versions).some(([name,v])=>!names.has(name)||typeof v!=='string'||!/^\d+\.\d+\.\d+$/.test(v)||v.length>30))throw error(400,'Invalid update plan');
    return {action:value.action,versions};
  }
  return {action:value.action};
}

export function createSettings(command) {
  if(command && !path.isAbsolute(command))throw Error('Settings command must be an absolute path');
  let busy=false;
  return async value=>{
    const input=settingsInput(value);
    if(!command){
      if(input.action==='status')return unavailable;
      throw error(503,'Device settings are not available');
    }
    if(busy)throw error(409,'Device settings are busy');
    busy=true;
    try{
      return await new Promise((resolve,reject)=>{
        const child=execFile(command,[],{timeout:60000,maxBuffer:65536,encoding:'utf8',env:{...process.env,FACEBOARD_APP_ROOT:appRoot}},(failure,stdout)=>{
          if(failure)return reject(error(503,'Device settings are not available'));
          let result;
          try{result=JSON.parse(stdout);}catch{return reject(error(503,'Invalid device settings response'));}
          if(!result||typeof result.ok!=='boolean')return reject(error(503,'Invalid device settings response'));
          if(!result.ok)return reject(error(422,'Device action failed'));
          resolve(result);
        });
        // Send credentials via stdin, never as arguments or diagnostic output.
        child.stdin.on('error',reject);
        child.stdin.end(JSON.stringify(input));
      });
    }finally{busy=false;}
  };
}

// Explicit, local display configuration. A missing or malformed configured
// file retains the safe kiosk default; ordinary standalone displays use
// the launch mode and do not hide the mouse.
export function readKioskMode(filename,defaultMode=false) {
  if(!filename)return defaultMode;
  if(!path.isAbsolute(filename))throw Error('Display mode file must be an absolute path');
  try{
    const value=JSON.parse(fs.readFileSync(filename,'utf8'));
    return typeof value?.kiosk==='boolean'?value.kiosk:true;
  }catch{return true;}
}
