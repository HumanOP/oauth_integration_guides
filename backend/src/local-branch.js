import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, rm, access } from 'node:fs/promises';
import path from 'node:path';
import { repo } from './config.js';
const run = promisify(execFile);
async function git(cwd, args, env) { await run('git', ['-c','core.hooksPath=/dev/null', ...args], {cwd, env, maxBuffer:1024*1024}); }
export async function createLocalBranch(job, files, cfg, token, jobDir) {
  if (!token || !/^[A-Za-z0-9_.-]+$/.test(cfg.owner) || !/^[A-Za-z0-9_.-]+$/.test(cfg.repository)) throw Error('Invalid GitHub connection');
  const clone = path.join(jobDir,'frontend-branch'); const askpass = path.join(jobDir,'git-askpass');
  try { await access(clone); throw Error('Local branch workspace already exists; inspect it before retrying'); } catch(e) { if(e.code !== 'ENOENT') throw e; }
  await writeFile(askpass, '#!/bin/sh\ncase "$1" in *sername*) printf "%s\\n" x-access-token ;; *) printf "%s\\n" "$GUIDE_GIT_TOKEN" ;; esac\n', {mode:0o700});
  const env={...process.env, GIT_ASKPASS:askpass, GIT_TERMINAL_PROMPT:'0', GUIDE_GIT_TOKEN:token};
  const branch=`new-guide/${job.slug}-${job.id}`;
  try {
    await git(repo,['clone','--shared','--no-checkout',repo,clone],env);
    await git(clone,['remote','set-url','origin',`https://github.com/${cfg.owner}/${cfg.repository}.git`],env);
    await git(clone,['fetch','--no-tags','origin',`+refs/heads/${cfg.branch}:refs/remotes/origin/${cfg.branch}`],env);
    await git(clone,['checkout','-b',branch,`refs/remotes/origin/${cfg.branch}`],env);
    try { await access(path.join(clone,'frontend/src/content/guides')); } catch { throw Error('Base branch has no frontend guide directory; choose the correct base branch before publishing'); }
    if(job.kind==='new') { const existing=path.join(clone,`frontend/src/content/guides/${job.slug}.mdx`); try {await access(existing); throw Error('A guide with this slug already exists on the base branch');} catch(e) {if(e.code!=='ENOENT') throw e;} }
    for(const file of files) {const target=path.join(clone,file.path); await mkdir(path.dirname(target),{recursive:true}); await writeFile(target,file.content);}
    await git(clone,['add','--',...files.map(f=>f.path)],env);
    await git(clone,['-c','user.name=Guide Automation','-c','user.email=guide-automation@users.noreply.github.com','commit','-m',`Add ${job.name} guide`],env);
    await git(clone,['push','origin',`HEAD:refs/heads/${branch}`],env);
    const {stdout}=await run('git',['rev-parse','HEAD'],{cwd:clone,env});
    return {branch, sha:stdout.trim()};
  } finally { await rm(askpass,{force:true}); }
}
