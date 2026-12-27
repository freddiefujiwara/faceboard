import {prepareBoard,renderBoard} from './vendor/board-json/index.mjs';
import {initialBoardForState} from './initial-boards.js';
const screenEl=document.querySelector('#screen');
const faceEl=document.querySelector('#face');
const stateEl=document.querySelector('#face-state');
const captionEl=document.querySelector('#caption');
const contentEl=document.querySelector('#content');
const buttonsEl=document.querySelector('#buttons');
const canvas=document.querySelector('#board');
const connection=document.querySelector('#connection');
const ctx=canvas.getContext('2d');
let current, paintGeneration=0, online=false, inFlight=false, animationFrame=0;
const preparedInitial=new Map();
const reducedMotion=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true;
async function drawInitial(state){
  const generation=++paintGeneration;
  cancelAnimationFrame(animationFrame);
  const board=initialBoardForState(state);
  if(!preparedInitial.has(board))preparedInitial.set(board,await prepareBoard(board));
  if(generation!==paintGeneration)return;
  const scene=preparedInitial.get(board);
  const started=performance.now();
  const paint=now=>{
    if(generation!==paintGeneration)return;
    renderBoard(canvas,scene,{width:canvas.clientWidth,height:canvas.clientHeight,elapsedMs:reducedMotion()?0:Math.max(0,now-started),style:{background:'#E4EBEF',rectRadius:0,fontFamily:'system-ui, sans-serif',fontWeight:600}});
    if(!reducedMotion())animationFrame=requestAnimationFrame(paint);
  };
  paint(started);
}
function disableButtons() {
  for(const b of buttonsEl.querySelectorAll('button')) b.disabled=!online||inFlight||Boolean(current?.pressed);
}
function renderStatus(face,caption) {
  faceEl.dataset.state=face.state;faceEl.dataset.expression=face.expression;
  stateEl.textContent=face.state;captionEl.textContent=caption;
}
function wrapText(text,maxWidth){
  const lines=[];
  for(const paragraph of text.split('\n')){
    let line='';
    for(const char of paragraph.match(/.[、。！？」』）】]*/gu)??[]){
      if(line && ctx.measureText(line+char).width>maxWidth){lines.push(line);line=char;}
      else line+=char;
    }
    lines.push(line);
  }
  return lines;
}
function drawText(o){
  const width=Math.min(o.w,canvas.width-o.x);
  const height=canvas.height-o.y;
  if(width<=0||height<=0)return;
  ctx.save();ctx.beginPath();ctx.rect(o.x,o.y,width,height);ctx.clip();
  ctx.font=o.h+'px system-ui, sans-serif';ctx.textBaseline='top';
  const spacing=o.h*1.25;
  wrapText(o.text??'',width).slice(0,Math.max(0,Math.floor((height-o.h)/spacing)+1))
    .forEach((line,index)=>ctx.fillText(line,o.x,o.y+index*spacing,width));
  ctx.restore();
}
async function draw(board){
  const generation=++paintGeneration;
  const images=await Promise.all(board.objects.map(o=>o.type==='image'?new Promise(resolve=>{
    const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>resolve(null);img.src=o.src;
  }):null));
  if(generation!==paintGeneration)return;
  [canvas.width,canvas.height]=board.orientation==='portrait'?[675,1200]:[1200,675];
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
  board.objects.forEach((o,i)=>{
    ctx.fillStyle=ctx.strokeStyle=o.color??'#111111';
    if(o.type==='rect')ctx.fillRect(o.x,o.y,o.w,o.h);
    else if(o.type==='line'){ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(o.x,o.y);ctx.lineTo(o.x+o.w,o.y+o.h);ctx.stroke();}
    else if(o.type==='text')drawText(o);
    else if(o.type==='image'&&images[i])ctx.drawImage(images[i],o.x,o.y,o.w,o.h);
  });
}
function apply(snapshot){
  current=snapshot;inFlight=false;
  const s=snapshot.screen;
  screenEl.dataset.layout=s.layout;screenEl.dataset.hasButtons=String(s.buttons.length>0);
  const initial=!s.board;
  contentEl.hidden=s.layout==='face'&&!initial;
  faceEl.classList.toggle('visually-hidden',initial);
  renderStatus(s.face,s.caption);
  if(initial)drawInitial(s.face.state);else{cancelAnimationFrame(animationFrame);draw(s.board);}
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
const events=new EventSource('/events');
events.addEventListener('screen',event=>{online=true;delete connection.dataset.disconnected;connection.textContent='';apply(JSON.parse(event.data));});
events.addEventListener('status',event=>{const value=JSON.parse(event.data);if(current?.revision===value.revision){renderStatus(value.face,value.caption);if(!current.screen.board)drawInitial(value.face.state);}});
events.addEventListener('pressed',event=>{const value=JSON.parse(event.data);if(current?.revision===value.revision){current.pressed=value.pressed;disableButtons();}});
events.onerror=()=>{online=false;connection.dataset.disconnected='true';connection.textContent='接続が切れました。再接続中…';disableButtons();};
