/** Offline PXA 2 round-trip benchmark. Optional argument: another checkout for comparison. */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { blankProject, validateProject } from '../src/domain/project.js';
import * as current from '../src/formats/pxa-v2.js';
import { makeStressProject, STRESS_PRESETS } from './stress-project.mjs';

const codecs = { current };
if (process.argv[2]) codecs.baseline = await import(pathToFileURL(resolve(process.argv[2], 'src/formats/pxa-v2.js')));

function raster(size, count, step = 0) {
  const project = blankProject('Raster', size, size);
  project.layers[0].id = 'art';
  project.animations[0].id = 'idle';
  project.animations[0].frames = Array.from({ length: count }, (_, frame) => {
    const pixels = Array(size * size).fill(-1);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size - step * (count - 1); x++) {
        pixels[y * size + x + step * frame] = (x * 7 + y * 11) % 16;
      }
    }
    if (!step) pixels[frame * size + 8] = 15;
    return { id: `f${frame}`, duration: 100, cels: [{ layerId: 'art', pixels }] };
  });
  return validateProject({ ...project, version: 3, parts: [] });
}

function medianMs(action) {
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    action();
    return performance.now() - start;
  });
  return +times.sort((a, b) => a - b)[2].toFixed(1);
}

const rows = [];
for (const [name, create] of Object.entries({
  '1024² still': () => raster(1024, 1),
  '64 × 256² sparse edits': () => raster(256, 64),
  '64 × 256² pan by 3px': () => raster(256, 64, 3),
  '8 × 256² rig, 8 layers': () => makeStressProject(STRESS_PRESETS['huge-canvas']),
})) {
  const project = create();
  for (const [version, codec] of Object.entries(codecs)) {
    const text = codec.encodePXA2(project);
    // Both readers must preserve all editable data, including parts, IDs and hidden cels.
    for (const reader of Object.values(codecs)) assert.deepEqual(reader.decodePXA2(text), project);
    rows.push({ name, version, bytes: Buffer.byteLength(text),
      encodeMs: medianMs(() => codec.encodePXA2(project)), decodeMs: medianMs(() => codec.decodePXA2(text)) });
  }
}
console.table(rows);
