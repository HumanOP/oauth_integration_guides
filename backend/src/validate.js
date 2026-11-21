import { readFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { compile } from '@mdx-js/mdx';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parseExpressionAt } from 'acorn';
import { repo } from './config.js';
import { isWalkthroughStage } from './build-walkthrough.js';
import { primaryStageIds, readLiteral, readSetupPlan } from './guide-layout.js';
const contract=path.join(repo,'packages/guide-contract/v1');
export async function validatePackage(dir,slug) {
  const errors=[]; const fail=x=>errors.push(x); const guide=path.join(dir,'guide.mdx');
  if (!(await lstat(dir)).isDirectory()) throw Error('Candidate directory must be a real directory');
  const entries=await readdir(dir,{withFileTypes:true}); if(entries.some(e=>!['guide.mdx','images'].includes(e.name)||e.isSymbolicLink())) fail('Package may contain only guide.mdx and images/');
  const guideEntry=entries.find(e=>e.name==='guide.mdx');
  if(!guideEntry||!guideEntry.isFile()||guideEntry.isSymbolicLink()) return {ok:false,errors:['Missing or invalid guide.mdx'],images:[],source:''};
  const source=await readFile(guide,'utf8'); const m=source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/); if(!m) throw Error('Missing YAML frontmatter');
  let front; try {front=YAML.parse(m[1],{uniqueKeys:true});} catch(e) {throw Error(`Invalid frontmatter: ${e.message}`);}
  const ajv=new Ajv2020({allErrors:true,strict:false}); addFormats(ajv);
  const frontSchema=JSON.parse(await readFile(path.join(contract,'guide-frontmatter.schema.json'),'utf8')); const check=ajv.compile(frontSchema); if(!check(front)) fail(`Frontmatter: ${ajv.errorsText(check.errors)}`);
  if(front?.draft!==true) fail('Candidate must have draft: true');
  try {await compile(source.slice(m[0].length));} catch(e) {fail(`MDX: ${e.message}`);}
  const headings=[...source.matchAll(/<h([23])\b[^>]*\bid=["']([^"']+)["'][^>]*>/g)];
  const walkthroughs=[...source.matchAll(/<InteractiveWalkthrough\b([\s\S]*?)\/>/g)];
  if([...source.matchAll(/<InteractiveWalkthrough\b/g)].length!==walkthroughs.length) fail('InteractiveWalkthrough must be self-closing with literal steps');
  if(walkthroughs.length>1) fail('Only one InteractiveWalkthrough is supported');
  const images=new Set();
  const walkthroughTitles=new Map(), pathAnchors=[];
  let walkthroughValue=null;
  for(const match of walkthroughs) {
    const attrs=match[1];
    const id=attrs.match(/\bid\s*=\s*["']([^"']+)["']/)?.[1];
    const title=attrs.match(/\btitle\s*=\s*["']([^"']+)["']/)?.[1];
    const mode=attrs.match(/\bmode\s*=\s*["']([^"']+)["']/)?.[1];
    if(id!=='interactive-walkthrough'||!title?.trim()) fail('InteractiveWalkthrough needs id="interactive-walkthrough" and a title');
    if (/\bmode\s*=/.test(attrs) && !['preview', 'walkthrough'].includes(mode)) fail('Invalid walkthrough mode');
    if (mode) {
      const expectedLabel=mode==='preview'?'Setup preview':'Interactive walkthrough';
      if(front?.toc?.find?.(entry=>entry?.id===id)?.label!==expectedLabel) fail(`Walkthrough TOC label must be ${expectedLabel}`);
    }
    try {
      const readArray=(name,required=false)=>{
        const attr=new RegExp(`\\b${name}\\s*=\\s*\\{`).exec(attrs);
        if(!attr) {if(required) throw Error(`missing ${name}`); return [];}
        const expression=parseExpressionAt(attrs,attr.index+attr[0].length,{ecmaVersion:'latest'});
        if(!/^\s*\}/.test(attrs.slice(expression.end))) throw Error(`${name} must be a literal array`);
        const value=readLiteral(expression); if(!Array.isArray(value)) throw Error(`${name} must be a literal array`); return value;
      };
      const steps=readArray('steps',true), paths=readArray('paths');
      const writtenPaths=readArray('writtenPaths',mode==='preview');
      walkthroughValue={steps,paths,mode,writtenPaths};
      if (mode==='preview' && !writtenPaths.length) throw Error('Setup preview needs a written setup link');
      for (const link of writtenPaths) {
        if (typeof link?.href!=='string'||!/^#[a-z0-9]+(?:-[a-z0-9]+)*$/.test(link.href)||
            typeof link.label!=='string'||!link.label.trim()) throw Error('invalid written setup link');
        pathAnchors.push(link.href.slice(1));
      }
      if(paths.length===1) throw Error('paths must contain at least two options');
      const pathIds=new Set();
      for(const option of paths) {
        if(!option||typeof option.id!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(option.id)||option.id==='shared'||pathIds.has(option.id)||typeof option.label!=='string'||!option.label.trim()||typeof option.href!=='string'||!/^#[a-z0-9]+(?:-[a-z0-9]+)*$/.test(option.href)||!Array.isArray(option.steps)) throw Error('invalid path id, label, href, or steps');
        pathIds.add(option.id); pathAnchors.push(option.href.slice(1));
      }
      const allSteps=[...steps,...paths.flatMap(option=>option.steps)];
      if(!allSteps.length) throw Error('at least one screenshot is required');
      for(const step of allSteps) {
        const prefix=`/images/article/${slug}/`;
        if(!step || typeof step!=='object' || typeof step.image!=='string' || !step.image.startsWith(prefix) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.svg$/.test(step.image.slice(prefix.length)) || typeof step.alt!=='string' || !step.alt.trim() || typeof step.title!=='string' || !step.title.trim() || (step.fit!==undefined && !['contain','cover'].includes(step.fit))) {fail('Invalid walkthrough image path, alt text, title, or fit');continue;}
        images.add(step.image.slice(prefix.length));
        if(walkthroughTitles.has(step.image)&&walkthroughTitles.get(step.image)!==step.title) fail(`Inconsistent walkthrough title: ${step.image}`);
        walkthroughTitles.set(step.image,step.title);
      }
    } catch(e) {fail(`Invalid InteractiveWalkthrough steps: ${e.message}`);}
  }
  const headingTargets=headings.map(match=>({id:match[2],level:Number(match[1]),index:match.index}));
  const walkthroughTarget=walkthroughs[0]?{id:'interactive-walkthrough',index:walkthroughs[0].index}:null;
  const tocEntries=Array.isArray(front?.toc)?front.toc.map(entry=>entry?.id):[];
  const tocTargets=tocEntries.map(id=>id==='interactive-walkthrough'?walkthroughTarget:headingTargets.find(target=>target.id===id));
  const missingH2=headingTargets.some(target=>target.level===2&&!tocEntries.includes(target.id));
  const missingWalkthrough=walkthroughTarget&&!tocEntries.includes(walkthroughTarget.id);
  const invalidTocTarget=tocTargets.some(target=>!target);
  const outOfOrder=!invalidTocTarget&&tocTargets.some((target,index)=>index>0&&tocTargets[index-1].index>target.index);
  if(missingH2||missingWalkthrough||invalidTocTarget||outOfOrder) fail('TOC IDs must match walkthrough and h2 section IDs, with selected h3 stages in document order');
  if(new Set(tocEntries).size!==tocEntries.length) fail('Duplicate TOC IDs');
  if(new Set(headingTargets.map(target=>target.id)).size!==headingTargets.length) fail('Duplicate section IDs');
  for(const heading of headings.filter(match=>match[1]==='2')) {const id=heading[2]; const escaped=id.replace(/[.*+?^\{\}()|[\]\\]/g,'\\$&'); if(!new RegExp(`<section\\b[^>]*className=["']guide-content-section["'][^>]*aria-labelledby=["']${escaped}["'][^>]*>\\s*<h2\\b`).test(source)) fail(`Heading ${id} must start its labelled guide-content-section`);}
  const ids=new Set([...source.matchAll(/\bid=["']([^"']+)["']/g)].map(x=>x[1])); for(const m of source.matchAll(/(?:href=["']#|\]\(#)([A-Za-z0-9._:-]+)/g)) if(!ids.has(m[1])) fail(`Unresolved anchor #${m[1]}`);
  for(const id of pathAnchors) if(!ids.has(id)) fail(`Unresolved walkthrough path #${id}`);
  if (/<br\s*\/?\s*>|\bstyle\s*=|<p>\s*<\/p>/i.test(source)) fail('Disallowed spacer or inline style');
  const inlineImages=new Set(), actionableImages=new Set();
  for(const match of source.matchAll(/<GuideImage\b([^>]*?)\/>/g)) {
    const attrs=match[1], src=attrs.match(/\bsrc=["']([^"']+)["']/)?.[1], alt=attrs.match(/\balt=["']([^"']+)["']/)?.[1], title=attrs.match(/\bwalkthroughTitle=["']([^"']+)["']/)?.[1];
    const stage=attrs.match(/\bwalkthroughStage\s*=\s*["']([^"']+)["']/)?.[1];
    const prefix=`/images/article/${slug}/`;
    if(!src?.startsWith(prefix)||!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.svg$/.test(src.slice(prefix.length))||!alt?.trim()||!title?.trim()) {fail('Invalid inline guide image path, alt text, or walkthroughTitle');continue;}
    const name=src.slice(prefix.length);
    inlineImages.add(name);
    if (/\bwalkthroughStage\s*=/.test(attrs) && !isWalkthroughStage(stage)) fail(`Invalid walkthroughStage for ${src}`);
    if (stage==='navigation') continue;
    actionableImages.add(name);
    if(walkthroughTitles.get(src)!==title) fail(`Inline image is missing from walkthrough or has a different title: ${src}`);
  }
  for(const image of images) if(!actionableImages.has(image)) fail(`Walkthrough image is not present in guide as an actionable screenshot: ${image}`);
  for(const image of inlineImages) images.add(image);
  if(/!\[[^\]]*\]\(|<img\b/i.test(source)) fail('Use GuideImage for guide screenshots');
  let files=[]; try {const imageDir=path.join(dir,'images'); if(!(await lstat(imageDir)).isDirectory()) throw Error('Invalid directory'); files=await readdir(imageDir,{withFileTypes:true});} catch {fail('Missing or invalid images directory');}
  for(const file of files) {if(!file.isFile() || !images.has(file.name)) fail(`Unexpected image file: ${file.name}`);}
  for(const image of images) {
    if(!files.some(f=>f.name===image&&f.isFile())) {fail(`Missing image: ${image}`);continue;}
    const data=await readFile(path.join(dir,'images',image)); const svg=data.toString('utf8');
    if(data.length<100||data.length>30*1024*1024||!/^<svg\s/.test(svg)) {fail(`Invalid SVG: ${image}`);continue;}
    if(!/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg)||!/width="1600"/.test(svg)||!/height="900"/.test(svg)||!/viewBox="0 0 1600 900"/.test(svg)||!/<image\b[^>]*href="data:image\/png;base64,[A-Za-z0-9+/=]+"/.test(svg)) fail(`SVG is missing its expected embedded 1600x900 screenshot: ${image}`);
    if(/<script\b|<foreignObject\b|\bon[a-z]+\s*=|(?:href|xlink:href)="https?:\/\/|url\(\s*['"]?https?:/i.test(svg)) fail(`Unsafe SVG content: ${image}`);
  }
  let setupPlanValue=null;
  const body=source.slice(m[0].length);
  try { setupPlanValue=readSetupPlan(body); }
  catch(e) { fail(`Setup plan: ${e.message}`); }
  if(setupPlanValue!==null) {
    try {
      const validate=ajv.compile(JSON.parse(await readFile(path.join(contract,'setup-plan.schema.json'),'utf8')));
      if(!validate(setupPlanValue)) fail(`Setup plan: ${ajv.errorsText(validate.errors)}`);
      else {
        const review = setupPlanValue.permissionReview;
        const missingEstimates = review?.permissions.filter(permission => !permission.approvalEstimate) ?? [];
        for (const route of setupPlanValue.paths ?? []) {
          for (const step of route.steps.filter(step => step.reviewEstimateRef)) {
            if (!review?.estimateModel || step.reviewEstimateRef !== review.id || step.kind !== 'provider' ||
                (review.appliesToPathIds?.length && !review.appliesToPathIds.includes(route.id))) {
              fail(`Invalid reviewEstimateRef in ${route.id} for step "${step.title}".`);
            } else if (missingEstimates.length) {
              fail(`Review estimate in ${route.id} needs approvalEstimate for every permission in ${review.id}. Missing: ${missingEstimates.map(permission => permission.name).join(', ')}.`);
            }
          }
        }
      }
    } catch(e) {fail(`Setup plan: ${e.message}`);}
  } else {
    if(/<SetupPlan\b/.test(source)) fail('SetupPlan requires static setupPlan data');
    if(/className=["']guide-step-section["']/.test(source)) fail('A numbered primary procedure requires static setupPlan data for its timeline');
  }

  const stageTargets=tocTargets.filter(target=>target?.level===3);
  if (stageTargets.length) {
    try {
      const eligibleStages=primaryStageIds(body,setupPlanValue);
      for (const target of stageTargets) {
        if (!eligibleStages.has(target.id)) fail(`TOC stage #${target.id} must be a direct h3 inside a primary method section`);
      }
    } catch {
      fail('Cannot validate TOC stages in invalid guide MDX');
    }
  }

  const accessNotePattern = /<Note\b(?=[^>]*\blabel\s*=\s*(["'])ACCESS REQUIRED:\1)([^>]*?)\/>/g;
  const unmatchedAccessNotes = new Set([...body.matchAll(accessNotePattern)].map(note => note.index + m[0].length));
  if (/<Note\b(?=[^>]*\blabel\s*=\s*(["'])SCREENSHOT LIMITATION:\1)/.test(body)) {
    fail('Remove SCREENSHOT LIMITATION notes. Keep capture details in the handoff and use ACCESS REQUIRED only for reader access blockers.');
  }
  if(setupPlanValue?.paths?.length) {
    const primaryPaths=setupPlanValue.paths;
    const sections=[...source.matchAll(/<section\b(?=[^>]*\bclassName=["']guide-content-section["'])(?=[^>]*\baria-labelledby=["']([^"']+)["'])[^>]*>/g)];
    const methodSectionFor=href=>{
      const id=href?.match(/^#([A-Za-z0-9._:-]+)$/)?.[1];
      const index=sections.findIndex(section=>section[1]===id);
      if(index<0) return null;
      const start=sections[index].index;
      const end=index+1<sections.length?sections[index+1].index:source.length;
      return {id,start,source:source.slice(start,end)};
    };
    const expectedWalkthroughPaths=primaryPaths.length>1?primaryPaths.map(p=>p.id).sort():[];
    const actualWalkthroughPaths=(walkthroughValue?.paths||[]).map(p=>p.id).sort();
    if(JSON.stringify(actualWalkthroughPaths)!==JSON.stringify(expectedWalkthroughPaths)) fail('InteractiveWalkthrough paths must match the primary setupPlan paths; secondary alternatives must not appear as choices');
    if(!walkthroughValue) fail('A primary setup method requires an InteractiveWalkthrough');
    if (walkthroughValue?.mode==='preview' && (
      walkthroughValue.writtenPaths.length!==primaryPaths.length ||
      primaryPaths.some((method,index)=>method.link?.href!==walkthroughValue.writtenPaths[index]?.href)
    )) fail('Setup preview written links must match the primary setup paths');
    const methodsInArticleOrder = primaryPaths.map(method => ({ method, section: methodSectionFor(method.link?.href) }))
      .sort((a, b) => (a.section?.start ?? Infinity) - (b.section?.start ?? Infinity));
    const seenBlockers = new Set();
    for(const { method, section } of methodsInArticleOrder) {
      if(!section) {fail(`Setup path ${method.id} needs a link to its method section`);continue;}
      const stepSections=[...section.source.matchAll(/<section\b(?=[^>]*\bclassName=["']guide-step-section["'])[^>]*>[\s\S]*?<\/section>/g)];
      const articleSteps=[];
      for(const stepSection of stepSections) {
        const title=stepSection[0].match(/<strong\b(?=[^>]*\bclassName=["']guide-step__title["'])[^>]*>\s*Step\s+(\d+)\s*:\s*([^<]+)<\/strong>/);
        if(!title) continue;
        const accessNotes = [...stepSection[0].matchAll(accessNotePattern)].map(note => {
          unmatchedAccessNotes.delete(section.start + stepSection.index + note.index);
          return note[2].match(/\btext\s*=\s*(["'])([\s\S]*?)\1/)?.[2].trim();
        });
        articleSteps.push({number:title[1],title:title[2].trim(),hasImage:/<GuideImage\b/.test(stepSection[0]),accessNotes});
      }
      const timelineSteps=(method.steps||[]).filter(step=>step.kind!=='provider');
      if(articleSteps.length!==timelineSteps.length) fail(`Primary path ${method.id} has ${articleSteps.length} numbered guide steps but ${timelineSteps.length} action timeline items`);
      for(let i=0;i<Math.min(articleSteps.length,timelineSteps.length);i++) {
        if(articleSteps[i].number!==String(timelineSteps[i].number)||articleSteps[i].title!==timelineSteps[i].title) fail(`Primary path ${method.id} step ${i+1} must match its timeline number and title`);
        const blocker=typeof timelineSteps[i].screenshotBlocker==='string'?timelineSteps[i].screenshotBlocker.trim():'';
        if(!articleSteps[i].hasImage&&!blocker) fail(`Primary path ${method.id} step ${articleSteps[i].number} needs an inline GuideImage or a documented screenshotBlocker`);
        const { accessNotes } = articleSteps[i];
        if (accessNotes.length && (!blocker || accessNotes[0] !== blocker)) {
          fail(`Primary path ${method.id} step ${articleSteps[i].number} has an ACCESS REQUIRED note that must match its screenshotBlocker`);
        }
        if (accessNotes.length > 1 || (accessNotes.length && seenBlockers.has(blocker))) {
          fail(`Primary path ${method.id} step ${articleSteps[i].number} repeats an ACCESS REQUIRED note or places it after the first affected step`);
        }
        if (blocker) seenBlockers.add(blocker);
      }
    }
  }
  if (unmatchedAccessNotes.size) fail('Place ACCESS REQUIRED notes inside their first affected numbered primary setup step.');
  return {ok:errors.length===0, errors, images:[...images], frontmatter:front, source};
}
