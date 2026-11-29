import { createSign, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createLocalBranch } from './local-branch.js';
import { publishedGuideSource } from './published-guide.js';
import { guideFileManifest, guidePublicationSource, normalizeEdition } from './guide-publisher.js';

function mergedDuringReplacement(state, branchHeadSha = null) {
  return Object.assign(new Error('The text pull request merged during the screenshot upgrade.'), {
    publicationState:'awaiting_deploy', mergedBaseSha:state.baseSha||null, branchHeadSha,
  });
}

export class GitHub {
  constructor(cfg,fetcher=fetch) {this.cfg=cfg;this.fetch=fetcher;}
  async request(method,endpoint,body,app=false) {
    const c=this.cfg; if(!c.appId||!c.installationId||!c.privateKey||!c.owner||!c.repository) throw Error('GitHub App configuration incomplete');
    let token; if(app) {const now=Math.floor(Date.now()/1000); const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url'); const input=`${enc({alg:'RS256',typ:'JWT'})}.${enc({iat:now-60,exp:now+540,iss:c.appId})}`; const signer=createSign('RSA-SHA256'); signer.update(input); token=`${input}.${signer.sign(c.privateKey,'base64url')}`;} else {if(!this.token || Date.now()>this.expiry-60000) {const result=await this.request('POST',`/app/installations/${c.installationId}/access_tokens`,{},true); this.token=result.token; this.expiry=Date.parse(result.expires_at);} token=this.token;}
    const res=await this.fetch(new URL(endpoint,c.githubBase),{method,headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)}); if(!res.ok) throw Error(`GitHub ${method} ${endpoint}: ${res.status} ${(await res.text()).slice(0,500)}`); return res.status===204?null:res.json();
  }
  endpoint(s) {return `/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repository)}${s}`;}
  branchFor(job) {
    if (!/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(job.slug) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(job.id)) throw Error('Invalid guide branch identity');
    return `new-guide/${job.slug}-${job.id}`;
  }
  async guideBaseState(slug) {
    const api=(method,p,b)=>this.request(method,this.endpoint(p),b);
    const encodedBranch=encodeURIComponent(this.cfg.branch);
    const branch=await api('GET',`/branches/${encodedBranch}`);
    let guide=null;
    const guideRoute=`frontend/src/content/guides/${slug}.mdx`.split('/').map(encodeURIComponent).join('/');
    try { guide=await api('GET',`/contents/${guideRoute}?ref=${encodedBranch}`); }
    catch(error) { if (!/: 404\b/.test(error.message)) throw error; }
    return {baseSha:branch.commit.sha, predecessorSha:guide?.sha || null};
  }
  async pullFiles(number) {
    const files=await this.request('GET',this.endpoint(`/pulls/${number}/files?per_page=100`));
    if (!Array.isArray(files) || files.length>=100) return null;
    return files;
  }
  async baseFileSha(filePath) {
    const encodedPath=filePath.split('/').map(encodeURIComponent).join('/');
    const ref=encodeURIComponent(this.cfg.branch);
    try { return (await this.request('GET',this.endpoint(`/contents/${encodedPath}?ref=${ref}`))).sha || null; }
    catch(error) { if (/: 404\b/.test(error.message)) return null; throw error; }
  }
  async fileManifestMatches(number,manifest) {
    if (!manifest) return true;
    const files=await this.pullFiles(number);
    if (!files) return false;
    if(files.some(file=>file.status==='removed'||file.status==='renamed'||file.previous_filename)) return false;
    const actual=Object.fromEntries(files.map(file=>[file.filename,file.sha]));
    const expected=typeof manifest==='string'?JSON.parse(manifest):manifest;
    for(const [file,sha] of Object.entries(actual)) if(expected[file]!==sha) return false;
    for(const [file,sha] of Object.entries(expected)) if(!Object.hasOwn(actual,file) && await this.baseFileSha(file)!==sha) return false;
    return Object.keys(actual).length<=Object.keys(expected).length;
  }
  async reconcile(job) {
    const number=job.pr_number ?? job.prNumber;
    if (!number) return {state:'missing'};
    let pr;
    try { pr=await this.request('GET',this.endpoint(`/pulls/${number}`)); }
    catch(error) { if (/: 404\b/.test(error.message)) return {state:'missing'}; throw error; }
    const branch=job.branch || (job.slug && job.id ? this.branchFor(job) : null);
    const expectedBase=job.base_branch || this.cfg.branch;
    const expectedRepo=`${this.cfg.owner}/${this.cfg.repository}`.toLowerCase();
    if ((expectedBase && pr.base?.ref && pr.base.ref!==expectedBase) ||
      (branch && pr.head?.ref && pr.head.ref!==branch) ||
      (pr.base?.repo?.full_name && pr.base.repo.full_name.toLowerCase()!==expectedRepo) ||
      (pr.head?.repo?.full_name && pr.head.repo.full_name.toLowerCase()!==expectedRepo)) {
      return {state:'candidate_changed',number,headSha:pr.head?.sha,baseSha:pr.base?.sha};
    }
    const expectedHead=job.head_sha ?? job.headSha;
    if (expectedHead && pr.head?.sha!==expectedHead) return {state:'head_changed',number,headSha:pr.head?.sha,baseSha:pr.base?.sha};
    if (!await this.fileManifestMatches(number,job.file_manifest ?? job.fileManifest)) return {state:'candidate_changed',number,headSha:pr.head?.sha,baseSha:pr.base?.sha};
    if (pr.merged) return {state:'merged',number,headSha:pr.head?.sha,baseSha:pr.merge_commit_sha || pr.base?.sha,mergeCommitSha:pr.merge_commit_sha || null};
    if (pr.state==='closed') return {state:'closed',number,headSha:pr.head?.sha,baseSha:pr.base?.sha};
    const hasPredecessor=Object.hasOwn(job,'predecessorSha')&&job.predecessorSha!==undefined || Object.hasOwn(job,'predecessor_sha');
    const predecessor=Object.hasOwn(job,'predecessorSha')&&job.predecessorSha!==undefined?job.predecessorSha:job.predecessor_sha;
    if (hasPredecessor) {
      const current=(await this.guideBaseState(job.slug)).predecessorSha;
      if (current!==predecessor) return {state:'base_changed',number,headSha:pr.head?.sha,baseSha:pr.base?.sha,currentPredecessorSha:current};
    }
    return {state:'open',number,headSha:pr.head?.sha,baseSha:pr.base?.sha,pr};
  }
  async publish(job,dir,result,options={}) {
    if (result.coverage?.requiresReview !== false) throw Error('Guide research evidence must pass before publishing.');
    const managed=Boolean(options.edition || options.version || options.managed === true);
    const edition=normalizeEdition(options.edition || result.edition || 'screenshots');
    const version=options.version || result.version || (managed ? randomUUID() : null);
    const api=(method,p,b)=>this.request(method,this.endpoint(p),b);
    const branch=options.branch || this.branchFor(job);
    const guidePath=`frontend/src/content/guides/${job.slug}.mdx`;
    const published=managed
      ? guidePublicationSource(result.source,{jobId:job.id,providerId:job.provider_id,edition,version})
      : publishedGuideSource(result.source);
    const files=[{path:guidePath,content:Buffer.from(published)}];
    for(const image of result.images || []) {
      const name=typeof image==='string'?image:image?.name;
      const content=typeof image==='object'&&Buffer.isBuffer(image.content)?image.content:await readFile(path.join(dir,'images',name));
      files.push({path:`frontend/src/assets/images/article/${job.slug}/${name}`,content});
    }
    const fileManifest=guideFileManifest(files);
    const publicationResult=(pr,{baseSha=baseState.baseSha,predecessorSha=expectedPredecessorSha}={})=>managed
      ? {number:pr.number,url:pr.html_url??pr.url,sha:pr.head?.sha??pr.sha,branch,baseSha,predecessorSha,fileManifest,edition,version}
      : {number:pr.number,url:pr.html_url??pr.url,sha:pr.head?.sha??pr.sha};
    const baseState=await this.guideBaseState(job.slug);
    const expectedPredecessorSha=Object.hasOwn(options,'expectedPredecessorSha')
      ? options.expectedPredecessorSha
      : (options.predecessorSha ?? baseState.predecessorSha);
    if (Object.hasOwn(options,'expectedPredecessorSha') && baseState.predecessorSha!==expectedPredecessorSha) throw Error('The guide changed on the base branch after this publication was prepared');

    // Recover an identical open PR after a push succeeded but its response was lost.
    const existing=await api('GET',`/pulls?state=all&head=${encodeURIComponent(this.cfg.owner+':'+branch)}&base=${encodeURIComponent(this.cfg.branch)}`);
    const open=existing.find(pr=>pr.state==='open');
    if(open) {
      const current=await this.reconcile({pr_number:open.number,head_sha:open.head.sha,branch,file_manifest:fileManifest,predecessorSha:expectedPredecessorSha,slug:job.slug});
      if(current.state==='open') return publicationResult(open,{baseSha:baseState.baseSha,predecessorSha:expectedPredecessorSha});
      if(!options.replacePending || open.number!==options.previousPrNumber) throw Error('An existing publication pull request differs from the validated candidate');
    } else if(options.replacePending) {
      const previousListing=existing.find(pr=>pr.number===options.previousPrNumber);
      if(previousListing?.merged_at) {
        const merged=await this.reconcile({pr_number:options.previousPrNumber,head_sha:options.previousHeadSha,branch,file_manifest:options.previousFileManifest,slug:job.slug});
        if(merged.state==='merged') throw mergedDuringReplacement(merged);
      }
      throw Error('The pending text pull request disappeared before its guarded upgrade');
    }

    if (options.replaceExisting) {
      if (!options.previousPrNumber || !options.previousHeadSha) throw Error('A sequential publication needs its predecessor pull request');
      const previous=await this.reconcile({
        pr_number:options.previousPrNumber,head_sha:options.previousHeadSha,branch,
        file_manifest:options.previousFileManifest,predecessorSha:options.replacePending?expectedPredecessorSha:undefined,slug:job.slug,
      });
      if(options.replacePending&&previous.state==='merged') throw mergedDuringReplacement(previous);
      const expectedState=options.replacePending?'open':'merged';
      if(previous.state!==expectedState || previous.headSha!==options.previousHeadSha) throw Error(`The prior lane must remain ${expectedState} and unchanged before replacing its branch`);
      const priorManifest=typeof options.previousFileManifest==='string'?JSON.parse(options.previousFileManifest):options.previousFileManifest;
      if(priorManifest?.[guidePath] && !options.replacePending && expectedPredecessorSha!==priorManifest[guidePath]) throw Error('The next guide edition does not target the previous merged edition');
    }
    if(!options.replaceExisting) {
      const alreadyMerged=existing.find(pr=>pr.merged_at);
      if(alreadyMerged) {
        const identical=await this.fileManifestMatches(alreadyMerged.number,fileManifest);
        if(identical) return publicationResult(alreadyMerged,{baseSha:baseState.baseSha,predecessorSha:expectedPredecessorSha});
        throw Error('An earlier lane on this job branch already merged; a guarded sequential publication is required');
      }
      if(existing.some(pr=>pr.state==='closed')) throw Error('An earlier job pull request is closed; investigate before publishing again');
    }
    // Authenticate with the GitHub App, then prepare and push a local branch.
    await api('GET','');
    let local;
    try {
      local=await createLocalBranch(job,files,this.cfg,this.token,dir,{
        branch,replaceExisting:options.replaceExisting===true,
        expectedBranchSha:options.expectedBranchSha||options.previousHeadSha,
        allowMissingBranch:options.replaceExisting===true && !options.replacePending,
        expectedPredecessorSha,
        beforePush:options.beforePush,
      });
    } catch(error) {
      if(options.replacePending) {
        const merged=await this.reconcile({pr_number:options.previousPrNumber,head_sha:options.previousHeadSha,branch,file_manifest:options.previousFileManifest,slug:job.slug});
        if(merged.state==='merged') throw mergedDuringReplacement(merged);
      }
      throw error;
    }
    const body=managed
      ? `Automated format, render, and research evidence checks passed.\n\nEdition: ${edition}\nVersion: ${version}\nPredecessor guide blob: ${expectedPredecessorSha || '(none)'}\n\nJob: ${this.cfg.jobBase ? `${this.cfg.jobBase.replace(/\/$/,'')}/${job.id}` : job.id}`
      : `Automated format, render, and research evidence checks passed.\n\nJob: ${this.cfg.jobBase ? `${this.cfg.jobBase.replace(/\/$/,'')}/${job.id}` : job.id}`;
    let pr;
    try {
      await options.beforePullRequest?.();
      if(options.replacePending && open) {
        await api('PATCH',`/pulls/${open.number}`,{title:`Add ${job.name} guide (${edition})`,body});
        pr=await api('GET',`/pulls/${open.number}`);
      } else pr=await api('POST','/pulls',{title:managed?`Add ${job.name} guide (${edition})`:`Add ${job.name} guide`,body,head:branch,base:this.cfg.branch});
    } catch(error) {
      if(options.replacePending) {
        const merged=await this.reconcile({pr_number:options.previousPrNumber,head_sha:options.previousHeadSha,branch,file_manifest:options.previousFileManifest,slug:job.slug});
        if(merged.state==='merged') throw mergedDuringReplacement(merged,local.sha);
      }
      throw error;
    }
    if(pr.head.sha!==local.sha) {
      if(options.replacePending) throw Object.assign(new Error('The upgraded pull request head has not propagated yet.'),{retryable:true});
      throw Error('PR head does not match local validated commit');
    }
    return publicationResult(pr,{baseSha:local.baseSha,predecessorSha:local.predecessorSha});
  }
  async review(job, { beforeMerge } = {}) {
    const state=await this.reconcile(job);
    if(state.state==='merged') return 'merged';
    if(state.state==='closed') return 'closed';
    if(['head_changed','base_changed','candidate_changed','missing'].includes(state.state)) return 'changed';
    if (JSON.parse(job.validation || '{}').coverage?.requiresReview !== false) return 'waiting';
    await beforeMerge?.();
    try {await this.request('PUT',this.endpoint(`/pulls/${job.pr_number}/merge`),{sha:job.head_sha ?? job.headSha,merge_method:'squash'}); return 'merged';} catch(e) {if(/: (405|409|422) /.test(e.message)) return 'waiting'; throw e;}
  }
}
