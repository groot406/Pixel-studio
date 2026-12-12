import { compositeFrame, resizePixels } from '../domain/project.js';
import { renderOperations } from '../domain/artwork.js';
import { instanceBox, sampleIndex } from '../domain/geometry.js';

/** Fit inside the thumbnail box without upscaling small sprites or rounding a thin axis to zero. */
function thumbnailSize(project, size) {
  const scale = Math.min(1, size / Math.max(project.width, project.height));
  return { width: Math.max(1, Math.round(project.width * scale)), height: Math.max(1, Math.round(project.height * scale)) };
}

function sample(project, pixels, { width, height }) {
  if (width === project.width && height === project.height) return pixels;
  return resizePixels(pixels, project.width, project.height, width, height, 'scale');
}

export function pixelThumbnail(project, pixels, size) {
  const box = thumbnailSize(project, size);
  return { ...box, pixels: sample(project, pixels, box) };
}

const emptyPreview = () => ({ width: 1, height: 1, pixels: [-1] });

/** Find the first and last painted pixel of each row. Sample directly from that crop without making a second full-size buffer. */
function trimmedThumbnail(pixels, stride, rows, size) {
  let left = stride, right = -1, top = rows, bottom = -1;
  for (let y = 0; y < rows; y++) {
    const row = y * stride;
    let x = 0;
    while (x < stride && pixels[row + x] < 0) x++;
    if (x === stride) continue;
    left = Math.min(left, x);
    top = Math.min(top, y);
    bottom = y;
    x = stride - 1;
    while (x > right && pixels[row + x] < 0) x--;
    right = Math.max(right, x);
  }
  if (right < 0) return emptyPreview();
  const crop = { width: right - left + 1, height: bottom - top + 1 };
  const { width, height } = thumbnailSize(crop, size), result = Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = (top + sampleIndex(y, height, crop.height)) * stride + left;
    for (let x = 0; x < width; x++) result[y * width + x] = pixels[row + sampleIndex(x, width, crop.width)];
  }
  return { width, height, pixels: result };
}

/** Show an object in isolation. Render a placed part only inside its visible box, keeping the pose and canvas clipping. */
export function objectThumbnail(project, cel, node, size, partImages) {
  const op = node.instance;
  if (op) {
    if (op.visible === false) return emptyPreview();
    const box = instanceBox(op, partImages.get(op.partId));
    const x = Math.max(0, box.x), y = Math.max(0, box.y);
    const width = Math.min(project.width, box.x + box.width) - x, height = Math.min(project.height, box.y + box.height) - y;
    if (width <= 0 || height <= 0) return emptyPreview();
    const placed = { ...op, x: op.x - x, y: op.y - y };
    return trimmedThumbnail(renderOperations([placed], width, height, partImages), width, height, size);
  }
  const { source } = cel;
  let pixels = cel.pixels;
  if (source && (source.overrides.length || node.start !== 0 || node.end !== source.ops.length)) {
    const ops = node.type === 'overrides' ? source.overrides : source.ops.slice(node.start, node.end);
    pixels = renderOperations(ops, project.width, project.height);
  }
  return trimmedThumbnail(pixels, project.width, project.height, size);
}

/** Nearest-neighbour sampling commutes with layer compositing, except when an outline needs neighbouring pixels. */
export function frameThumbnail(project, frame, size) {
  if (project.outline || Math.max(project.width, project.height) <= size) {
    return pixelThumbnail(project, compositeFrame(project, frame), size);
  }
  const box = thumbnailSize(project, size);
  const cels = frame.cels.map(cel => ({ layerId: cel.layerId, pixels: sample(project, cel.pixels, box) }));
  return { ...box, pixels: compositeFrame({ ...project, ...box }, { ...frame, cels }) };
}
