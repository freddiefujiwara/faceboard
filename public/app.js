import {prepareBoard,renderBoard} from 'board-json';
import {prepareUserBoard} from './board-adapter.js';
import {initialBoardForState} from 'faceboard-ui';
const screenEl=document.querySelector('#screen');
const stateEl=document.querySelector('#face-state');
const captionEl=document.querySelector('#caption');
const buttonsEl=document.querySelector('#buttons');
const controlsEl=document.querySelector('#persistent-controls');
const miniCanvas=document.querySelector('#mini-board');
const canvas=document.querySelector('#board');
const connection=document.querySelector('#connection');
let current, currentFaceState='idle', paintGeneration=0, online=false, inFlight=false, animationFrame=0, repaint=()=>{};
let overlay={caption:null,buttons:[],avatar:null,revision:null}, overlayReady=false, overlayInFlight=false, screenCaption='';
let miniGeneration=0,miniFrame=0,repaintMini=()=>{};
const preparedInitial=new Map();
const reducedMotion=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
const INITIAL_STYLE={background:'#E4EBEF',rectRadius:0,fontFamily:'system-ui, sans-serif',fontWeight:600};
// Dark theme: neutral near-black surfaces with near-white text. The face
// itself stays light for contrast; the dark wordmark image is omitted.
const DARK_COLORS={background:'#101214',surface:'#1A1D20',halo:'#2A3138',shadow:'#23282E',headline:'#F2F4F5',hint:'#C9D1D6','volume-label':'#D7DEE3','mic-label':'#D7DEE3','sleep-zzz':'#AEB9C0'};
const darkBoards=new WeakMap();
function darkBoard(board){
  if(!darkBoards.has(board))darkBoards.set(board,{...board,objects:board.objects.filter(object=>object.id!=='brand').map(object=>DARK_COLORS[object.id]?{...object,color:DARK_COLORS[object.id]}:object)});
  return darkBoards.get(board);
}
const isDark=()=>document.documentElement.dataset.theme==='dark';
// Match the pre-integration user-board drawing: square rects, 3px lines,
// regular system-ui text at 1.25 line height on white.
const USER_STYLE={background:'#ffffff',rectRadius:0,lineWidth:3,fontFamily:'system-ui, sans-serif',fontWeight:400,lineHeight:1.25};
function paintScene(scene,style,animate,generation){
  const started=performance.now();
  const paint=now=>{
    if(generation!==paintGeneration)return;
    const moving=animate&&!reducedMotion();
    renderBoard(canvas,scene,{width:canvas.clientWidth||scene.dimensions.width,height:canvas.clientHeight||scene.dimensions.height,elapsedMs:moving?Math.max(0,now-started):0,style});
    if(moving)animationFrame=requestAnimationFrame(paint);
  };
  // A viewport change resizes the full-screen Canvas; repaint the same
  // scene (same generation, elapsed time kept) at the new size instead
  // of waiting for the next screen event. Caption, buttons, focus and
  // the unanswered state are DOM state and stay untouched.
  repaint=()=>{cancelAnimationFrame(animationFrame);paint(performance.now());};
  paint(started);
}
const FACE_ONLY_IDS=new Set(['background','surface','halo','shadow','face','left-eye','right-eye','left-cheek','right-cheek','mouth']);
// A persistent call stays in the speaking state until it ends, but the
// avatar overlay is present only while audible assistant PCM is playing.
const callBoard=initialBoardForState('speaking',true);
// The sleeping face can have its own subtle mouth animation. Keep the
// listening-in-call mouth still even when that idle design is animated.
const idleBoard=initialBoardForState('idle',true);
const {animation:idleMouthAnimation,...closedMouth}=idleBoard.objects.find(item=>item.id==='mouth');
// A display without a registered voice control needs no wake instructions.
const presentationBoard={...idleBoard,objects:idleBoard.objects.filter(item=>FACE_ONLY_IDS.has(item.id)||item.id==='brand').map(item=>item.id==='mouth'?closedMouth:item)};
const hasVoiceControl=()=>overlayReady&&overlay.buttons.some(button=>button.icon==='microphone'||button.id==='microphone');
const listeningBoard={...callBoard,objects:callBoard.objects.map(item=>item.id==='mouth'?closedMouth:item)};
const isListeningCall=({buttons,avatar})=>!avatar&&buttons.some(button=>button.id==='microphone'&&button.label==='×');
async function drawInitial(state){
  const generation=++paintGeneration;
  cancelAnimationFrame(animationFrame);
  // Connected means a screen event arrived on the EventSource; before
  // that, or after an error, show the face only (no wording or arrows).
  // Filtering here also covers faceboard-ui versions without the
  // connected argument.
  const selected=online&&state==='speaking'&&isListeningCall(overlay)?listeningBoard:initialBoardForState(state,online);
  const board=online&&state!=='speaking'&&!hasVoiceControl()?presentationBoard:
    online||state!=='idle'?selected:{...selected,objects:selected.objects.filter(object=>FACE_ONLY_IDS.has(object.id))};
  const themed=isDark()?darkBoard(board):board;
  if(!preparedInitial.has(themed))preparedInitial.set(themed,await prepareBoard(themed));
  if(generation!==paintGeneration)return;
  const scene=preparedInitial.get(themed);
  paintScene(scene,isDark()?{...INITIAL_STYLE,background:'#101214'}:INITIAL_STYLE,scene.board.objects.some(item=>item.animation),generation);
}
async function draw(board){
  const generation=++paintGeneration;
  cancelAnimationFrame(animationFrame);
  const scene=await prepareUserBoard(board);
  if(generation!==paintGeneration)return;
  paintScene(scene,USER_STYLE,false,generation);
}
function disableButtons() {
  for(const b of buttonsEl.querySelectorAll('button')) b.disabled=!online||inFlight||Boolean(current?.pressed);
}
// Present streamed, cumulative captions as short, discrete phrases.
function recentPhrase(text){
  let phrase=(text.trim().match(/[^。！？!?\n]+[。！？!?]*|[。！？!?]+/gu)?.at(-1)??'').trim();
  // A verbatim repeat (わかりわかり) is one phrase, not two.
  const half=phrase.length/2;
  if(Number.isInteger(half)&&half>0&&phrase.slice(0,half)===phrase.slice(half))phrase=phrase.slice(0,half);
  const chars=Array.from(phrase);
  return chars.slice(Math.max(0,Math.ceil(chars.length/24)-1)*24).join('');
}
const LIVE_CAPTION_TIMEOUT_MS=5000;
let lastLiveCaption=null,captionTimer,captionExpired=false;
let notice='',noticeTimer,connectionEpoch=0;
function clearNotice(){
  clearTimeout(noticeTimer);
  notice='';
  renderCaption();
}
function showNotice({text,expiresAt}){
  clearTimeout(noticeTimer);
  const remaining=expiresAt-Date.now();
  notice=remaining>0?text:'';
  if(remaining>0)noticeTimer=setTimeout(clearNotice,remaining);
  renderCaption();
}
function renderCaption(){
  const raw=overlay.caption;
  // Only fresh transcript text extends the display time. Avatar,
  // control and status refreshes must not revive expired captions.
  if(raw!==lastLiveCaption){
    clearTimeout(captionTimer);
    lastLiveCaption=raw;
    captionExpired=false;
    if(raw)captionTimer=setTimeout(()=>{
      captionExpired=true;
      renderCaption();
    },LIVE_CAPTION_TIMEOUT_MS);
  }
  const live=String(raw!==null);
  const text=connection.textContent||notice||(raw===null?screenCaption:captionExpired?'':recentPhrase(raw));
  // The hidden status region announces connection changes once; avoid duplicate announcements.
  captionEl.ariaLive=connection.textContent?'off':'polite';
  // Rewriting the same caption on every overlay/status event made
  // it blink and sway (ピロピロ); touch the DOM only on change.
  if(captionEl.dataset.live!==live)captionEl.dataset.live=live;
  if(captionEl.textContent!==text)captionEl.textContent=text;
}
function setConnection(text){connection.textContent=text;renderCaption();}
function renderStatus(face,caption) {
  currentFaceState=face.state;stateEl.textContent=face.state;screenCaption=caption;renderCaption();
}
async function drawMini(board){
  const generation=++miniGeneration;
  cancelAnimationFrame(miniFrame);repaintMini=()=>{};
  miniCanvas.hidden=board===null;
  if(board===null)return;
  const scene=await prepareBoard(board);
  if(generation!==miniGeneration)return;
  const started=performance.now(),animate=scene.board.objects.some(item=>item.animation);
  const paint=now=>{
    if(generation!==miniGeneration)return;
    const moving=animate&&!reducedMotion();
    renderBoard(miniCanvas,scene,{width:miniCanvas.clientWidth||scene.dimensions.width,height:miniCanvas.clientHeight||scene.dimensions.height,elapsedMs:moving?Math.max(0,now-started):0,style:{...INITIAL_STYLE,background:'transparent'}});
    if(moving)miniFrame=requestAnimationFrame(paint);
  };
  repaintMini=()=>{cancelAnimationFrame(miniFrame);paint(performance.now());};
  paint(started);
}
function disableControls(){
  for(const b of controlsEl.querySelectorAll('button')) b.disabled=!online||!overlayReady||overlayInFlight||!overlay.buttons.find(item=>item.id===b.dataset.controlId).enabled;
}
function applyOverlay(next) {
  const changed=overlay.revision!==next.revision;
  const avatar=next.avatar??null;
  const avatarChanged=JSON.stringify(overlay.avatar)!==JSON.stringify(avatar);
  overlay={...next,avatar};overlayReady=true;renderCaption();if(current&&!current.screen.board)drawInitial(currentFaceState);
  if(avatarChanged)drawMini(avatar);
  if(changed){
    controlsEl.replaceChildren();
    for(const item of overlay.buttons){
      const b=document.createElement('button');b.type='button';b.dataset.controlId=item.id;
      if(item.icon==='microphone'){
        b.dataset.icon=item.icon;b.ariaLabel=item.label;
      }else{
        b.textContent=item.label;
        // The in-call × button (faceboard-muse) is a text label,
        // because the overlay schema only knows the microphone
        // icon; mark it so it can be drawn as large as the mic.
        if(item.label==='×')b.dataset.icon='close';
      }
      b.addEventListener('click',()=>pressControl(item.id,next.revision));controlsEl.append(b);
    }
  }
  disableControls();
}
async function pressControl(id,revision){
  if(!online||!overlayReady||overlayInFlight||overlay.revision!==revision||!overlay.buttons.some(item=>item.id===id&&item.enabled))return;
  const epoch=connectionEpoch;
  overlayInFlight=true;disableControls();
  try{
    const response=await fetch('/overlay/press',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify({id,revision})});
    if(!response.ok)throw Error('操作できませんでした');
    if(overlay.revision===revision)overlay.buttons=overlay.buttons.map(item=>item.id===id?{...item,enabled:false}:item);
    if(connection.textContent==='操作を確認できません。再接続をお待ちください。')setConnection('');
  }catch{if(online&&epoch===connectionEpoch)setConnection('操作を確認できません。再接続をお待ちください。');}
  finally{overlayInFlight=false;disableControls();}
}
function apply(snapshot){
  current=snapshot;inFlight=false;
  const s=snapshot.screen;
  screenEl.dataset.layout=s.layout;screenEl.dataset.hasButtons=String(s.buttons.length>0);
  renderStatus(s.face,s.caption);
  if(s.board)draw(s.board);else drawInitial(s.face.state);
  buttonsEl.replaceChildren();
  for(const item of s.buttons){
    const b=document.createElement('button');b.textContent=item.label;b.type='button';b.dataset.buttonId=item.id;
    b.addEventListener('click',()=>press(item.id,s.id,snapshot.revision));buttonsEl.append(b);
  }
  disableButtons();
}
async function press(buttonId,screenId,revision){
  if(!online||inFlight||current?.pressed||current?.revision!==revision)return;
  const epoch=connectionEpoch;
  inFlight=true;disableButtons();
  try{
    const response=await fetch('/press',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify({buttonId,screenId,revision})});
    if(!response.ok)throw Error('回答できませんでした');
    if(current?.revision===revision)current.pressed={screenId,buttonId};
    if(connection.textContent==='回答を確認できません。再接続をお待ちください。')setConnection('');
  }catch{if(online&&epoch===connectionEpoch)setConnection('回答を確認できません。再接続をお待ちください。');}
  finally{inFlight=false;disableButtons();}
}
// Draw the initial board before connecting to the server.
document.addEventListener('faceboard-theme',()=>{if(current&&!current.screen.board)drawInitial(currentFaceState);});
drawInitial('idle');
renderCaption();
globalThis.addEventListener('resize',()=>{repaint();repaintMini();});
const events=new EventSource('/events');
let serverInstance=null;
events.addEventListener('screen',event=>{
  // A reconnect to the same server preserves the DOM. A new server may
  // serve different HTML/JS: refresh once, after it is reachable.
  if(serverInstance!==null&&event.lastEventId!==serverInstance){events.close();globalThis.location.reload();return;}
  serverInstance=event.lastEventId;
  online=true;delete connection.dataset.disconnected;connection.textContent='';apply(JSON.parse(event.data));disableControls();
});
events.addEventListener('notice',event=>showNotice(JSON.parse(event.data)));
events.addEventListener('overlay',event=>applyOverlay(JSON.parse(event.data)));
events.addEventListener('status',event=>{const value=JSON.parse(event.data);if(current?.revision===value.revision){renderStatus(value.face,value.caption);if(!current.screen.board)drawInitial(value.face.state);}});
events.addEventListener('pressed',event=>{const value=JSON.parse(event.data);if(current?.revision===value.revision){current.pressed=value.pressed;disableButtons();}});
events.onerror=()=>{connectionEpoch++;online=false;overlayReady=false;connection.dataset.disconnected='true';connection.textContent='接続が切れました。再接続中…';clearNotice();disableButtons();disableControls();drawInitial(currentFaceState);};
