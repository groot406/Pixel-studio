/** Bounded reads and sparse writes against the editor's current indexed pixel buffers. */
import { writeCelPixels } from '../../domain/artwork.js';
import { getLayerPixels } from '../../domain/project.js';
import { decodeRun, encodeRun } from '../../formats/pxa-v2.js';
import { allowedTargets, selectionRect } from '../ai/patch-engine.js';

export const TILE_SIZE = 64;

/** An optional exact mask alongside the rectangular bounds. Do not copy a large wand mask into a prompt. */
function maskBits(project, selection) {
  if (!selection?.mask) return null;
  const bits = new Uint8Array(project.width * project.height);
  for (const index of selection.mask) bits[index] = 1;
  return bits;
}

export function readPixels(project, frame, layer, area, selection) {
  const rect = selectionRect(project, area);
  if (rect.width > TILE_SIZE || rect.height > TILE_SIZE) throw new Error(`Read up to ${TILE_SIZE} × ${TILE_SIZE} pixels per request.`);
  const pixels = getLayerPixels(frame, layer);
  const rows = data => Array.from({ length: rect.height }, (_, row) => {
    const start = (rect.y + row) * project.width + rect.x;
    return encodeRun(data.slice(start, start + rect.width));
  });
  const mask = maskBits(project, selection);
  return { frame: frame.id, layer, ...rect, rows: rows(pixels), ...(mask ? { selectedMask: rows(mask) } : {}) };
}

/** Check every span before changing anything. Retained artwork receives local overrides, never a shared-part edit. */
export function paintPixels(ctx, { frame, layer, spans }) {
  const p = ctx.project(), v = ctx.view(), selection = ctx.selection?.();
  if (frame !== v.frameId || layer !== v.layerId) throw new Error('Use the active frame and layer IDs.');
  const animationIndex = p.animations.findIndex(a => a.id === v.animationId);
  const animation = p.animations[animationIndex];
  const frameIndex = animation.frames.findIndex(f => f.id === frame);
  const layerIndex = p.layers.findIndex(l => l.id === layer);
  allowedTargets(p, { scope: 'frame', animationIndex, frameIndex, layerIndex });
  if (!p.layers[layerIndex].visible) throw new Error('Cannot paint a hidden layer.');
  if (!Array.isArray(spans) || !spans.length || spans.length > 256) throw new Error('Provide 1–256 pixel spans.');
  const rect = selection ? selectionRect(p, selection.rect) : { x: 0, y: 0, width: p.width, height: p.height };
  const target = animation.frames[frameIndex], cel = target.cels.find(c => c.layerId === layer);
  const mask = maskBits(p, selection), changes = new Map();
  for (const { x, y, pixels } of spans) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height) {
      throw new Error('Each span must start inside the canvas and any pixel selection.');
    }
    const values = decodeRun(pixels, rect.x + rect.width - x);
    for (const [offset, color] of values.entries()) {
      const index = y * p.width + x + offset;
      if (mask && !mask[index]) throw new Error('A span extends outside the selected pixels.');
      if (color >= p.palette.length) throw new Error(`No palette index ${color}.`);
      if (v.lockAlpha && (color < 0) !== (cel.pixels[index] < 0)) throw new Error('Transparency is locked. Only recolour opaque pixels.');
      changes.set(index, color);
      if (changes.size > TILE_SIZE ** 2) throw new Error(`Paint at most ${TILE_SIZE ** 2} pixels at once.`);
    }
  }
  const pixels = cel.pixels.slice();
  let count = 0;
  for (const [index, color] of changes) if (pixels[index] !== color) { pixels[index] = color; count++; }
  if (!count) throw new Error('No pixels would change.');
  const edited = { ...cel };
  if (cel.source) writeCelPixels(edited, pixels, p.width);
  else edited.pixels = pixels;
  const updatedFrame = { ...target, cels: target.cels.map(c => c === cel ? edited : c) };
  const updatedAnimation = { ...animation, frames: animation.frames.map(f => f === target ? updatedFrame : f) };
  ctx.commit({ ...p, animations: p.animations.map(a => a === animation ? updatedAnimation : a) }, 'Assistant pixel edit');
  return `Painted ${count} pixel(s) on layer ${layer} in frame ${frame}.`;
}
