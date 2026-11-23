import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { researchEvidenceFilename } from './research-coverage.js';

export const authoredCheckpoint = '.guide-authored-checkpoint.mdx';
export const maxCheckpointRecoveries = 2;

export async function checkpointFile(file) {
  const info = await lstat(file).catch(error=>{if(error.code!=='ENOENT') throw error;});
  return !!(info?.isFile() && info.size);
}

export async function recoveryStage(job, workspace) {
  if ((job.recovery_count ?? 0) >= maxCheckpointRecoveries) return null;
  const file = name=>checkpointFile(path.join(workspace,name));
  if (job.checkpoint === 'validated' && await file(`output/${job.slug}/guide.mdx`)) return 'validated';
  if (job.checkpoint === 'authored' && await file(authoredCheckpoint)) return 'authored';
  if (await file('research-notes.md') || await file(researchEvidenceFilename) || await file('.capture-manifest.json') ||
      await file(`output/${job.slug}/guide.mdx`)) return 'research';
  for (const folder of ['research','.capture-tmp/records']) {
    const entries=await readdir(path.join(workspace,folder),{withFileTypes:true}).catch(error=>{
      if(error.code!=='ENOENT') throw error;
      return [];
    });
    if (entries.some(entry=>entry.isFile())) return 'research';
  }
  return null;
}
