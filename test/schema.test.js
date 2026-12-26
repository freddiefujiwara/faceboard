import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBoard,normalizeScreen,updateStatus} from '../src/schema.js';
const board={schema:1,demo:true,objects:[{id:'text',type:'text',x:0,y:1,w:100,h:20,text:'<img onerror=alert(1)>'}]};
test('Board JSON v1 is accepted unchanged except normalized defaults',()=>{
  assert.deepEqual(normalizeBoard(board),{...board,orientation:'landscape'});
  assert.equal(normalizeScreen(board).layout,'content');
});
test('portrait, unknown primitives, embedded images',()=>{
  const shape={id:'custom',type:'unknown',x:0,y:0,w:1,h:1};
  assert.deepEqual(normalizeBoard({...board,orientation:'portrait',objects:[shape]}).objects,[shape]);
  assert.throws(()=>normalizeBoard({...board,objects:[{...shape,type:'image',src:'https://example.com/image'}]}),/data URL/);
  assert.equal(normalizeBoard({...board,objects:[{...shape,type:'image',src:'data:image/png;base64,AAAA'}]}).objects[0].src,'data:image/png;base64,AAAA');
});
test('WebP data URLs are accepted up to 2,000,000 characters',()=>{
  const prefix='data:image/webp;base64,';
  const src=prefix+'A'.repeat(2_000_000-prefix.length);
  const image={id:'webp',type:'image',x:0,y:0,w:1,h:1,src};
  assert.equal(normalizeBoard({...board,objects:[image]}).objects[0].src,src);
  assert.throws(()=>normalizeBoard({...board,objects:[{...image,src:src+'A'}]}),/data URL/);
});
test('rejects malformed board, duplicate IDs, bounds and invalid layout',()=>{
  for(const item of [{...board,demo:false},{...board,orientation:'diagonal'}, {...board,objects:[board.objects[0],board.objects[0]]}, {...board,objects:[{...board.objects[0],w:0}]},{...board,objects:[{...board.objects[0],color:'red'}]}, {...board,objects:[{...board.objects[0],text:'a'.repeat(201)}]}]) assert.throws(()=>normalizeBoard(item));
  assert.throws(()=>normalizeScreen({faceboard:1,layout:'content'}));
});
test('controls are bounded and stripped of untrusted commands',()=>{
  const screen=normalizeScreen({faceboard:1,buttons:[{id:'yes',label:'はい',command:'arbitrary'}]});
  assert.deepEqual(screen.buttons,[{id:'yes',label:'はい'}]);
  assert.throws(()=>normalizeScreen({faceboard:1,buttons:Array(7).fill({id:'one',label:'one'})}));
  assert.throws(()=>normalizeScreen({faceboard:1,buttons:[{id:'one',label:'one'},{id:'one',label:'two'}]}));
});
test('status update does not change the drawing or controls',()=>{
  const s=normalizeScreen(board);
  const next=updateStatus(s,{id:s.id,face:{state:'speaking'},caption:'こんにちは'});
  assert.deepEqual(next.board,s.board);assert.deepEqual(next.buttons,s.buttons);
  assert.equal(next.face.state,'speaking');
  assert.throws(()=>updateStatus(s,{id:'stale'}));
  assert.throws(()=>updateStatus(s,{id:s.id,board}));
});
test('implicit content layout and explicit face status variations',()=>{
  const s=normalizeScreen({faceboard:1,board,face:{state:'thinking',expression:'sad'},caption:'x'});
  assert.equal(s.layout,'content');
  assert.equal(updateStatus(s,{id:s.id}).caption,'x');
  assert.throws(()=>updateStatus(s,{id:s.id,face:[]}));
});
