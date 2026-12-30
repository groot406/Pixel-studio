import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeAIProject, encodeAIProject } from '../src/formats/pxa.js';
import { validateProject, makeLayeredFrame } from '../src/domain/project.js';
import { commitRasterEdits } from '../src/domain/artwork.js';
import { encodePixelProject, decodePixelProject } from '../src/formats/pxs.js';
import { artwork } from './fixtures/project.mjs';
import { readFile } from 'node:fs/promises';
import { AI_FORMAT_GUIDE } from '../src/formats/pxa.js';
import { PXA2_GUIDE, PXA2_ALPHABET, decodeRun, encodeRun } from '../src/formats/pxa-v2.js';
import { sparklePxa, keyPrototype, longPoseProject } from './fixtures/pxa-v2.mjs';

test('prototype key shares its body and sparkles with exact legacy artwork', async () => {
  const { original, project } = await keyPrototype();
  assert.deepEqual(artwork(project), artwork(original));
  assert.deepEqual(decodeAIProject(encodeAIProject(project)), project);
  assert.deepEqual(decodeAIProject(encodeAIProject(project).replace('PXA 2', 'PXA\t2').replace(/\n/g, '\r')), project);
  assert.deepEqual(artwork(decodeAIProject(encodeAIProject(project, {version:1}))), artwork(original));
  assert.deepEqual(artwork(await decodePixelProject(await encodePixelProject(project))), artwork(original));
});
test('placements rebuild without trails, snapshot frames are independent, and overrides erase', () => {
  const p = decodeAIProject(sparklePxa);
  assert.equal(p.version, 3);
  const [a,b,c] = p.animations[0].frames;
  assert.equal(a.cels[1].pixels[6*16+5], 2);
  assert.equal(b.cels[1].pixels[6*16+5], -1);
  assert.equal(b.cels[1].pixels[6*16+9], 2);
  assert.equal(c.cels[1].pixels[6*16+5], -1);
  a.cels[1].source.ops[0].x = 1;
  assert.equal(b.cels[1].source.ops[0].x, 7);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(p))), decodeAIProject(encodeAIProject(p)));
});
test('paint commits local overrides and shared part edits survive reload', () => {
  const before = decodeAIProject(sparklePxa), after = structuredClone(before);
  after.animations[0].frames[0].cels[1].pixels[6*16+5] = -1;
  commitRasterEdits(before, after);
  const stored = validateProject(JSON.parse(JSON.stringify(after)));
  stored.parts[0].ops[2].values = [1];
  const changed = validateProject(stored);
  assert.equal(changed.animations[0].frames[0].cels[1].pixels[6*16+5], -1);
  assert.equal(changed.animations[0].frames[1].cels[1].pixels[6*16+9], 1);
  const copy = makeLayeredFrame(changed, changed.animations[0].frames[0]);
  assert.deepEqual(copy.cels, changed.animations[0].frames[0].cels);
  copy.cels[1].source.ops[0].x++;
  assert.notDeepEqual(copy.cels[1].source, changed.animations[0].frames[0].cels[1].source);
});
test('v2 rejects incomplete, ambiguous and excessive input before use', () => {
  for (const [from,to] of [
    ['END\n',''], ['USE glint star','USE glint missing'], ['AT glint 7 4','AT missing 7 4'],
    ['SPAN 2 2 2','SPAN 4 2 2{200}'], ['PART star 5 5','PART star 2049 5'],
    ['FRAME f1 125 FROM f0','FRAME f1 125 FROM f1'], ['LAYER back','LAYER effects'],
    ['SPAN 2 2 2','USE recursive star 0 0'], ['FRAME f1','FRAME f0'],
    ['RECT 0 2 5 1 1','RECT 0 2 6 1 1'], ['PAL #111111','PAL nope'],
  ]) assert.throws(() => decodeAIProject(sparklePxa.replace(from,to)), `${from} -> ${to}`);
});
test('rotation preserves asymmetric pixels on a rectangular part', () => {
  const p = decodeAIProject(sparklePxa.replace('PART star 5 5\nRECT 2 0 1 5 1\nRECT 0 2 5 1 1\nSPAN 2 2 2', 'PART star 2 3\nSPAN 0 0 12\nSPAN 1 2 2').replace('USE glint star 3 4','USE glint star 3 4 R90'));
  const pixels = p.animations[0].frames[0].cels[1].pixels;
  assert.equal(pixels[4*16+5], 1);
  assert.equal(pixels[5*16+5], 2);
  assert.equal(pixels[5*16+3], 2);
});

test('guides used by prompts and downloads remain identical', async () => {
  assert.equal(await readFile(new URL('../public/pxa-format.txt',import.meta.url),'utf8'),AI_FORMAT_GUIDE+'\n');
  assert.equal(await readFile(new URL('../public/pxa-v2-format.txt',import.meta.url),'utf8'),PXA2_GUIDE+'\n');
});
test('the prompt guide documents every PXA 2 command and object transform', async () => {
  const source = await readFile(new URL('../src/formats/pxa-v2.js',import.meta.url),'utf8');
  const parsed = new Set([...source.slice(source.indexOf('export function')).matchAll(/'([A-Z][A-Z0-9]+)'/g)].map(m => m[1]));
  for (const command of parsed) assert.match(PXA2_GUIDE, new RegExp(`\\b${command}\\b`), command);
  for (const term of ['RESIZE instance-id width height','ROTATE instance-id degrees','squash','stretch','R90FX','R270FX','TURN instance-id transform']) assert.ok(PXA2_GUIDE.includes(term), term);
});
test('bounded frame inheritance round trips at the operation budget and rejects excessive rendering', () => {
  const p=decodeAIProject('PXA 2\nSIZE 1 1\nNAME "Budget"\nPAL #123456\nLAYER art "Art" 1 0\nANIM a "A" 8\nFRAME f 125 CLEAR\nCEL art\nRECT 0 0 1 1 0\nEND');
  const source={ops:Array.from({length:32},()=>({type:'rect',x:0,y:0,width:1,height:1,color:0})),overrides:[]};
  p.animations=Array.from({length:4},(_,a)=>({id:`a${a}`,name:`A${a}`,fps:8,frames:Array.from({length:256},(_,f)=>({id:`f${a}_${f}`,duration:125,cels:[{layerId:'art',source:structuredClone(source)}]}))}));
  const clean=validateProject(p);
  assert.deepEqual(decodeAIProject(encodeAIProject(clean)),clean);
  const excessive='PXA 2\nSIZE 1 1\nNAME "Work"\nPAL #123456\nLAYER art "Art" 1 0\nPART huge 256 256\nRECT 0 0 256 256 0\nENDPART\nANIM a "A" 8\nFRAME f 125 CLEAR\nCEL art\n'+Array.from({length:513},(_,i)=>`USE p${i} huge 0 0`).join('\n')+'\nEND';
  assert.throws(()=>decodeAIProject(excessive),/budget/);
});

test('raster decoding bounds repeated full-canvas shifts', () => {
  const text = 'PXA 2\nSIZE 256 256\nNAME "Shift budget"\nPAL #123456\nLAYER art "Art" 1 0\nANIM a "A" 8\nFRAME f 125 CLEAR\nCEL art RASTER\n';
  assert.throws(() => decodeAIProject(text + 'SHIFT 1 0\n'.repeat(513) + 'END'), /Raster decoding work budget/);
});

test('SPAN runs preserve every palette slot and reject malformed or overlong counts', () => {
  const all = [-1, ...Array.from({ length: 64 }, (_, i) => i)];
  assert.equal(encodeRun(all), '.' + PXA2_ALPHABET);
  assert.deepEqual(decodeRun(encodeRun([...all, ...Array(1983).fill(63)])), [...all, ...Array(1983).fill(63)]);
  assert.deepEqual(decodeRun('.{2}0{1}a@$'), [-1, -1, 0, 36, 62, 63]);
  for (const bad of ['', '!', '0{}', '0{0}', '0{01}', '0{-2}', '0{1.5}', '0{1', '0{2}{2}', '0{2048}.', '0{999999999999999999999}']) {
    assert.throws(() => decodeRun(bad), bad);
  }
});

test('raster pan, clipped pixels and erasures round-trip independently across FROM chains', () => {
  const text = `PXA 2
SIZE 32 9
NAME "Pan"
PAL #111111 #aaaaaa
LAYER art "Hidden" 0 1
ANIM a "Pan" 12
FRAME first 80 CLEAR
CEL art RASTER
SPAN 1 1 01010101010101010101010101
SPAN 3 2 0{20}
SPAN 2 3 1{28}
FRAME next 90 FROM first
CEL art RASTER
SHIFT 6 3
SPAN 9 5 .
FRAME hold 80 FROM next
FRAME back 80 FROM hold
CEL art RASTER
SHIFT -4 -2
FRAME reset 80 FROM next
CEL art CLEAR
FRAME blank 100 FROM reset
CEL art RASTER
END`;
  const project = decodeAIProject(text), encoded = encodeAIProject(project);
  assert.match(encoded, /SHIFT 6 3\nSPAN 9 5 \./);
  assert.match(encoded, /SHIFT -4 -2/);
  assert.deepEqual(decodeAIProject(encoded), project);
  const [first, next, hold, back, reset, blank] = project.animations[0].frames.map(f => f.cels[0]);
  assert.equal(first.pixels[2 * 32 + 3], 0);
  assert.equal(next.pixels[5 * 32 + 9], -1);
  assert.equal(back.pixels[4 * 32 + 28], -1);
  hold.pixels.fill(-1);
  assert.equal(next.pixels[4 * 32 + 7], 0);
  assert.deepEqual(reset.source, { ops: [], overrides: [] });
  assert.equal(blank.source, undefined);
});

test('clearing one raster cel keeps a detailed lower layer without replaying it', () => {
  const project = decodeAIProject(sparklePxa);
  project.animations.length = 1;
  const frames = project.animations[0].frames;
  frames.length = 2;
  for (const [i, frame] of frames.entries()) {
    frame.cels[1] = { layerId: 'effects', pixels: Array(256).fill(i ? -1 : 1) };
  }
  const text = encodeAIProject(project);
  assert.match(text, /FRAME f1 125 FROM f0\nCEL effects RASTER\nSHIFT 16 0/);
  assert.deepEqual(decodeAIProject(text), project);
});

test('retained snapshots append drawings and overrides, preserving metadata changes without replaying the source', () => {
  const project = decodeAIProject(sparklePxa.replace('AT glint 7 4', `AT glint 7 4
INSTANCE glint "Hidden star" 0 1
SPAN 1 1 11
OVERRIDE 2 2 .`));
  const text = encodeAIProject(project);
  const second = text.slice(text.indexOf('FRAME f1'), text.indexOf('FRAME f2'));
  assert.match(second, /FROM f0/);
  assert.match(second, /INSTANCE glint "Hidden star" 0 1/);
  assert.doesNotMatch(second, /USE glint/);
  assert.deepEqual(decodeAIProject(text), project);
  assert.equal(project.animations[0].frames[0].cels[1].source.ops[0].locked, undefined);
});

test('export avoids transient operation overflow when FROM would inherit a large deleted cel', () => {
  const p = decodeAIProject(sparklePxa);
  p.animations = p.animations.slice(0, 1);
  p.animations[0].frames.length = 2;
  for (const [i, frame] of p.animations[0].frames.entries()) {
    const dot = { type: 'span', x: 0, y: 0, values: [0] };
    frame.cels[0].source.ops = Array(16300).fill(dot);
    frame.cels[1].source.ops = Array(i ? 0 : 100).fill(dot);
  }
  assert.deepEqual(decodeAIProject(encodeAIProject(p)), validateProject(p));
});

test('export rejects a pose exceeding the reader line limit before offering an unreadable file', () => {
  assert.throws(() => encodeAIProject(longPoseProject()), /line exceeds 4096 characters/);
});

test('frame kinds (key, breakdown, in-between) survive PXA 1 and PXA 2', async () => {
  const { project } = await keyPrototype();
  const at = project.animations.findIndex(a => a.frames.length > 2), frames = project.animations[at].frames;
  frames[0].kind = 'key'; frames[1].kind = 'inbetween'; frames[2].kind = 'breakdown';
  const kinds = p => p.animations[at].frames.map(f => f.kind);
  const text = encodeAIProject(project);
  assert.match(text, / KEY$/m);
  assert.deepEqual(kinds(decodeAIProject(text)), kinds(project));
  assert.deepEqual(kinds(decodeAIProject(encodeAIProject(project, { version: 1 }))), kinds(project));
  assert.deepEqual(kinds(validateProject(project)), kinds(project));
  assert.throws(() => decodeAIProject(text.replace(/ KEY$/m, ' KEY KEY')), /expects/);
});
