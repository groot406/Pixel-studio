import { validateProject } from '../domain/project.js';
import { decodeAIProject } from './pxa.js';
import { decodePixelProject } from './pxs.js';

/** Every decoder returns an independent validated project. A file extension can force a format-specific diagnostic. */
export async function decodeProjectBytes(bytes, expectedFormat) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (expectedFormat === 'pxs' || [80, 88, 83, 84].every((v, i) => data[i] === v)) {
    return { project: await decodePixelProject(data), format: 'pxs' };
  }
  const text = new TextDecoder().decode(data);
  if (expectedFormat === 'pxa' || /^\s*(?:#[^\r\n]*[\r\n]\s*)*PXA\s/.test(text)) {
    return { project: decodeAIProject(text), format: 'pxa' };
  }
  let json;
  try { json = JSON.parse(text); }
  catch { throw new Error('This file is not a Pixel Studio project (.pxa text, .pxs binary or .pixel.json).'); }
  return { project: validateProject(json), format: 'json' };
}
