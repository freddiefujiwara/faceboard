import test from 'node:test';
import assert from 'node:assert/strict';
import {idleBoard,speakingBoard,initialBoardForState} from '../public/initial-boards.js';
import {validateBoard} from '../public/vendor/board-json/index.mjs';

test('04A1 confirmed idle/speaking boards are valid schema 2 designs',()=>{
  for(const [board,count,state,headline] of [
    [idleBoard,15,'待機中','何でもお聞きください'],
    [speakingBoard,20,'発話中','お話ししています'],
  ]){
    const canonical=validateBoard(board);
    assert.equal(canonical.schema,2);
    assert.equal(canonical.orientation,'landscape');
    assert.equal(canonical.objects.length,count);
    assert.equal(new Set(canonical.objects.map(o=>o.id)).size,count);
    assert.equal(canonical.objects.find(o=>o.id==='state').text,state);
    assert.equal(canonical.objects.find(o=>o.id==='headline').text,headline);
    assert.equal(canonical.objects.find(o=>o.id==='background').color,'#E4EBEF');
    assert.ok(canonical.objects.find(o=>o.id==='left-eye').animation);
    assert.ok(canonical.objects.find(o=>o.id==='right-eye').animation);
  }
  assert.equal(speakingBoard.objects.filter(o=>o.id.startsWith('voice-')).length,5);
  assert.ok(speakingBoard.objects.find(o=>o.id==='mouth').animation);
});

test('state selects speaking board only while speaking',()=>{
  assert.equal(initialBoardForState('speaking'),speakingBoard);
  for(const state of ['idle','listening','thinking'])assert.equal(initialBoardForState(state),idleBoard);
});
