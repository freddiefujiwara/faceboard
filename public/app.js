import {prepareBoard,renderBoard} from './vendor/board-json/index.mjs';
import {prepareUserBoard} from './board-adapter.js';
import {initialBoardForState} from './initial-boards.js';
const screenEl=document.querySelector('#screen');
const faceEl=document.querySelector('#face');
const stateEl=document.querySelector('#face-state');
const captionEl=document.querySelector('#caption');
const contentEl=document.querySelector('#content');
const buttonsEl=document.querySelector('#buttons');
const canvas=document.querySelector('#board');
const connection=document.querySelector('#connection');
let current, paintGeneration=0, online=false, inFlight=false, animationFrame=0, repaint=()=>{};
const preparedInitial=new Map();
const reducedMotion=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
const INITIAL_STYLE={background:'#E4EBEF',rectRadius:0,fontFamily:'system-ui, sans-serif',fontWeight:600};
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
async function drawInitial(state){
  const generation=++paintGeneration;
  cancelAnimationFrame(animationFrame);
  const board=initialBoardForState(state);
  if(!preparedInitial.has(board))preparedInitial.set(board,await prepareBoard(board));
  if(generation!==paintGeneration)return;
  paintScene(preparedInitial.get(board),INITIAL_STYLE,true,generation);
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
function renderStatus(face,caption) {
  faceEl.dataset.state=face.state;faceEl.dataset.expression=face.expression;
  stateEl.textContent=face.state;captionEl.textContent=caption;
}
function apply(snapshot){
  current=snapshot;inFlight=false;
  const s=snapshot.screen;
  screenEl.dataset.layout=s.layout;screenEl.dataset.hasButtons=String(s.buttons.length>0);
  const initial=!s.board;
  contentEl.hidden=s.layout==='face'&&!initial;
  faceEl.classList.toggle('visually-hidden',initial);
  renderStatus(s.face,s.caption);
  if(initial)drawInitial(s.face.state);else draw(s.board);
  buttonsEl.replaceChildren();
  for(const item of s.buttons){
    const b=document.createElement('button');b.textContent=item.label;b.type='button';b.dataset.buttonId=item.id;
    b.addEventListener('click',()=>press(item.id,s.id,snapshot.revision));buttonsEl.append(b);
  }
  disableButtons();
}
async function press(buttonId,screenId,revision){
  if(!online||inFlight||current?.pressed||current?.revision!==revision)return;
  inFlight=true;disableButtons();
  try{
    const response=await fetch('/press',{method:'POST',headers:{'Content-Type':'application/json','X-Faceboard':'1'},body:JSON.stringify({buttonId,screenId,revision})});
    if(!response.ok)throw Error('回答できませんでした');
    if(current?.revision===revision)current.pressed={screenId,buttonId};
  }catch{connection.textContent='回答を確認できません。再接続をお待ちください。';}
  finally{inFlight=false;disableButtons();}
}
globalThis.addEventListener('resize',()=>repaint());
const events=new EventSource('/events');
events.addEventListener('screen',event=>{online=true;delete connection.dataset.disconnected;connection.textContent='';apply(JSON.parse(event.data));});
events.addEventListener('status',event=>{const value=JSON.parse(event.data);if(current?.revision===value.revision){renderStatus(value.face,value.caption);if(!current.screen.board)drawInitial(value.face.state);}});
events.addEventListener('pressed',event=>{const value=JSON.parse(event.data);if(current?.revision===value.revision){current.pressed=value.pressed;disableButtons();}});
events.onerror=()=>{online=false;connection.dataset.disconnected='true';connection.textContent='接続が切れました。再接続中…';disableButtons();};
