import { createSign, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createLocalBranch } from './local-branch.js';
import { publishedGuideSource } from './published-guide.js';
export class GitHub {
  constructor(cfg,fetcher=fetch) {this.cfg=cfg;this.fetch=fetcher;}
  async request(method,endpoint,body,app=false) {
    const c=this.cfg; if(!c.appId||!c.installationId||!c.privateKey||!c.owner||!c.repository) throw Error('GitHub App configuration incomplete');
    let token; if(app) {const now=Math.floor(Date.now()/1000); const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url'); const input=`${enc({alg:'RS256',typ:'JWT'})}.${enc({iat:now-60,exp:now+540,iss:c.appId})}`; const signer=createSign('RSA-SHA256'); signer.update(input); token=`${input}.${signer.sign(c.privateKey,'base64url')}`;} else {if(!this.token || Date.now()>this.expiry-60000) {const result=await this.request('POST',`/app/installations/${c.installationId}/access_tokens`,{},true); this.token=result.token; this.expiry=Date.parse(result.expires_at);} token=this.token;}
    const res=await this.fetch(new URL(endpoint,c.githubBase),{method,headers:{authorization:`Bearer ${token}`,accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)}); if(!res.ok) throw Error(`GitHub ${method} ${endpoint}: ${res.status} ${(await res.text()).slice(0,500)}`); return res.status===204?null:res.json();
  }
  endpoint(s) {return `/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repository)}${s}`;}
  async publish(job,dir,result) {
    const api=(method,p,b)=>this.request(method,this.endpoint(p),b); const branch=`new-guide/${job.slug}-${job.id}`;
    const published=publishedGuideSource(result.source);
    const files=[{path:`frontend/src/content/guides/${job.slug}.mdx`,content:Buffer.from(published)}];
    for(const image of result.images) files.push({path:`frontend/src/assets/images/article/${job.slug}/${image}`,content:await readFile(path.join(dir,'images',image))});
    // Recover only an identical PR created before the prior worker recorded it.
    const existing=await api('GET',`/pulls?state=all&head=${encodeURIComponent(this.cfg.owner+':'+branch)}&base=${encodeURIComponent(this.cfg.branch)}`);
    if(existing.length) {
      if(existing[0].state!=='open' && !existing[0].merged_at) throw Error('Existing job pull request is closed; investigate manually');
      const changed=await api('GET',`/pulls/${existing[0].number}/files?per_page=100`);
      const matches=changed.length===files.length && files.every(f=>changed.some(c=>c.filename===f.path && c.sha===createHash('sha1').update(`blob ${f.content.length}\0`).update(f.content).digest('hex')));
      if(!matches || changed.length>=100) throw Error('Existing pull request differs from validated output');
      return {number:existing[0].number,url:existing[0].html_url,sha:existing[0].head.sha};
    }
    // Authenticate with the GitHub App, then prepare and push a local branch.
    await api('GET','');
    const local=await createLocalBranch(job,files,this.cfg,this.token,dir);
    const coverage = result.coverage;
    const reviewSummary = coverage?.requiresReview
      ? [
        'Human review required. The worker will leave this pull request open until a reviewer merges or closes it.',
        '',
        ...coverage.issues.slice(0, 20).map(({code, route, state, stage, reason}) =>
          `- \`${code}\`${route ? ` · route ${route}` : ''}${state ? ` · entry ${state}` : ''}${stage ? ` · ${stage}` : ''}${reason ? ` · ${reason}` : ''}`),
        ...(coverage.issues.length > 20 ? [`- ${coverage.issues.length - 20} more coverage issues are recorded with the local job.`] : []),
        '',
      ].join('\n')
      : '';
    const body=`Automated format and render checks passed.\n\n${reviewSummary ? `${reviewSummary}\n` : ''}Job: ${this.cfg.jobBase ? `${this.cfg.jobBase.replace(/\/$/,'')}/${job.id}` : job.id}`;
    const pr=await api('POST','/pulls',{title:`Add ${job.name} guide`,body,head:branch,base:this.cfg.branch}); if(pr.head.sha!==local.sha) throw Error('PR head does not match local validated commit'); return {number:pr.number,url:pr.html_url,sha:pr.head.sha};
  }
  async review(job) {
    const api=(method,p,b)=>this.request(method,this.endpoint(p),b); const pr=await api('GET',`/pulls/${job.pr_number}`);
    if(pr.merged) return 'merged'; if(pr.state==='closed') return 'closed';
    // Never merge a changed candidate; it needs a new validation run.
    if(pr.head.sha!==job.head_sha) return 'changed';
    if (JSON.parse(job.validation || '{}').coverage?.requiresReview) return 'waiting';
    try {await api('PUT',`/pulls/${job.pr_number}/merge`,{sha:job.head_sha,merge_method:'squash'}); return 'merged';} catch(e) {if(/: (405|409|422) /.test(e.message)) return 'waiting'; throw e;}
  }
}
