import { instanceBox } from '../../domain/geometry.js';
import { findAnimation, findFrame, projectToPxa } from '../../domain/project-ops.js';
import { readPixels, TILE_SIZE } from './pixels.js';

const MAX_INLINE_PXA = 24_000;

/** Project and selection data can change during model calls and image encoding. Never apply replies to a newer target. */
export function guardRequest(ctx) {
  const project = ctx.project(), mask = ctx.selection?.()?.mask;
  const signature = () => JSON.stringify([ctx.revision?.(), ctx.view(), ctx.selection?.()?.rect]);
  const original = signature();
  return () => {
    if (ctx.project() !== project || ctx.selection?.()?.mask !== mask || signature() !== original) {
      throw new Error('The project or selection changed. Send your request again to use the current artwork.');
    }
  };
}

/** Estimate work from metadata before touching pixel buffers. The exact text limit is still checked for small projects. */
function inlinePxa(p, totalFrames) {
  let slots = p.width * p.height * p.layers.length * totalFrames;
  for (const part of p.parts || []) slots += part.width * part.height;
  if (slots > 65_536 || totalFrames > 128) return null;
  let operations = 0;
  for (const part of p.parts || []) operations += part.ops.length;
  for (const a of p.animations) for (const f of a.frames) for (const cel of f.cels) {
    if (cel.source) operations += cel.source.ops.length + cel.source.overrides.length;
  }
  if (operations > 1024) return null;
  // A valid editor project can exceed PXA's line, command or byte limits. The pixel window still works.
  try {
    const text = projectToPxa(p);
    return text.length <= MAX_INLINE_PXA ? text : null;
  } catch {
    return null;
  }
}

function centeredWindow(p, box) {
  const width = Math.min(p.width, TILE_SIZE), height = Math.min(p.height, TILE_SIZE);
  const bound = (x, size, edge) => Math.max(0, Math.min(edge - size, Math.floor(x - size / 2)));
  return {
    x: bound(box.x + box.width / 2, width, p.width),
    y: bound(box.y + box.height / 2, height, p.height),
    width, height,
  };
}

/** A bounded overview for the assistant. The editor already owns a normalized project, so no whole-project
 * validation or palette scan is needed to read the current cel or list animations. */
export function describeEditor(ctx) {
  const p = ctx.project(), v = ctx.view(), selection = ctx.selection?.();
  const anim = findAnimation(p, v.animationId), frame = findFrame(anim, v.frameId);
  const cel = frame.cels.find(c => c.layerId === v.layerId);
  const instance = v.selectedObject && cel.source?.ops.find(op => op.type === 'use' && op.id === v.selectedObject.key);
  const box = instance && instanceBox(instance, p.parts.find(part => part.id === instance.partId));
  const totalFrames = p.animations.reduce((sum, a) => sum + a.frames.length, 0);
  const summary = {
    name: p.name, width: p.width, height: p.height, palette: p.palette.map((c, i) => `${i}:${c}`),
    layers: p.layers, totalFrames, parts: p.parts?.length || 0, bones: p.bones?.length || 0, poses: p.poses?.length || 0,
    outline: p.outline || null, animationCount: p.animations.length,
    animations: p.animations.slice(0, 16).map(a => ({ id: a.id, name: a.name, fps: a.fps, frames: a.frames.length })),
  };
  const editor = {
    animation: anim.id, animationName: anim.name, frames: anim.frames.length, fps: anim.fps,
    frameIndex: anim.frames.indexOf(frame), frameId: frame.id, durationMs: frame.duration, kind: frame.kind,
    layer: v.layerId, colorIndex: v.color, tool: v.tool, lockAlpha: v.lockAlpha, selectedObject: v.selectedObject, instance,
    ...(selection ? { selection: selection.rect, masked: !!selection.mask } : {}),
  };
  const lines = [`PROJECT ${JSON.stringify(summary)}`, `EDITOR ${JSON.stringify(editor)}`];
  const pxa = inlinePxa(p, totalFrames);
  if (pxa) lines.push(`OPEN PROJECT AS PXA 2:\n${pxa}`);
  else lines.push('Focused context. Only the first 16 animations are listed. Use read_pxa for one frame or animation, or read_pixels for a different area. Never rebuild a whole animation from a partial view.');
  if (!pxa || selection?.mask) {
    const area = centeredWindow(p, selection?.rect || box || { x: 0, y: 0, width: p.width, height: p.height });
    lines.push(`ACTIVE LAYER PIXELS (PXA runs, top to bottom, selectedMask 1 = selected): ${JSON.stringify(readPixels(p, frame, v.layerId, area, selection))}`);
  }
  return lines.join('\n');
}
