import {boardDimensions} from './vendor/board-json/index.mjs';

const KNOWN_TYPES = new Set(['rect', 'text', 'line', 'image']);

function loadImage(src) {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/**
 * Adapt a server-normalized Board JSON v1 document to a prepared scene for
 * the common renderer, without changing Faceboard's documented protocol:
 * unknown object types are ignored, a missing color stays #111111 (not the
 * upstream default), missing text stays empty, an image that fails to
 * decode is skipped, and inline images keep Faceboard's 2,000,000-character
 * limit. The upstream validator caps images at 120,000 characters, so the
 * already-validated board is adapted here instead of re-validated; drawing
 * itself is entirely the common renderer's.
 */
export async function prepareUserBoard(board, load = loadImage) {
  const objects = board.objects
    .filter(object => KNOWN_TYPES.has(object.type))
    .map(object => ({...object, color: object.color ?? '#111111', text: object.text ?? ''}));
  const sources = [...new Set(objects.filter(object => object.type === 'image').map(object => object.src))];
  const loaded = new Map(await Promise.all(sources.map(async src => [src, await load(src)])));
  const drawable = objects.filter(object => object.type !== 'image' || loaded.get(object.src));
  const images = new Map([...loaded].filter(([, image]) => image));
  return {board: {...board, objects: drawable}, dimensions: boardDimensions(board), images};
}
