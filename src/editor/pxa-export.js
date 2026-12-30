import { focusProject } from '../domain/project-ops.js';
import { frameThumbnail } from './thumbnails.js';
import { AI_FORMAT_GUIDE, encodeAIProject } from '../formats/pxa.js';
import { PXA2_GUIDE } from '../formats/pxa-v2.js';

/** Project export is lazy. Opening Export or switching to an image tab never serializes the project. */
export function renderPxaExport(container, { project, animation, frame, name, icon, paint, download, toast, close }) {
  const frameNumber = animation.frames.indexOf(frame) + 1;
  const frames = project.animations.reduce((sum, a) => sum + a.frames.length, 0);
  const $ = id => container.querySelector(`#${id}`);
  container.innerHTML = `<div class="pxa-export">
    <div class="pxa-thumbnail"><canvas aria-label="Current frame"></canvas></div>
    <div class="pxa-options">
      <strong id="pxa-filename"></strong>
      <p class="helper-text" id="pxa-stats"></p>
      <div class="form-grid">
        <label class="field"><span class="field-label">Include</span><select id="pxa-scope">
          <option value="all">Whole project</option>
          <option value="animation">Current animation</option>
          <option value="frame">Current frame</option>
        </select></label>
        <label class="field"><span class="field-label">PXA version</span><select id="pxa-export-version">
          <option value="2">PXA 2 · editable</option><option value="1">PXA 1 · raster</option>
        </select></label>
      </div>
      <p id="pxa-note" class="helper-text"></p>
    </div>
  </div>
  <details class="pxa-text"><summary>View project text</summary>
    <textarea id="ai-export-text" class="ai-data-preview" readonly spellcheck="false" aria-label="PXA text"></textarea>
    <p class="ai-data-stats" id="pxa-text-size"></p>
  </details>
  <p id="pxa-error" class="sheet-error" role="alert" hidden></p>
  <div class="modal-actions ai-export-actions">
    <button id="copy-ai-data" class="button">${icon('copy')} Copy PXA</button>
    <button id="copy-ai-prompt" class="button">${icon('spark')} Copy AI prompt</button>
    <button id="download-ai-data" class="button primary">${icon('import')} Download .pxa</button>
  </div>`;
  const { pixels, width, height } = frameThumbnail(project, frame, 256);
  paint(container.querySelector('canvas'), pixels, project.palette, false, width, height);
  const details = container.querySelector('details'), preview = $('ai-export-text'), error = $('pxa-error');
  let version, scope, filename, data;
  function encode() {
    if (data) return data;
    try {
      const source = focusProject(project, scope === 'all' ? undefined : animation.id, scope === 'frame' ? frame.id : undefined);
      data = encodeAIProject(source, { version });
      return data;
    } catch (e) {
      error.hidden = false;
      error.textContent = `${e.message} Try exporting one animation or frame.`;
      return null;
    }
  }
  function showText() {
    preview.value = encode() || '';
    $('pxa-text-size').textContent = data ? `${new Blob([data]).size.toLocaleString()} bytes · ${data.length.toLocaleString()} characters` : '';
  }
  function update() {
    data = null;
    version = Number($('pxa-export-version').value);
    scope = $('pxa-scope').value;
    const suffix = scope === 'all' ? '' : `-anim-${project.animations.indexOf(animation) + 1}${scope === 'frame' ? '-frame-' + frameNumber : ''}`;
    filename = `${name}${suffix}.pxa`;
    $('pxa-filename').textContent = filename;
    const label = scope === 'all' ? `${frames} frames` : scope === 'frame' ? `${animation.name} · Frame ${frameNumber}` : `${animation.name} · ${animation.frames.length} frames`;
    $('pxa-stats').textContent = `${project.width} × ${project.height} px · ${label} · ${project.palette.length} colors`;
    $('pxa-note').textContent = version === 1 ? 'Flattens objects into layer pixels. Use PXA 2 to keep parts, poses and live outlines editable.'
      : scope === 'all' ? 'Keeps all animations, layers, parts and rig data. Choose a smaller scope to share a focused AI prompt.'
      : 'Exports a separate project. Import a chatbot’s response as a new tab to keep the original intact.';
    error.hidden = true;
    preview.value = '';
    if (details.open) showText();
  }
  async function copy(prompt) {
    if (!encode()) return;
    const text = prompt ? `Edit this Pixel Studio project. My request: [describe the change here].\nReturn one complete PXA ${version} document without Markdown fences or explanation. Preserve unrelated artwork, layers, animations, frame durations and palette entries.\n\n${version === 2 ? PXA2_GUIDE : AI_FORMAT_GUIDE}\n\nPROJECT TO EDIT\n${data}` : data;
    try { await navigator.clipboard.writeText(text); toast(prompt ? 'Prompt copied. Add your request in your chatbot.' : 'PXA copied.'); }
    catch {
      if (!preview.isConnected) return;
      details.open = true;
      preview.value = text;
      $('pxa-text-size').textContent = '';
      preview.focus();
      preview.select();
      toast('Press Ctrl/⌘ C to copy the selected text.');
    }
  }
  details.ontoggle = () => { if (details.open && !preview.value) showText(); else if (!details.open) preview.value = ''; };
  $('pxa-export-version').onchange = $('pxa-scope').onchange = update;
  $('copy-ai-data').onclick = () => copy(false);
  $('copy-ai-prompt').onclick = () => copy(true);
  $('download-ai-data').onclick = () => {
    if (!encode()) return;
    download(new Blob([data], { type: 'text/plain;charset=utf-8' }), filename);
    close();
  };
  update();
}
