import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, rm, access, mkdtemp, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { repo } from './config.js';
const run = promisify(execFile);
async function git(cwd, args, env) {
  try {
    const { stdout, stderr } = await run('git', ['-c','core.hooksPath=/dev/null', ...args], {
      cwd, env, maxBuffer: 1024 * 1024, timeout: 60_000,
    });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    if (error.killed) throw Object.assign(new Error('Git operation timed out.', { cause: error }), { retryable: true });
    throw error;
  }
}
function validPath(value) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\\') && !path.isAbsolute(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
}
function validateFiles(files) {
  if (!Array.isArray(files) || !files.length) throw Error('A publication must include at least one guide file');
  const seen = new Set();
  for (const file of files) {
    if (!validPath(file.path) || seen.has(file.path) || !Buffer.isBuffer(file.content)) throw Error('Invalid publication file set');
    seen.add(file.path);
  }
}
async function blobSha(cwd, commit, file, env) {
  try { return (await git(cwd, ['rev-parse', `${commit}:${file}`], env)).stdout; }
  catch (error) { if (/unknown revision|bad revision|Needed a single revision|does not exist/i.test(`${error.stderr || ''} ${error.message || ''}`)) return null; throw error; }
}
async function ensureSafeParents(root, relative) {
  const parts=relative.split('/'); let current=root;
  for (const part of parts.slice(0,-1)) {
    current=path.join(current,part);
    try {
      const info=await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw Error('Publication path crosses a non-directory repository entry');
    } catch(error) {
      if(error.code!=='ENOENT') throw error;
      await mkdir(current);
    }
  }
  try {
    const target=await lstat(path.join(root,relative));
    if(target.isSymbolicLink()||!target.isFile()) throw Error('Publication target is not a regular repository file');
  } catch(error) { if(error.code!=='ENOENT') throw error; }
}
export async function createLocalBranch(job, files, cfg, token, jobDir, options = {}) {
  if (!token || !/^[A-Za-z0-9_.-]+$/.test(cfg.owner) || !/^[A-Za-z0-9_.-]+$/.test(cfg.repository)) throw Error('Invalid GitHub connection');
  validateFiles(files);
  if (!/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(job.slug) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(job.id)) throw Error('Invalid guide branch identity');
  await mkdir(jobDir,{recursive:true});
  const tempRoot=await mkdtemp(path.join(jobDir,'frontend-branch-'));
  const clone = path.join(tempRoot,'repo'); const askpass = path.join(tempRoot,'git-askpass');
  await writeFile(askpass, '#!/bin/sh\ncase "$1" in *sername*) printf "%s\\n" x-access-token ;; *) printf "%s\\n" "$GUIDE_GIT_TOKEN" ;; esac\n', {mode:0o700});
  const env={...process.env, GIT_ASKPASS:askpass, GIT_TERMINAL_PROMPT:'0', GUIDE_GIT_TOKEN:token};
  const branch=options.branch || `new-guide/${job.slug}-${job.id}`;
  if (!/^new-guide\/_?[a-z0-9]+(?:[-_][a-z0-9]+)*-[A-Za-z0-9][A-Za-z0-9-]{0,63}$/i.test(branch)) throw Error('Invalid guide branch name');
  const guidePath = `frontend/src/content/guides/${job.slug}.mdx`;
  try {
    await git(repo,['clone','--shared','--no-checkout',repo,clone],env);
    await git(clone,['remote','set-url','origin',`https://github.com/${cfg.owner}/${cfg.repository}.git`],env);
    await git(clone,['fetch','--no-tags','origin',`+refs/heads/${cfg.branch}:refs/remotes/origin/${cfg.branch}`],env);
    const baseSha=(await git(clone,['rev-parse',`refs/remotes/origin/${cfg.branch}^{commit}`],env)).stdout;
    await git(clone,['checkout','--detach',baseSha],env);
    try { await access(path.join(clone,'frontend/src/content/guides')); } catch { throw Error('Base branch has no frontend guide directory; choose the correct base branch before publishing'); }
    const predecessorSha=await blobSha(clone,baseSha,guidePath,env);
    if (Object.hasOwn(options,'expectedPredecessorSha') && predecessorSha !== options.expectedPredecessorSha) throw Error('The guide changed on the base branch after this publication was prepared');

    const remoteBranch=(await git(clone,['ls-remote','--heads','origin',`refs/heads/${branch}`],env)).stdout.split(/\s+/)[0] || null;
    const remoteMatchesCandidate=async()=>{
      await git(clone,['fetch','--no-tags','origin',`+refs/heads/${branch}:refs/remotes/origin/guide-recovery`],env);
      const remoteSha=(await git(clone,['rev-parse','refs/remotes/origin/guide-recovery^{commit}'],env)).stdout;
      const mergeBase=(await git(clone,['merge-base',baseSha,remoteSha],env)).stdout;
      const changed=(await git(clone,['diff','--name-only',mergeBase,remoteSha],env)).stdout.split('\n').filter(Boolean).sort();
      const sameBlobs=await Promise.all(files.map(async file=>await blobSha(clone,remoteSha,file.path,env)===blobShaFor(file.content)));
      const expectedPaths=new Set(files.map(file=>file.path));
      const identical=changed.length>0 && changed.every(file=>expectedPaths.has(file)) && sameBlobs.every(Boolean);
      return identical?{branch,sha:remoteSha,baseSha,predecessorSha,reused:true}:null;
    };
    if (remoteBranch && !options.replaceExisting) {
      // Recover an identical branch after a push succeeded but the API response was lost.
      const recovered=await remoteMatchesCandidate();
      if (recovered) return recovered;
      throw Error('The publication branch already exists with different validated content');
    }
    if (remoteBranch && options.replaceExisting) {
      if (!options.expectedBranchSha || remoteBranch !== options.expectedBranchSha) {
        // If a prior push succeeded before its response was lost, reuse only the exact
        // candidate tree and changed-path set; otherwise require the expected old head.
        const recovered=await remoteMatchesCandidate();
        if (recovered) return recovered;
        throw Error('The publication branch changed before guarded replacement');
      }
    } else if (!remoteBranch && options.replaceExisting && options.expectedBranchSha && !options.allowMissingBranch) {
      throw Error('The merged publication branch disappeared before guarded replacement');
    }
    const buildBranch=`guide-candidate-${job.id}`;
    await git(clone,['checkout','-b',buildBranch,baseSha],env);
    const changedFiles=[];
    for(const file of files) {
      const current=await blobSha(clone,baseSha,file.path,env);
      if (current!==blobShaFor(file.content)) changedFiles.push(file.path);
      await ensureSafeParents(clone,file.path);
      await writeFile(path.join(clone,file.path),file.content);
    }
    await git(clone,['add','--',...files.map(f=>f.path)],env);
    const staged=(await git(clone,['diff','--cached','--name-only'],env)).stdout.split('\n').filter(Boolean).sort();
    const expectedChanged=changedFiles.sort();
    if (!staged.length || staged.length !== expectedChanged.length || !staged.every((file,index)=>file===expectedChanged[index])) throw Error('The publication commit includes unexpected file changes');
    await git(clone,['-c','user.name=Guide Automation','-c','user.email=guide-automation@users.noreply.github.com','commit','-m',`Add ${job.name} guide`],env);
    await options.beforePush?.();
    if (remoteBranch) await git(clone,['push',`--force-with-lease=refs/heads/${branch}:${remoteBranch}`,'origin',`HEAD:refs/heads/${branch}`],env);
    else await git(clone,['push','origin',`HEAD:refs/heads/${branch}`],env);
    const sha=(await git(clone,['rev-parse','HEAD'],env)).stdout;
    return {branch,sha,baseSha,predecessorSha,reused:false,changedFiles:expectedChanged};
  } finally { await rm(tempRoot,{recursive:true,force:true}); }
}

function blobShaFor(content) { return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex'); }
