import test from 'node:test';
import assert from 'node:assert/strict';
import {idleBoard,speakingBoard,initialBoardForState} from 'faceboard-ui';
import {validateBoard} from 'board-json';

test('04A1 confirmed idle/speaking boards are valid schema 2 designs',()=>{
  for(const [board,count] of [[idleBoard,19],[speakingBoard,16]]){
    const canonical=validateBoard(board);
    assert.equal(canonical.schema,2);
    assert.equal(canonical.orientation,'landscape');
    assert.equal(canonical.objects.length,count);
    assert.equal(new Set(canonical.objects.map(o=>o.id)).size,count);
    assert.equal(canonical.objects.find(o=>o.id==='background').color,'#E4EBEF');
    assert.equal(canonical.objects.some(o=>o.id==='state'),false);
  }
  const idle=validateBoard(idleBoard).objects;
  assert.equal(idle.find(o=>o.id==='headline').text,'音量ボタンかマイクボタンで起こしてください');
  assert.equal(idle.find(o=>o.id==='sleep-zzz').text,'Zzz');
  assert.equal(idle.find(o=>o.id==='left-eye').type,'polygon');
  assert.equal(idle.find(o=>o.id==='right-eye').type,'polygon');
  assert.ok(idle.find(o=>o.id==='mouth').animation);
  assert.ok(idle.find(o=>o.id==='sleep-open-mouth').animation);
  assert.equal(idle.filter(o=>o.type==='image').length,2);
  assert.ok(speakingBoard.objects.find(o=>o.id==='left-eye').animation);
  assert.ok(speakingBoard.objects.find(o=>o.id==='right-eye').animation);
  assert.equal(speakingBoard.objects.some(o=>o.id==='headline'),false);
  assert.equal(speakingBoard.objects.filter(o=>o.id.startsWith('voice-')).length,5);
  assert.ok(speakingBoard.objects.find(o=>o.id==='mouth').animation);
});

test('state selects speaking board only while speaking',()=>{
  assert.equal(initialBoardForState('speaking'),speakingBoard);
  for(const state of ['idle','listening','thinking'])assert.equal(initialBoardForState(state),idleBoard);
});
