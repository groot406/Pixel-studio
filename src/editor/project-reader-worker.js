import { decodeProjectBytes } from '../formats/project-file.js';

self.onmessage = async ({ data: { file, format } }) => {
  try {
    const { project } = await decodeProjectBytes(await file.arrayBuffer(), format);
    // Transfer up to four million palette indices as one buffer instead of structured-cloning JS numbers.
    const area = project.width * project.height;
    const cels = project.animations.flatMap(animation => animation.frames.flatMap(frame => frame.cels));
    const pixels = new Int8Array(cels.length * area);
    cels.forEach((cel, i) => {
      pixels.set(cel.pixels, i * area);
      cel.pixels = pixels.subarray(i * area, (i + 1) * area);
    });
    self.postMessage({ project }, [pixels.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
