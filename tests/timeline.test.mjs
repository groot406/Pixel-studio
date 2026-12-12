import test from 'node:test';
import assert from 'node:assert/strict';
import { blankProject, compositeFrame, resizePixels } from '../src/domain/project.js';
import { celObjects } from '../src/domain/objects.js';
import { renderParts } from '../src/domain/artwork.js';
import { frameThumbnail, objectThumbnail, pixelThumbnail } from '../src/editor/thumbnails.js';

test('group thumbnails retain the whole canvas independent of visibility or outlines', () => {
  const project = blankProject('Object', 192, 96);
  project.outline = { style: 'single', color: 2, mode: 'outside', thickness: 1 };
  project.layers[0].visible = false;
  const pixels = project.animations[0].frames[0].cels[0].pixels;
  pixels[2 * 192 + 2] = 4;
  const thumbnail = pixelThumbnail(project, pixels, 48);
  assert.deepEqual([thumbnail.width, thumbnail.height], [48, 24]);
  assert.deepEqual(thumbnail.pixels.slice(0, 2), [4, -1]);
});

test('an object preview crops transparent part padding and keeps its pose and canvas clipping', () => {
  const project = { width: 2048, height: 2048 };
  const images = renderParts([{ id: 'flower', width: 5, height: 4, ops: [
    { type: 'span', x: 1, y: 1, values: [1, 2, 3] },
    { type: 'span', x: 1, y: 2, values: [4, 5, 6] },
  ] }]);
  const op = { type: 'use', id: 'petals', partId: 'flower', x: 1910, y: 1427, transform: 'R90' };
  const cel = { source: { ops: [op], overrides: [] } };
  const preview = () => objectThumbnail(project, cel, celObjects(cel)[0], 48, images);
  assert.deepEqual(preview(), { width: 2, height: 3, pixels: [4, 1, 5, 2, 6, 3] });
  op.x = -2;
  assert.deepEqual(preview(), { width: 1, height: 3, pixels: [1, 2, 3] });
  op.x = -10;
  assert.deepEqual(preview(), { width: 1, height: 1, pixels: [-1] });
  op.x = 0;
  op.visible = false;
  assert.deepEqual(preview(), { width: 1, height: 1, pixels: [-1] });
});

test('pixel rows sample the cropped pixels, preserving index zero, internal gaps and empty cels', () => {
  const project = blankProject('Sparse', 208, 112);
  const cel = project.animations[0].frames[0].cels[0];
  const preview = size => objectThumbnail(project, cel, celObjects(cel)[0], size);
  assert.deepEqual(preview(48), { width: 1, height: 1, pixels: [-1] });
  const i = 109 * project.width + 201;
  cel.pixels.splice(i, 6, 0, 2, 3, 4, 5, 6);
  cel.pixels[i + 2 * project.width + 1] = 7;
  const crop = [0, 2, 3, 4, 5, 6, -1, -1, -1, -1, -1, -1, -1, 7, -1, -1, -1, -1];
  assert.deepEqual(preview(48), { width: 6, height: 3, pixels: crop });
  assert.deepEqual(preview(3), { width: 3, height: 2, pixels: resizePixels(crop, 6, 3, 3, 2, 'scale') });
});

test('local edits, paint and adjacent instances stay isolated in the preview', () => {
  const project = blankProject('Mixed', 64, 32);
  const cel = project.animations[0].frames[0].cels[0];
  cel.source = { ops: [
    { type: 'span', x: 10, y: 20, values: [3, 1] },
    { type: 'use', id: 'aside', partId: 'flower', x: 0, y: 0, transform: 'N' },
  ], overrides: [{ type: 'span', x: 10, y: 20, values: [-1, 7] }] };
  const [paint, , overrides] = celObjects(cel);
  assert.deepEqual(objectThumbnail(project, cel, paint, 48), { width: 2, height: 1, pixels: [3, 1] });
  assert.deepEqual(objectThumbnail(project, cel, overrides, 48), { width: 1, height: 1, pixels: [7] });
});

test('a large raster thumbnail only reads the target samples, even at the canvas limit', () => {
  const project = blankProject('Large', 2048, 2048), frame = project.animations[0].frames[0];
  const cel = frame.cels[0];
  cel.pixels[16 * 2048 + 16] = 4;
  let reads = 0;
  cel.pixels = new Proxy(cel.pixels, {
    get(pixels, key) { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return pixels[key]; },
  });
  const thumbnail = frameThumbnail(project, frame, 64);
  assert.equal(thumbnail.pixels.length, 64 * 64);
  assert.equal(thumbnail.pixels[0], 4);
  assert.ok(reads <= 64 * 64);
});

test('thumbnails match the visible composite, including hidden layers, layer order and source-sized outlines', () => {
  const project = blankProject('Wide', 128, 48), animation = project.animations[0], frame = animation.frames[0];
  const base = project.layers[0].id;
  project.layers.push({ id: 'foreground', visible: true }, { id: 'hidden', visible: false });
  frame.cels.push({ layerId: 'foreground', pixels: Array(128 * 48).fill(-1) }, { layerId: 'hidden', pixels: Array(128 * 48).fill(3) });
  frame.cels[0].pixels[129] = 1;
  frame.cels[1].pixels.fill(2, 129, 131);
  frame.layerOrder = ['foreground', base, 'hidden'];
  for (const outline of [undefined, { style: 'single', color: 7, mode: 'outside', thickness: 1 }]) {
    project.outline = outline;
    for (const size of [64, 24]) {
      const { pixels, width, height } = frameThumbnail(project, frame, size);
      assert.deepEqual([width, height], [size, size * 3 / 8]);
      assert.deepEqual(pixels, resizePixels(compositeFrame(project, frame), 128, 48, width, height, 'scale'));
      if (size === 64) assert.deepEqual(pixels.slice(0, 2), [1, outline ? 7 : -1]);
    }
  }
});

test('small frames are not upscaled and thin frames keep at least one pixel on each axis', () => {
  const small = blankProject('Small', 8, 12), smallFrame = small.animations[0].frames[0];
  assert.deepEqual(frameThumbnail(small, smallFrame, 24), { width: 8, height: 12, pixels: smallFrame.cels[0].pixels });
  const tall = blankProject('Tall', 1, 200);
  const { width, height } = frameThumbnail(tall, tall.animations[0].frames[0], 24);
  assert.deepEqual([width, height], [1, 24]);
});
