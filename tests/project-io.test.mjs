import test from 'node:test';
import assert from 'node:assert/strict';
import { instancePixel, TRANSFORM_NAMES } from '../src/domain/geometry.js';
import { renderOperations, renderParts, writeCelPixels } from '../src/domain/artwork.js';
import { blankProject, commitProjectEdit, filterEmptyFrames, validateProject, validateProjectSource } from '../src/domain/project.js';
import { decodeAIProject, encodeAIProject } from '../src/formats/pxa.js';
import { decodeProjectBytes } from '../src/formats/project-file.js';
import { readProjectFile } from '../src/editor/project-reader.js';
import { memoryStore } from '../src/storage/workspace.js';

const example = `# A mixed document
PXA 2
SIZE 4 2
NAME "Blink"
PAL #102030 #405060
LAYER L "Front" 1 0
PART face 2 1
SPAN 0 0 01
ENDPART
ANIM A "Idle" 8
FRAME first 100 CLEAR
CEL L
USE eye face 0 0
OVERRIDE 0 0 .
FRAME hidden 140 FROM first
CEL L
INSTANCE eye "Left eye" 0 1
FRAME blank 100 CLEAR
FRAME last 200 CLEAR
CEL L RASTER
SPAN 1 0 1
END`;

test('opening a file preserves hidden source and intentional blanks, even when the file has no extension', async () => {
  const file = new File([example.replaceAll('\n', '\r\n')], 'Blink');
  const { project, format } = await decodeProjectBytes(await file.arrayBuffer());
  assert.equal(format, 'pxa');
  assert.deepEqual(await readProjectFile(file), project);
  const filtered = filterEmptyFrames(project);
  assert.deepEqual(filtered.project.animations[0].frames.map(f => f.id), ['first', 'hidden', 'last']);
  assert.equal(project.animations[0].frames.length, 4);
  assert.equal(filtered.skippedFrames, 1);
  await assert.rejects(readProjectFile(new File([example.replace('ENDPART', 'MISSING')], 'invalid.pxa')), /Line 9/);
  await assert.rejects(readProjectFile({ size: 26 * 1024 * 1024 }), /25 MB/);
});

test('paint commits agree with a fresh render, including erasures, previous overrides and edited parts', () => {
  const before = decodeAIProject(example), draft = structuredClone(before);
  const first = draft.animations[0].frames[0].cels[0];
  first.pixels[1] = -1;
  first.pixels[3] = 0;
  const painted = commitProjectEdit(before, draft);
  assert.deepEqual(painted, validateProject(painted));
  assert.deepEqual(painted.animations[0].frames[0].cels[0].pixels.slice(0, 4), [-1, -1, -1, 0]);
  first.pixels[3] = 1;
  assert.equal(painted.animations[0].frames[0].cels[0].pixels[3], 0);
  assert.deepEqual(before, decodeAIProject(example));
  for (const edit of [
    project => { project.parts[0].ops[0].values[1] = 0; },
    project => { project.animations[0].frames[0].cels[0].source.ops[0].x = 2; },
  ]) {
    const changed = structuredClone(before);
    edit(changed);
    assert.deepEqual(commitProjectEdit(before, changed), validateProject(changed));
  }
  const invalid = structuredClone(before);
  invalid.animations[0].frames[0].cels[0].pixels[0] = 9;
  assert.throws(() => commitProjectEdit(before, invalid), /color|palette/i);
});

test('saving retained source omits only derived buffers and restores an independent editable project', async () => {
  const original = decodeAIProject(example), project = structuredClone(original);
  const document = { id: 'tab', project, objectSelection: { layerId: 'L', key: 'eye' } };
  const first = project.animations[0].frames[0].cels[0];
  first.pixels.fill(1); // A stale render cache must not take precedence over the operations.
  const source = validateProjectSource(project);
  assert.equal('pixels' in source.animations[0].frames[0].cels[0], false);
  assert.deepEqual(validateProject(source), original);
  const store = memoryStore();
  await store.saveDocument(document);
  first.source.ops[0].partId = 'missing';
  await assert.rejects(store.saveDocument(document), /Unknown part/);
  const saved = await store.getDocument('tab');
  assert.deepEqual(saved.objectSelection, document.objectSelection);
  assert.deepEqual(saved.project, original);
  const edited = saved.project.animations[0].frames[0].cels[0], pixels = edited.pixels.slice();
  pixels[1] = -1;
  pixels[4] = 0;
  writeCelPixels(edited, pixels, project.width);
  assert.deepEqual(validateProject(saved.project).animations[0].frames[0].cels[0].pixels, pixels);
  assert.deepEqual((await store.getDocument('tab')).project, original);
});

test('grid rendering agrees with hit testing for every orientation, clipped edges, overdraw and transparent holes', () => {
  const images = renderParts([{ id: 'p', width: 3, height: 2, ops: [
    { type: 'span', x: 0, y: 0, values: [0, -1, 1] }, { type: 'span', x: 0, y: 1, values: [1, 2, 0] },
  ] }]);
  const base = { type: 'rect', x: 0, y: 0, width: 5, height: 4, color: 3 };
  for (const transform of TRANSFORM_NAMES) for (const x of [-3, -1, 1, 4]) for (const y of [-1, 1, 3]) {
    const op = { type: 'use', partId: 'p', transform, x, y };
    const expected = Array.from({ length: 20 }, (_, i) => {
      const color = instancePixel(op, images.get('p'), { x: i % 5, y: Math.floor(i / 5) });
      return color < 0 ? 3 : color;
    });
    assert.deepEqual(renderOperations([base, op], 5, 4, images), expected);
  }
});

test('wide, uncompressible legacy PXA rows round-trip within the reader line limit', () => {
  const project = blankProject('Wide', 2048, 2);
  const cel = project.animations[0].frames[0].cels[0];
  cel.pixels = cel.pixels.map((_, i) => i % 2);
  const text = encodeAIProject(project, { version: 1 });
  assert.ok(text.split('\n').every(line => line.length <= 2048));
  assert.deepEqual(decodeAIProject(text).animations[0].frames[0].cels[0].pixels, cel.pixels);
});
