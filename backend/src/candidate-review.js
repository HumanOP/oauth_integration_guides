import { appendFile, lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inspectAuthoredGuideLayout } from './guide-layout.js';

export function candidateError(message, details = {}) {
  return Object.assign(new Error(message), { correctable: true, ...details });
}

// Keep diagnostics useful without persisting source snippets or browser contents.
export async function recordReviewFailure(workspace, error, attempt, logger) {
  const relative = error.file && path.relative(workspace, path.resolve(workspace, error.file));
  const entry = {
    at: new Date().toISOString(), stage: error.stage || 'validation',
    file: relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null,
    code: error.code || 'INVALID_CANDIDATE', line: error.line || null,
    column: error.column || null, repairAttempts: attempt,
    correctable: error.correctable === true,
  };
  logger?.warn(`[guide-review] ${JSON.stringify(entry)}`);
  await appendFile(path.join(workspace, 'validation-events.jsonl'), JSON.stringify(entry) + '\n');
}

/** Each attempt starts with authored MDX; generated walkthrough edits are rolled back on error. */
export async function reviewCandidate(workspace, slug, { buildCaptures, makeWalkthrough, inspect, onStage = () => {} }) {
  const guide = path.join(workspace, 'output', slug, 'guide.mdx');
  let authored, walkthroughStarted = false, stage = 'authored-layout';
  try {
    for(const directory of [path.join(workspace,'output'),path.dirname(guide)]){
      const info=await lstat(directory);
      if(info.isSymbolicLink()||!info.isDirectory())throw candidateError('Guide output must use real directories.',{file:directory,code:'INVALID_CANDIDATE_PATH'});
    }
    const info=await lstat(guide);
    if(info.isSymbolicLink()||!info.isFile())throw candidateError('guide.mdx must be a regular file.',{file:guide,code:'INVALID_CANDIDATE_PATH'});
    authored = await readFile(guide, 'utf8');
    onStage(stage);
    inspectAuthoredGuideLayout(authored);
    stage = 'screenshots'; onStage(stage);
    await buildCaptures(workspace, slug, { keepIntermediates: true });
    stage = 'walkthrough'; onStage(stage);
    walkthroughStarted = true;
    await makeWalkthrough(path.dirname(guide));
    stage = 'validation'; onStage(stage);
    return await inspect(path.dirname(guide), slug);
  } catch (error) {
    // Filesystem/service failures should not consume authoring repair attempts.
    const missingInput = error.code === 'ENOENT' && [guide,path.dirname(guide),path.join(workspace,'output')].includes(error.path);
    error.stage ||= stage;
    error.file ||= guide;
    error.code ||= 'INVALID_CANDIDATE';
    if (error.correctable === undefined) error.correctable = missingInput || error.code === 'INVALID_CANDIDATE' || error instanceof SyntaxError;
    if (walkthroughStarted) await writeFile(guide, authored);
    throw error;
  }
}
