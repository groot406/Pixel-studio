import { projectToPxa } from '../domain/project-ops.js';

export const SNAPSHOT_SCOPES = ['project', 'animation', 'frame'];

/** Match the editor's export scopes while keeping the active IDs for the optional preview. */
export function editorSnapshot({ project, animationId, frameId }, scope = 'project') {
  if (!SNAPSHOT_SCOPES.includes(scope)) throw new Error('Unknown editor snapshot scope.');
  if (scope !== 'project' && !animationId) throw new Error('Select an animation in Pixel Studio first.');
  if (scope === 'frame' && !frameId) throw new Error('Select a frame in Pixel Studio first.');
  const pxa = projectToPxa(project, {
    animation: scope === 'project' ? undefined : animationId,
    frame: scope === 'frame' ? frameId : undefined,
  });
  return { pxa, name: project.name, animationId, frameId, scope };
}
