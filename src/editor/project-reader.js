import { decodeProjectBytes } from '../formats/project-file.js';

// Reuse a warm decoder across a batch of files. Release its module graph and part caches after a short idle period.
let idleWorker, releaseTimer;
function takeWorker() {
  clearTimeout(releaseTimer);
  const worker = idleWorker;
  idleWorker = null;
  return worker || new Worker(new URL('./project-reader-worker.js', import.meta.url), { type: 'module' });
}
function releaseWorker(worker) {
  if (idleWorker) return worker.terminate();
  worker.onmessage = worker.onerror = worker.onmessageerror = null;
  idleWorker = worker;
  releaseTimer = setTimeout(() => { worker.terminate(); idleWorker = null; }, 30_000);
}

/** Re-read locally if module workers aren't available. A format error always reaches the user. */
export async function readProjectFile(file) {
  if (file.size > 25 * 1024 * 1024) throw new Error('Please choose a pixel data file smaller than 25 MB.');
  const format = /\.pxs$/i.test(file.name) ? 'pxs' : /\.pxa$/i.test(file.name) ? 'pxa' : undefined;
  const direct = async () => (await decodeProjectBytes(await file.arrayBuffer(), format)).project;
  // Even a few lines of FRAME FROM can expand to millions of resampled pixels.
  if (typeof Worker === 'undefined') return direct();
  let worker;
  try { worker = takeWorker(); }
  catch { return direct(); }
  let result;
  try {
    result = await new Promise(resolve => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = worker.onmessageerror = () => resolve(null);
      worker.postMessage({ file, format });
    });
  } finally {
    if (result) releaseWorker(worker);
    else worker.terminate();
  }
  if (!result) return direct();
  if (result.error) throw new Error(result.error);
  // The editor's drawing tools expect mutable arrays, including -1 for transparency.
  for (const animation of result.project.animations) for (const frame of animation.frames) for (const cel of frame.cels) {
    const pixels = Array(cel.pixels.length);
    for (let i = 0; i < pixels.length; i++) pixels[i] = cel.pixels[i];
    cel.pixels = pixels;
  }
  return result.project;
}
