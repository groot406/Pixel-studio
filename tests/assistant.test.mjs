import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeAIProject } from '../src/formats/pxa.js';
import { runTurn, runTool, parseReply, buildPrompt, describeEditor, mergeProjects } from '../src/features/assistant/agent.js';
import { validateProject, compositeFrame } from '../src/domain/project.js';
import { sparklePxa, longPoseProject } from './fixtures/pxa-v2.mjs';

const PXA = `PXA 2
SIZE 8 8
NAME "Blob"
PAL #000000 #ff0000
LAYER art "Art" 1 0
ANIM idle "Idle" 8
FRAME i1 125 CLEAR
CEL art RASTER
SPAN 2 2 1111
END`;

function editor(pxa = PXA) {
  const log = [];
  let project = decodeAIProject(pxa), view = { animationId: 'idle', frameId: 'i1', layerId: 'art', tool: 'pencil', color: 0 };
  return {
    log,
    project: () => project,
    view: () => view,
    commit: next => { log.push('commit'); project = next; },
    select: v => { view = { ...view, ...v }; },
    openProject: p => { log.push(`open ${p.name}`); project = p; },
    commands: () => [{ key: 'flip-h', title: 'Flip horizontally', description: 'Tool', group: 'Tool', disabled: '' }],
    runCommand: key => { log.push(`run ${key}`); return `Ran ${key}.`; },
    undo: () => log.push('undo'),
    render: async () => 'data:image/png;base64,AAAA',
  };
}

const scripted = replies => {
  const prompts = [];
  return { prompts, ask: async (prompt, images) => { prompts.push({ prompt, images }); return replies.shift(); } };
};

test('a turn runs the requested tools, feeds results back and stops when done', async () => {
  const ctx = editor();
  const walk = `PXA 2\nSIZE 8 8\nNAME "Blob"\nPAL #000000 #ff0000\nLAYER art "Art" 1 0\nANIM hop "Hop" 8\nFRAME h1 100 CLEAR\nCEL art RASTER\nSPAN 2 3 1111\nFRAME h2 100 CLEAR\nCEL art RASTER\nSPAN 2 1 1111\nEND`;
  const model = scripted([
    JSON.stringify({ message: 'Adding a hop.', actions: [{ tool: 'write_pxa', args: { pxa: walk } }, { tool: 'look', args: { animation: 'hop', strip: true } }], done: false }),
    '```json\n{"message": "Added a 2-frame hop.", "done": true}\n```',
  ]);
  const events = [];
  const result = await runTurn({ ctx, ask: model.ask, history: [{ role: 'user', text: 'make it hop' }], onEvent: e => events.push(e.type) });
  assert.equal(result.message, 'Added a 2-frame hop.');
  assert.deepEqual(ctx.project().animations.map(a => a.id), ['idle', 'hop'], 'merged without losing the existing animation');
  assert.equal(result.changes, 1);
  assert.equal(model.prompts.length, 2);
  assert.match(model.prompts[0].prompt, /^PXACHAT 1\n/);
  assert.match(model.prompts[0].prompt, /flip-h \| Flip horizontally/);
  assert.match(model.prompts[1].prompt, /\[write_pxa\] ok: Applied \(merge\)/);
  assert.deepEqual(model.prompts[1].images, ['data:image/png;base64,AAAA'], 'look attaches its render to the next step');
  assert.ok(events.includes('tool'));
});

test('a failed action gets another step even when the model said done', async () => {
  const ctx = editor();
  const model = scripted([
    JSON.stringify({ message: 'Rigging.', actions: [{ tool: 'animate', args: { template: 'walk' } }], done: true }),
    JSON.stringify({ message: 'It needs parts first.', actions: [{ tool: 'run_command', args: { command: 'flip-h' } }] }),
  ]);
  const result = await runTurn({ ctx, ask: model.ask, history: [] });
  assert.match(model.prompts[1].prompt, /\[animate\] ERROR: This project has no skeleton/);
  assert.equal(result.message, 'It needs parts first.');
  assert.deepEqual(ctx.log, ['run flip-h']);
});

test('replies are read leniently and plain answers end the turn', () => {
  assert.deepEqual(parseReply('Sure! {"message":"Hi {there}","actions":[]} trailing'), { message: 'Hi {there}', actions: [], done: true });
  assert.deepEqual(parseReply('Just text'), { message: 'Just text', actions: [], done: true });
  assert.equal(parseReply('{"message":"x","actions":[{"tool":"look"}]}').done, true);
  assert.equal(parseReply('{"message":"x","actions":[{"tool":"look"}],"done":false}').done, false);
});

test('merging keeps the palette contract and adds new layers to existing frames', () => {
  const ctx = editor();
  assert.throws(() => mergeProjects(ctx.project(), decodeAIProject(PXA.replace('#ff0000', '#00ff00'))), /PAL must repeat/);
  const extra = decodeAIProject(PXA.replace('LAYER art "Art" 1 0', 'LAYER art "Art" 1 0\nLAYER fx "FX" 1 0').replace('ANIM idle', 'ANIM spin').replace(/FRAME i1/, 'FRAME s1'));
  const merged = mergeProjects(ctx.project(), extra);
  assert.deepEqual(merged.layers.map(l => l.id), ['art', 'fx']);
  assert.equal(merged.animations[0].frames[0].cels.length, 2);
  assert.match(buildPrompt({ ...ctx, project: () => merged }, { history: [{ role: 'user', text: 'hi' }] }), /USER: hi/);
});

test('writing a frame extract cannot silently replace the rest of the animation', async () => {
  const ctx = editor(sparklePxa), original = structuredClone(ctx.project());
  const extract = await runTool(ctx, { tool: 'read_pxa', args: { frame: 'f0' } });
  assert.equal(extract.ok, true, extract.text);
  const write = args => runTool(ctx, { tool: 'write_pxa', args });
  for (const pxa of [extract.text, sparklePxa.replace('FRAME f1', 'FRAME renamed')]) {
    const result = await write({ pxa });
    assert.equal(result.ok, false);
    assert.match(result.text, /existing frame "f1"/);
  }
  assert.deepEqual(ctx.project(), original);
  assert.deepEqual(ctx.log, []);
  const animation = await runTool(ctx, { tool: 'read_pxa', args: { animation: 'idle' } });
  assert.equal((await write({ pxa: animation.text.replace('FRAME f0 125', 'FRAME f0 250') })).ok, true);
  assert.equal(ctx.project().animations[0].frames[0].duration, 250);
  assert.deepEqual(ctx.project().animations[1], original.animations[1]);
  assert.equal((await write({ mode: 'replace', pxa: extract.text })).ok, true);
  assert.deepEqual(ctx.project(), decodeAIProject(extract.text));
});

test('an optional inline PXA failure still allows questions about valid native projects', async () => {
  const ctx = editor(sparklePxa), project = longPoseProject();
  ctx.project = () => project;
  ctx.select({ frameId: 'f0', layerId: 'effects' });
  const read = await runTool(ctx, { tool: 'read_pxa' });
  assert.equal(read.ok, false);
  assert.match(read.text, /line exceeds 4096/);
  const model = scripted(['There is one saved pose.']);
  const turn = await runTurn({ ctx, ask: model.ask, history: [{ role: 'user', text: 'How many poses?' }] });
  assert.match(model.prompts[0].prompt, /"poses":1/);
  assert.match(model.prompts[0].prompt, /ACTIVE LAYER PIXELS/);
  assert.equal(turn.message, 'There is one saved pose.');
  assert.deepEqual(ctx.log, []);
});

test('adding artwork keeps both projects’ animation and frame orders intact with independent blank cels', () => {
  const base = decodeAIProject(PXA
    .replace('ANIM idle "Idle" 8', 'LAYER bg "Background" 1 0\nANIM idle "Idle" 8\nORDER bg art')
    .replace('END', 'CEL bg RASTER\nSPAN 2 2 0000\nFRAME i2 125 FROM i1\nFRAMEORDER art bg\nEND'));
  const incoming = decodeAIProject(PXA
    .replace('ANIM idle', 'LAYER fx "Glow" 1 0\nANIM pop').replace('FRAME i1', 'FRAME p1')
    .replace('END', 'CEL fx RASTER\nSPAN 2 2 0000\nEND'));
  const partial = decodeAIProject(PXA.replace('END', 'FRAME i2 125 FROM i1\nEND'));
  assert.throws(() => mergeProjects(base, partial), /existing layer "bg"/);
  const merged = mergeProjects(base, incoming);
  assert.deepEqual(merged.animations[0].layerOrder, ['bg', 'art', 'fx']);
  assert.deepEqual(merged.animations[0].frames[1].layerOrder, ['art', 'bg', 'fx']);
  assert.deepEqual(merged.animations[1].layerOrder, ['art', 'fx', 'bg']);
  for (const [i, source] of [base, incoming].entries()) for (const [j, frame] of source.animations[0].frames.entries()) {
    assert.deepEqual(compositeFrame(merged, merged.animations[i].frames[j]), compositeFrame(source, frame));
    assert.equal(frame.cels.length, 2);
  }
  merged.animations[0].frames[0].cels[2].pixels[0] = 0;
  assert.equal(merged.animations[0].frames[1].cels[2].pixels[0], -1);
});

test('a large project sends selected artwork without reading unrelated frames', async () => {
  const ctx = editor(PXA.replace('SIZE 8 8', 'SIZE 512 512').replace('END', 'FRAME i2 160 CLEAR KEY\nCEL art RASTER\nSPAN 507 511 1111\nEND'));
  ctx.select({ frameId: 'i2' });
  ctx.selection = () => ({ rect: { x: 507, y: 511, width: 4, height: 1 } });
  const other = ctx.project().animations[0].frames[0].cels[0];
  Object.defineProperty(other, 'pixels', { get() { throw new Error('Unrelated pixels read'); } });
  const message = describeEditor(ctx);
  assert.ok(message.length < 12_000);
  assert.match(message, /"frameId":"i2","durationMs":160,"kind":"key"/);
  assert.match(message, /"selection":\{"x":507,"y":511,"width":4,"height":1\}/);
  assert.match(message, /\.\{59\}1111\./);
  const crop = await runTool(ctx, { tool: 'read_pixels', args: { x: 507, y: 511, width: 5, height: 1 } });
  assert.deepEqual(JSON.parse(crop.text).rows, ['1111.']);
  const single = await runTool(ctx, { tool: 'read_pxa', args: { frame: 1 } });
  assert.equal(single.ok, true, single.text);
  assert.deepEqual(decodeAIProject(single.text).animations[0].frames.map(f => f.id), ['i2']);
  for (const rect of [{ x: 0, y: 0, width: 65, height: 64 }, { x: 511, y: 0, width: 2, height: 1 }]) {
    assert.equal((await runTool(ctx, { tool: 'read_pixels', args: rect })).ok, false);
  }
});

const paint = (...spans) => ({ tool: 'paint_pixels', args: { layer: 'art', frame: 'i1', spans } });
const dot = { x: 2, y: 2, pixels: '0' };

test('pixel edits honor the exact selection and locks, reject invalid actions atomically and allow undo as one edit', async () => {
  const ctx = editor(), original = structuredClone(ctx.project());
  const selection = { rect: { x: 2, y: 2, width: 3, height: 1 }, mask: [18, 20] };
  ctx.selection = () => selection;
  assert.match(describeEditor(ctx), /"selectedMask":\["0\{8\}","0\{8\}","00101000"/);
  for (const invalid of [{ x: 4, y: 2, pixels: '00' }, { ...dot, x: -1 }, { ...dot, y: 4 },
    { ...dot, pixels: '2' }, { ...dot, pixels: '0{3}' }, { ...dot, pixels: '1{999999999}' }]) {
    const result = await runTool(ctx, paint(dot, invalid));
    assert.equal(result.ok, false, JSON.stringify(invalid));
  }
  for (const mismatch of [{ frame: 'wrong' }, { layer: 'other' }]) {
    const action = paint(dot);
    Object.assign(action.args, mismatch);
    assert.equal((await runTool(ctx, action)).ok, false);
  }
  assert.deepEqual(ctx.log, []);
  assert.deepEqual(ctx.project(), original);
  const model = scripted([JSON.stringify({ actions: [paint(dot, { ...dot, x: 4, pixels: '.' })] })]);
  const turn = await runTurn({ ctx, ask: model.ask });
  assert.equal(turn.changes, 1);
  assert.deepEqual(ctx.log, ['commit']);
  const expected = original.animations[0].frames[0].cels[0].pixels;
  expected[18] = 0;
  expected[20] = -1;
  assert.deepEqual(ctx.project(), original);
  for (const flags of ['1 1', '0 0']) {
    const unavailable = editor(PXA.replace('"Art" 1 0', `"Art" ${flags}`));
    assert.equal((await runTool(unavailable, paint(dot))).ok, false);
    assert.deepEqual(unavailable.log, []);
  }
  const alphaLocked = editor();
  alphaLocked.select({ lockAlpha: true });
  assert.equal((await runTool(alphaLocked, paint({ ...dot, x: 1 }))).ok, false);
  assert.equal((await runTool(alphaLocked, paint({ ...dot, pixels: '.' }))).ok, false);
  assert.equal((await runTool(alphaLocked, paint(dot))).ok, true);
  assert.deepEqual(alphaLocked.log, ['commit']);
});

test('paint_pixels on an instance preserves shared artwork and other frames, and respects locked instances', async () => {
  const source = PXA.replace('ANIM idle', 'PART tile 4 1\nSPAN 0 0 1111\nENDPART\nANIM idle')
    .replace('CEL art RASTER\nSPAN 2 2 1111\nEND', 'CEL art\nUSE red tile 2 2\nFRAME i2 150 FROM i1\nEND');
  const ctx = editor(source), before = ctx.project();
  ctx.select({ selectedObject: { key: 'red', layer: 'art' } });
  assert.match(describeEditor(ctx), /"partId":"tile"/);
  assert.equal((await runTool(ctx, paint(dot))).ok, true);
  const after = validateProject(ctx.project());
  assert.equal(before.animations[0].frames[0].cels[0].pixels[18], 1);
  assert.deepEqual(after.parts, before.parts);
  assert.deepEqual(after.animations[0].frames[1], before.animations[0].frames[1]);
  assert.equal(after.animations[0].frames[0].cels[0].pixels[18], 0);
  const locked = editor(source.replace('FRAME i2', 'INSTANCE red "Red" 1 1\nFRAME i2'));
  assert.match((await runTool(locked, paint(dot))).text, /Unlock objects/);
  assert.deepEqual(locked.log, []);
});

test('pending replies stop on document, revision, frame, layer or selection changes, including while rendering', async () => {
  for (const change of ['tab', 'revision', 'frame', 'layer', 'mask', 'rect']) {
    const ctx = editor();
    const selection = { rect: { x: 2, y: 2, width: 2, height: 2 }, mask: [18, 19, 26] };
    ctx.selection = () => selection;
    let revision = 1, tab = 'one';
    ctx.revision = () => [tab, revision];
    const ask = async () => {
      if (change === 'tab') tab = 'two';
      if (change === 'revision') revision++;
      if (change === 'frame') ctx.select({ frameId: 'i2' });
      if (change === 'layer') ctx.select({ layerId: 'other' });
      if (change === 'mask') selection.mask = [18, 19, 27];
      if (change === 'rect') selection.rect.x = 1;
      return JSON.stringify({ actions: [{ tool: 'undo' }] });
    };
    await assert.rejects(runTurn({ ctx, ask }), /project or selection changed/, change);
    assert.deepEqual(ctx.log, []);
  }
  const ctx = editor();
  ctx.render = async () => { ctx.select({ frameId: 'i2' }); return 'data:image/png;base64,AAAA'; };
  await assert.rejects(runTurn({ ctx, ask: async () => JSON.stringify({ actions: [{ tool: 'look' }, { tool: 'undo' }] }) }), /selection changed/);
  assert.deepEqual(ctx.log, []);
});

test('long turns bound retained PXA results and keep the latest information and user request', () => {
  const ctx = editor(), steps = Array.from({ length: 9 }, (_, i) => ({
    reply: { actions: [{ tool: 'read_pxa' }] },
    results: [{ tool: 'read_pxa', ok: true, text: `${'x'.repeat(159_990)}next-${i}` }],
  }));
  const prompt = buildPrompt(ctx, { steps, history: [{ role: 'user', text: 'find the tail' }] });
  assert.ok(prompt.length < 220_000);
  assert.match(prompt, /USER: find the tail/);
  assert.match(prompt, /next-8/);
});
