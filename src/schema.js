import { randomUUID } from 'node:crypto';
import {validateBoard} from 'board-json';

export const MAX_BYTES = 6_200_000;
const layouts = ['face', 'content', 'split'];
const states = ['idle', 'listening', 'thinking', 'speaking'];
const idPattern = /^[A-Za-z0-9_-]{1,40}$/;
const imagePattern = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function string(value, max, name) {
  requireValue(typeof value === 'string' && value.length <= max, name + ' must be a string of at most ' + max + ' characters');
  return value;
}
function id(value, name) {
  requireValue(typeof value === 'string' && idPattern.test(value), name + ' has an invalid ID');
  return value;
}
function unique(list, name) {
  requireValue(new Set(list.map(item => item.id)).size === list.length, name + ' must have unique IDs');
  return list;
}
function choice(value, choices, name) {
  requireValue(choices.includes(value), name + ' is invalid');
  return value;
}
export function normalizeBoard(value) {
  requireValue(object(value) && value.schema === 1 && value.demo === true, 'Board JSON v1 requires schema:1 and demo:true');
  requireValue(Array.isArray(value.objects) && value.objects.length <= 50, 'Board objects must be an array of at most 50');
  const orientation = choice(value.orientation ?? 'landscape', ['landscape', 'portrait'], 'orientation');
  const objects = value.objects.map((entry) => {
    requireValue(object(entry), 'Board entry must be an object');
    const result = {id: id(entry.id, 'object'), type: string(entry.type, 40, 'object type')};
    for (const key of ['x','y','w','h']) {
      const n = entry[key];
      requireValue(Number.isFinite(n) && n <= 1800 && (key === 'x' || key === 'y' ? n >= 0 : n > 0), 'Invalid object ' + key);
      result[key] = n;
    }
    if (!['rect','text','line','image'].includes(result.type)) return result;
    if (entry.color !== undefined) {
      requireValue(typeof entry.color === 'string' && /^#[0-9a-f]{6}$/i.test(entry.color), 'Invalid object color');
      result.color = entry.color;
    }
    if (entry.text !== undefined) result.text = string(entry.text, 200, 'object text');
    if (result.type === 'image') {
      requireValue(typeof entry.src === 'string' && entry.src.length <= 2_000_000 && imagePattern.test(entry.src), 'Image requires a PNG/JPEG/WebP data URL');
      result.src = entry.src;
    }
    return result;
  });
  return {schema: 1, demo: true, orientation, objects: unique(objects, 'Board objects')};
}
export function normalizeScreen(value) {
  requireValue(object(value), 'Screen must be an object');
  if (value.schema === 1) value = {faceboard: 1, board: value, layout: 'content'};
  requireValue(value.faceboard === 1, 'Screen requires faceboard:1 or a Board JSON v1 object');
  const layout = choice(value.layout ?? (value.board ? 'content' : 'face'), layouts, 'layout');
  const board = value.board == null ? null : normalizeBoard(value.board);
  requireValue(layout === 'face' || board !== null, 'Content and split layouts require a board');
  const face = value.face ?? {};
  requireValue(object(face), 'face must be an object');
  const buttons = value.buttons ?? [];
  requireValue(Array.isArray(buttons) && buttons.length <= 6, 'At most six buttons are allowed');
  return {
    faceboard: 1,
    id: id(value.id ?? randomUUID(), 'screen'),
    layout, board,
    face: {expression: choice(face.expression ?? 'normal', ['normal','happy','sad'], 'expression'), state: choice(face.state ?? 'idle', states, 'state')},
    caption: string(value.caption ?? '', 2000, 'caption'),
    buttons: unique(buttons.map(button => {
      requireValue(object(button), 'Button must be an object');
      const label = string(button.label, 120, 'button label');
      requireValue(label.trim().length > 0, 'Button label cannot be empty');
      return {id: id(button.id, 'button'), label};
    }), 'Buttons'),
  };
}
export function idleScreen() { return normalizeScreen({faceboard: 1, layout: 'face'}); }
export function updateStatus(screen, patch) {
  requireValue(object(patch) && Object.keys(patch).every(key => ['id','face','caption'].includes(key)), 'Invalid status patch');
  requireValue(patch.id === screen.id, 'Status refers to an inactive screen');
  requireValue(patch.face === undefined || object(patch.face), 'face must be an object');
  const face = {...screen.face, ...patch.face};
  return {...screen, face: {
    expression: choice(face.expression, ['normal','happy','sad'], 'expression'),
    state: choice(face.state, states, 'state'),
  }, caption: string(patch.caption ?? screen.caption, 2000, 'caption')};
}

export function normalizeOverlayPatch(patch) {
  requireValue(object(patch) && Object.keys(patch).every(key=>['caption','buttons','avatar'].includes(key)), 'Invalid overlay patch');
  const result={};
  if (Object.hasOwn(patch,'caption')) result.caption=patch.caption===null?null:string(patch.caption,2000,'caption');
  if (Object.hasOwn(patch,'avatar')) result.avatar=patch.avatar===null?null:validateBoard(patch.avatar);
  if (Object.hasOwn(patch,'buttons')) {
    requireValue(Array.isArray(patch.buttons) && patch.buttons.length<=6,'At most six overlay buttons are allowed');
    result.buttons=unique(patch.buttons.map(button=>{
      requireValue(object(button) && Object.keys(button).every(key=>['id','label','enabled','icon'].includes(key)), 'Invalid overlay button');
      const label=string(button.label,120,'button label');
      requireValue(label.trim().length>0,'Button label cannot be empty');
      requireValue(typeof button.enabled==='boolean','Button enabled must be boolean');
      const normalized={id:id(button.id,'button'),label,enabled:button.enabled};
      if(Object.hasOwn(button,'icon'))normalized.icon=choice(button.icon,['microphone'],'overlay icon');
      return normalized;
    }),'Overlay buttons');
  }
  return result;
}

// A notice is plain, short display text, independent of screen and overlay state.
export function normalizeNotice(value) {
  requireValue(object(value) && Object.keys(value).length===1 && Object.hasOwn(value,'text'),'Invalid notice');
  const text=string(value.text,120,'notice text').trim();
  requireValue(text.length>0,'Notice text cannot be empty');
  return text;
}
