#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createFaceboard } from '../src/server.js';
import { readKioskMode } from '../src/settings.js';
import { idleScreen, MAX_BYTES } from '../src/schema.js';

const options = {port:{type:'string',default:'2525'},host:{type:'string',default:'127.0.0.1'},open:{type:'boolean'},kiosk:{type:'boolean'},timeout:{type:'string',default:'30'},'state-file':{type:'string'},'settings-command':{type:'string'},'display-mode-file':{type:'string'},force:{type:'boolean'},browser:{type:'string'},'browser-profile-dir':{type:'string',multiple:true},'browser-cdp-url':{type:'string'},'browser-log-file':{type:'string'},help:{type:'boolean'}};
async function main() {
  const {values:v,positionals:[command,...args]} = parseArgs({options,allowPositionals:true});
  if (!command || v.help) {console.log('faceboard serve [--port 2525] [--open|--kiosk] [--settings-command /absolute/path] [--display-mode-file /absolute/path] [--browser-profile-dir /absolute/path ...] [--browser-log-file /absolute/path]\nfaceboard show <file|-> [--force]\nfaceboard wait [--timeout 30]\nfaceboard idle [--force]\nfaceboard thinking <progress caption>\nfaceboard status'); return;}
  if (v.host !== '127.0.0.1') throw Error('Only 127.0.0.1 is supported');
  const port = Number(v.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
  const base = 'http://127.0.0.1:'+port;
  const stateFile = v['state-file'] ?? path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(),'.local','state'),'faceboard','screen.json');
  if (command === 'serve') {
    if (args.length) throw Error('Unexpected arguments');
    if ((v.open || v.kiosk) && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) throw Error('A graphical session is required to open a browser');
    const profile=path.join(path.dirname(stateFile),'chrome-profile');
    const app=createFaceboard({stateFile,settingsCommand:v['settings-command']??null,displayModeFile:v['display-mode-file']??null,kiosk:Boolean(v.kiosk),browserProfileDirs:[...(v['browser-profile-dir']??[]),profile],browserCdpUrl:v['browser-cdp-url']??null,browserLogFile:v['browser-log-file']??path.join(path.dirname(stateFile),'browser.log')});
    await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(port,v.host,resolve);});
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>app.close());
    if (v.open || v.kiosk) {
      const browser=v.browser || process.env.FACEBOARD_BROWSER || 'google-chrome';
      const child=spawn(browser,['--remote-debugging-port=0','--user-data-dir='+profile,...(v.kiosk&&readKioskMode(v['display-mode-file'],true)?['--kiosk']:[]),base],{stdio:'ignore',detached:true});
      child.once('error',async err=>{console.error('Browser launch failed: '+err.message);process.exitCode=1;await app.close();});
      child.unref();
    }
    console.log(base);
    return;
  }
  const request=async (route,method='GET',body) => {
    const response=await fetch(base+route,{method,headers:{'X-Faceboard':'1',...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body === undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(command==='wait'?Math.max(1000,Number(v.timeout)*1000+3000):10000)});
    const data=await response.json();
    if (!response.ok) throw Error(data.error || 'HTTP '+response.status);
    console.log(JSON.stringify(data));
  };
  const screenRoute=v.force?'/screen?force=1':'/screen';
  if (command==='thinking') {
    const caption=args.join(' ').trim();
    if (!caption) throw Error('Expected a progress caption');
    return request('/screen','POST',{faceboard:1,layout:'face',face:{state:'thinking'},caption});
  }
  if (command==='show') {
    if (args.length>1) throw Error('Expected one JSON file or stdin');
    const source=args[0]??'-';
    const chunks=[]; let size=0;
    for await (const chunk of (source==='-'?process.stdin:fs.createReadStream(source))) {
      size+=chunk.length;if(size>MAX_BYTES) throw Error('Input too large');chunks.push(chunk);
    }
    return request(screenRoute,'POST',JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }
  if (args.length) throw Error('Unexpected arguments');
  if (command==='idle') return request(screenRoute,'POST',idleScreen());
  if (command==='status') return request('/state');
  if (command==='wait') {
    const timeout=Number(v.timeout);
    if(!Number.isFinite(timeout)||timeout<0||timeout>300) throw Error('Timeout must be 0–300 seconds');
    return request('/wait?timeout='+timeout);
  }
  throw Error('Unknown command: '+command);
}
main().catch(err=>{console.error('faceboard: '+err.message);process.exitCode=1;});
