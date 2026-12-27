import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareUserBoard} from '../public/board-adapter.js';

const object = (type, fields = {}) => ({id: type + Math.random(), type, x: 0, y: 0, w: 10, h: 10, ...fields});

test('user board adapter preserves Faceboard defaults and ignores unknown types', async () => {
  const board = {schema: 1, demo: true, orientation: 'portrait', objects: [
    object('rect', {id: 'card', color: '#F2F2F2'}),
    object('text', {id: 'title', text: '題'}),
    object('line', {id: 'rule'}),
    object('future', {id: 'future'}),
  ]};
  const scene = await prepareUserBoard(board, async () => { throw new Error('no image expected'); });
  assert.deepEqual(scene.dimensions, {width: 675, height: 1200});
  assert.deepEqual(scene.board.objects.map(item => [item.id, item.color, item.text]), [
    ['card', '#F2F2F2', ''],
    ['title', '#111111', '題'],
    ['rule', '#111111', ''],
  ]);
  assert.equal(scene.images.size, 0);
});

test('user board adapter keeps large images, dedupes loads and skips decode failures', async () => {
  const prefix = 'data:image/webp;base64,';
  const large = prefix + 'A'.repeat(2_000_000 - prefix.length);
  const broken = 'data:image/png;base64,BBBB';
  const board = {schema: 1, demo: true, orientation: 'landscape', objects: [
    object('image', {id: 'large', src: large}),
    object('image', {id: 'large-again', src: large}),
    object('image', {id: 'broken', src: broken}),
  ]};
  const loads = [];
  const scene = await prepareUserBoard(board, async src => {
    loads.push(src);
    return src === large ? {src} : null;
  });
  assert.deepEqual(loads, [large, broken]);
  assert.deepEqual(scene.dimensions, {width: 1200, height: 675});
  assert.deepEqual(scene.board.objects.map(item => item.id), ['large', 'large-again']);
  assert.deepEqual([...scene.images.keys()], [large]);
});
