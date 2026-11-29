import { readFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { compile } from '@mdx-js/mdx';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parseExpressionAt } from 'acorn';
import { repo } from './config.js';
import { isWalkthroughImage, isWalkthroughStage } from './build-walkthrough.js';
import { primarySetupPaths, primaryStageIds, readGuideSteps, readLiteral, readSetupPlan } from './guide-layout.js';
function hasInstructionText(node) {
  return (node.type==='text' && Boolean(node.value.trim())) ||
    Boolean(node.children?.some(hasInstructionText));
}

const contract=path.join(repo,'packages/guide-contract/v1');
const guideActors=new Set(['manual','agent','mixed','review']);
const followUpSections=new Set(['troubleshooting','production-readiness']);
function setupPlanSchemaIssues(errors) {
  const issues = [];
  for (const { instancePath, schemaPath, keyword, params, message } of errors) {
    // Report the rule that describes the choice, rather than every rejected branch.
    if (keyword === 'if' || /^#\/(?:\$defs\/step\/)?oneOf\/\d/.test(schemaPath) || /^#\/anyOf\/\d/.test(schemaPath)) continue;
    const fields = instancePath.split('/').slice(1);
    if (keyword === 'required') fields.push(params.missingProperty);
    const target = 'setupPlan' + fields.map(field => /^\d+$/.test(field) ? `[${field}]` : `.${field}`).join('');
    if (target === 'setupPlan' && keyword === 'additionalProperties' && params.additionalProperty === 'legend') {
      issues.push({ rule: 'SETUP_LEGEND_OVERRIDE', target: 'setupPlan.legend', expected: 'Omit setupPlan.legend and explain actor requirements in the relevant steps.' });
      continue;
    }
    let expected = message;
    if (keyword === 'required') expected = 'Add this required field.';
    // An unknown key can contain arbitrary input. Log its containing object.
    if (keyword === 'additionalProperties') expected = 'Remove fields that are absent from the schema for this object.';
    if (keyword === 'enum') expected = `Use one of: ${params.allowedValues.join(', ')}.`;
    if (keyword === 'const') expected = `Use ${JSON.stringify(params.allowedValue)}.`;
    if (keyword === 'oneOf') expected = 'Use exactly one of estimate, reviewEstimateRef, or unknownEstimate (true for a provider wait).';
    if (keyword === 'anyOf') expected = 'Include paths, permissionReview, or both.';
    if (keyword === 'type' && /^setupPlan\.paths\[\d+\]\.steps\[\d+\]\.number$/.test(target)) expected = 'Use a string step number, such as "1".';
    issues.push({ rule: 'SETUP_PLAN_SCHEMA', target, expected });
  }
  return issues;
}
export function validateReviewEstimateLinks(plan) {
  const errors=[];
  const review=plan?.permissionReview;
  const routes=plan?.paths ?? [];
  if (!review) {
    for (const route of routes) for (const step of route.steps ?? []) {
      if (step.reviewEstimateRef) errors.push(`Review estimate reference in ${route.id} has no permission review.`);
      if (step.unknownEstimate && step.kind !== 'provider') errors.push(`Unknown duration is only valid for provider wait "${step.title}".`);
    }
    return errors;
  }
  const sets=review.estimateSets ?? [];
  const setById=new Map();
  const linkedSets=new Set();
  for (const estimateSet of sets) {
    if (setById.has(estimateSet.id) || estimateSet.id === review.id) errors.push(`Duplicate permission review estimate identifier "${estimateSet.id}".`);
    setById.set(estimateSet.id,estimateSet);
    const permissionIndexes=estimateSet.permissionIds.map(id=>review.permissions.findIndex(permission=>permission.id===id));
    if (permissionIndexes.some(index=>index<0)) errors.push(`Permission review estimate set "${estimateSet.id}" references an unknown permission.`);
    else if (permissionIndexes.some((index,i)=>i>0&&index<=permissionIndexes[i-1])) errors.push(`Permission review estimate set "${estimateSet.id}" must list a canonical ordered permission subset.`);
    const missing=estimateSet.permissionIds.filter(id=>!review.permissions.find(permission=>permission.id===id)?.approvalEstimate);
    if (missing.length) errors.push(`Estimate set "${estimateSet.id}" needs approvalEstimate for every listed permission. Missing: ${missing.join(', ')}.`);
    const applicable=estimateSet.appliesToPathIds ?? review.appliesToPathIds ?? [];
    for (const pathId of applicable) {
      if (!routes.some(path=>path.id===pathId)) errors.push(`Estimate set "${estimateSet.id}" references unknown path "${pathId}".`);
      else if (review.appliesToPathIds?.length && !review.appliesToPathIds.includes(pathId)) errors.push(`Estimate set "${estimateSet.id}" is outside the permission review's applicable paths.`);
    }
  }
  for (const route of plan.paths ?? []) for (const step of route.steps ?? []) {
    if (step.unknownEstimate && step.kind !== 'provider') errors.push(`Unknown duration is only valid for provider wait "${step.title}".`);
    if (!step.reviewEstimateRef) continue;
    const estimateSet=setById.get(step.reviewEstimateRef);
    const legacy=step.reviewEstimateRef===review.id&&review.estimateModel;
    if (!estimateSet && !legacy) {
      errors.push(`Invalid reviewEstimateRef in ${route.id} for step "${step.title}".`);
      continue;
    }
    if (step.kind!=='provider') errors.push(`Review estimate in ${route.id} must refer to a provider wait step.`);
    else if (estimateSet) linkedSets.add(estimateSet.id);
    if (legacy) {
      const missing=review.permissions.filter(permission=>!permission.approvalEstimate).map(permission=>permission.name);
      if (missing.length) errors.push(`Legacy review estimate in ${route.id} needs approvalEstimate for every permission in ${review.id}. Missing: ${missing.join(', ')}.`);
    }
    const applicable=estimateSet?.appliesToPathIds ?? review.appliesToPathIds ?? [];
    if (applicable.length && !applicable.includes(route.id)) errors.push(`Review estimate "${step.reviewEstimateRef}" is not applicable to path "${route.id}".`);
    if (estimateSet && !review.estimateModel) errors.push(`Estimate set "${estimateSet.id}" needs a shared estimateModel.`);
  }
  if (sets.length && !review.references?.length) errors.push(`Permission review "${review.id}" estimate sets need at least one visible source reference.`);
  for (const estimateSet of sets) {
    if (!linkedSets.has(estimateSet.id)) errors.push(`Permission review estimate set "${estimateSet.id}" needs a linked provider wait.`);
  }
  return errors;
}
export function validateEstimateBounds(plan) {
  const issues=[];
  const add=(range,target)=> {
    if (Number.isFinite(range?.low) && Number.isFinite(range?.high) && range.high < range.low) {
      issues.push({rule:'ESTIMATE_RANGE_INVERTED',target,expected:'Set the lower bound (low) to a number less than or equal to the upper bound (high).'});
    }
  };
  for (const [pathIndex,route] of (plan?.paths ?? []).entries()) {
    for (const [stepIndex,step] of (route.steps ?? []).entries()) {
      add(step.estimate,`setupPlan.paths[${pathIndex}].steps[${stepIndex}].estimate`);
    }
  }
  for (const [index,permission] of (plan?.permissionReview?.permissions ?? []).entries()) {
    add(permission.approvalEstimate,`setupPlan.permissionReview.permissions[${index}].approvalEstimate`);
  }
  return issues;
}
export async function validatePackage(dir,slug,{ noUiSteps = [], documentedSteps = [], authoredOnly = false, textOnly = false, resolveEvidence } = {}) {
  const errors=[], issues=[];
  const fail=(message, rule, expected, target)=> {
    errors.push(message);
    if (rule) issues.push({rule, expected, target});
  };
  const failRequirement=(expected, rule='GUIDE_REQUIREMENT') => fail(expected, rule, expected);
  const guide=path.join(dir,'guide.mdx');
  if (!(await lstat(dir)).isDirectory()) throw Error('Candidate directory must be a real directory');
  const entries=await readdir(dir,{withFileTypes:true}); if(entries.some(e=>!['guide.mdx','images'].includes(e.name)||e.isSymbolicLink())) failRequirement('Package may contain only guide.mdx and images/');
  const guideEntry=entries.find(e=>e.name==='guide.mdx');
  if(!guideEntry||!guideEntry.isFile()||guideEntry.isSymbolicLink()) return {ok:false,errors:['Missing or invalid guide.mdx'],images:[],source:''};
  const source=await readFile(guide,'utf8'); const m=source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/); if(!m) throw new SyntaxError('Missing YAML frontmatter');
  let front; try {front=YAML.parse(m[1],{uniqueKeys:true});} catch(e) {throw new SyntaxError(`Invalid frontmatter: ${e.message}`);}
  const ajv=new Ajv2020({allErrors:true,strict:false}); addFormats(ajv);
  const frontSchema=JSON.parse(await readFile(path.join(contract,'guide-frontmatter.schema.json'),'utf8')); const check=ajv.compile(frontSchema); if(!check(front)) fail(`Frontmatter: ${ajv.errorsText(check.errors)}`, 'FRONTMATTER_SCHEMA', 'Match the guide frontmatter schema.', 'frontmatter');
  if(front?.draft!==true) failRequirement('Candidate must have draft: true');
  const body=source.slice(m[0].length);
  let structure={steps:[],screenshots:[],accessNotes:[]};
  try {
    await compile(body);
    structure=readGuideSteps(body);
  } catch(e) {fail(`MDX: ${e.message}`, 'INVALID_GUIDE_MDX', 'Fix the MDX syntax.', undefined);}
  const headings=[...source.matchAll(/<h([23])\b[^>]*\bid=["']([^"']+)["'][^>]*>/g)];
  const walkthroughs=[...source.matchAll(/<InteractiveWalkthrough\b([\s\S]*?)\/>/g)];
  if (textOnly && (walkthroughs.length || structure.screenshots.length)) {
    fail('Text-only lane candidates must not include screenshots or an interactive walkthrough.',
      'TEXT_LANE_VISUAL_CONTENT', 'Remove GuideImage and InteractiveWalkthrough content from the text-only candidate.');
  }
  if([...source.matchAll(/<InteractiveWalkthrough\b/g)].length!==walkthroughs.length) failRequirement('InteractiveWalkthrough must be self-closing with literal steps');
  if(walkthroughs.length>1) failRequirement('Only one InteractiveWalkthrough is supported');
  const images=new Set();
  const walkthroughImages=new Map(), pathAnchors=[];
  let walkthroughValue=null;
  for(const match of walkthroughs) {
    const attrs=match[1];
    const id=attrs.match(/\bid\s*=\s*["']([^"']+)["']/)?.[1];
    const title=attrs.match(/\btitle\s*=\s*["']([^"']+)["']/)?.[1];
    const mode=attrs.match(/\bmode\s*=\s*["']([^"']+)["']/)?.[1];
    if(id!=='interactive-walkthrough'||!title?.trim()) failRequirement('InteractiveWalkthrough needs id="interactive-walkthrough" and a title');
    if (/\bmode\s*=/.test(attrs) && !['preview', 'walkthrough'].includes(mode)) failRequirement('Invalid walkthrough mode');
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
      if (/\bwrittenPaths\s*=/.test(attrs)) throw Error('Use the in-player route chooser for setup links. Remove writtenPaths.');
      walkthroughValue={paths};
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
        if(!step || typeof step!=='object' || typeof step.image!=='string' || !step.image.startsWith(prefix) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.svg$/.test(step.image.slice(prefix.length)) || typeof step.alt!=='string' || !step.alt.trim() || typeof step.title!=='string' || !step.title.trim() || (step.fit!==undefined && !['contain','cover'].includes(step.fit))) {failRequirement('Invalid walkthrough image path, alt text, title, or fit');continue;}
        images.add(step.image.slice(prefix.length));
        if(step.actor!==undefined&&!guideActors.has(step.actor)) fail(`Invalid walkthrough role: ${step.image}`);
        const prior=walkthroughImages.get(step.image);
        if(prior&&(prior.title!==step.title||prior.actor!==step.actor)) fail(`Inconsistent walkthrough title or role: ${step.image}`, 'WALKTHROUGH_IMAGE_METADATA', 'Use the same title and actor for repeated references to this image.', step.image);
        walkthroughImages.set(step.image,step);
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
  if(missingH2||missingWalkthrough||invalidTocTarget||outOfOrder) {
    const target = headingTargets.find(heading=>heading.level===2&&!tocEntries.includes(heading.id))?.id ??
      (missingWalkthrough ? 'interactive-walkthrough' : undefined) ??
      tocEntries[tocTargets.findIndex((heading,index)=>!heading ||
        (index>0 && tocTargets[index-1]?.index>heading.index))];
    fail('TOC IDs must match walkthrough and h2 section IDs, with selected h3 stages in document order',
      'TOC_TARGET_MISMATCH', 'List the walkthrough, sections, and selected stages in document order.', target);
  }
  if(new Set(tocEntries).size!==tocEntries.length) failRequirement('Duplicate TOC IDs');
  if(new Set(headingTargets.map(target=>target.id)).size!==headingTargets.length) failRequirement('Duplicate section IDs');
  for(const heading of headings.filter(match=>match[1]==='2')) {const id=heading[2]; const escaped=id.replace(/[.*+?^\{\}()|[\]\\]/g,'\\$&'); if(!new RegExp(`<section\\b[^>]*className=["']guide-content-section["'][^>]*aria-labelledby=["']${escaped}["'][^>]*>\\s*<h2\\b`).test(source)) fail(`Heading ${id} must start its labelled guide-content-section`);}
  const ids=new Set([...source.matchAll(/\bid=["']([^"']+)["']/g)].map(x=>x[1])); for(const m of source.matchAll(/(?:href=["']#|\]\(#)([A-Za-z0-9._:-]+)/g)) if(!ids.has(m[1])) fail(`Unresolved anchor #${m[1]}`, 'UNRESOLVED_ANCHOR', 'Link to an existing guide heading or step.', m[1]);
  for(const id of pathAnchors) if(!ids.has(id)) fail(`Unresolved walkthrough path #${id}`, 'WALKTHROUGH_PATH_TARGET', 'Link to an existing written setup section.', id);
  if (/<br\s*\/?\s*>|\bstyle\s*=|<p>\s*<\/p>/i.test(source)) failRequirement('Disallowed spacer or inline style');
  const inlineImages=new Set(), actionableImages=new Set();
  const expectsPlayer=structure.screenshots.some(image=>isWalkthroughImage(image)&&image.path!=='shared');
  for(const {src, alt, title, stage, actor, sourceKind='capture', attribution, path: walkthroughPath} of structure.screenshots) {
    const prefix=`/images/article/${slug}/`;
    if(typeof src!=='string'||!src.startsWith(prefix)||!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.svg$/.test(src.slice(prefix.length))||
       typeof alt!=='string'||!alt.trim()||typeof title!=='string'||!title.trim()) {failRequirement('Invalid inline guide image path, alt text, or walkthroughTitle');continue;}
    if (!['capture','external'].includes(sourceKind)) fail(`Invalid sourceKind for ${src}`, 'GUIDE_IMAGE_SOURCE_KIND', 'Use sourceKind="external" for attributed references or omit it for captured screenshots.', src);
    if (attribution !== undefined && (typeof attribution !== 'string' || !attribution.trim())) fail(`Invalid attribution for ${src}`, 'GUIDE_IMAGE_ATTRIBUTION', 'Use a short, non-empty attribution string.', src);
    if (sourceKind !== 'external' && attribution !== undefined) fail(`Attribution is only supported for external references: ${src}`, 'GUIDE_IMAGE_ATTRIBUTION', 'Set sourceKind="external" when adding attribution.', src);
    if (sourceKind === 'external' && (!stage || stage === 'navigation' || !isWalkthroughStage(stage) || !walkthroughPath || walkthroughPath === 'shared')) fail(`External reference needs a setup route and actionable visual stage to appear in the walkthrough: ${src}`, 'EXTERNAL_IMAGE_WALKTHROUGH', 'Set walkthroughPath to the setup route ID and walkthroughStage to the matched actionable visual stage.', src);
    const name=src.slice(prefix.length);
    inlineImages.add(name);
    if (stage!==undefined && !isWalkthroughStage(stage)) fail(`Invalid walkthroughStage for ${src}`, 'WALKTHROUGH_IMAGE_STAGE', 'Use a supported walkthrough stage.', src);
    if (!isWalkthroughImage({ sourceKind, stage })) continue;
    actionableImages.add(name);
    if (authoredOnly || (!expectsPlayer && !walkthroughs.length)) continue;
    const slide=walkthroughImages.get(src);
    if(slide?.title!==title) fail(`Inline image is missing from walkthrough or has a different title: ${src}`, 'WALKTHROUGH_IMAGE_TITLE', 'Use the inline image and its walkthrough title in the generated player.', src);
    else if(slide.actor!==actor) fail(`Walkthrough role must match its written step: ${src}`, 'WALKTHROUGH_IMAGE_ACTOR', 'Match the walkthrough actor to its written step.', src);
  }
  for(const image of images) if(!actionableImages.has(image)) fail(`Walkthrough image is not present in guide as an actionable screenshot: ${image}`);
  for(const image of inlineImages) images.add(image);
  if(/!\[[^\]]*\]\(|<img\b/i.test(source)) failRequirement('Use GuideImage for guide screenshots');
  if (!authoredOnly) {
    let files=[];
    try {
      const imageDir=path.join(dir,'images');
      if(!(await lstat(imageDir)).isDirectory()) throw Error('Invalid directory');
      files=await readdir(imageDir,{withFileTypes:true});
    } catch(error) {
      if (error.code!=='ENOENT'||images.size) failRequirement('Missing or invalid images directory');
    }
    for(const file of files) {if(!file.isFile() || !images.has(file.name)) fail(`Unexpected image file: ${file.name}`, 'UNREFERENCED_IMAGE', 'Include only images referenced by the guide.', file.name);}
    for(const image of images) {
      if(!files.some(f=>f.name===image&&f.isFile())) {fail(`Missing image: ${image}`, 'MISSING_IMAGE', 'Provide the referenced SVG image.', image);continue;}
      const data=await readFile(path.join(dir,'images',image)); const svg=data.toString('utf8');
      if(data.length<100||data.length>30*1024*1024||!/^<svg\s/.test(svg)) {fail(`Invalid SVG: ${image}`, 'INVALID_IMAGE_FORMAT', 'Provide a valid SVG within the size limit.', image);continue;}
      if(!/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg)||!/width="1600"/.test(svg)||!/height="900"/.test(svg)||!/viewBox="0 0 1600 900"/.test(svg)||!/<image\b[^>]*href="data:image\/png;base64,[A-Za-z0-9+/=]+"/.test(svg)) fail(`SVG is missing its expected embedded 1600x900 screenshot: ${image}`, 'MISSING_EMBEDDED_CAPTURE', 'Embed the screenshot in the expected 1600×900 SVG.', image);
      if(/<script\b|<foreignObject\b|\bon[a-z]+\s*=|(?:href|xlink:href)="https?:\/\/|url\(\s*['"]?https?:/i.test(svg)) fail(`Unsafe SVG content: ${image}`, 'UNSAFE_IMAGE_CONTENT', 'Use a self-contained SVG without script or remote resources.', image);
    }
  }
  let setupPlanValue=null, setupPlanInvalid=false;
  try { setupPlanValue=readSetupPlan(body); }
  catch {
    setupPlanInvalid=true;
    fail('Use a literal setupPlan object.', 'INVALID_SETUP_PLAN', 'Use a literal setupPlan object.', 'setupPlan');
  }
  if(setupPlanValue!==null) {
    try {
      const validate=ajv.compile(JSON.parse(await readFile(path.join(contract,'setup-plan.schema.json'),'utf8')));
      if(!validate(setupPlanValue)) {
        setupPlanInvalid=true;
        for (const { rule, target, expected } of setupPlanSchemaIssues(validate.errors)) {
          fail(`${target}: ${expected}`, rule, expected, target);
        }
        setupPlanValue=null;
      }
      else {
        for (const error of validateReviewEstimateLinks(setupPlanValue)) fail(`Setup plan: ${error}`,'REVIEW_ESTIMATE_LINK','Use a canonical, fully estimated permission subset for linked provider waits.','setupPlan');
        for (const issue of validateEstimateBounds(setupPlanValue)) fail(issue.expected,issue.rule,issue.expected,issue.target);
        for (const route of setupPlanValue.paths ?? []) {
          for (const step of route.steps) {
            const mode = step.kind === 'provider' ? 'elapsed' : 'active';
            if (step.estimate && step.estimate.mode !== mode) {
              fail(`Timeline step "${step.title}" in ${route.id} must use a ${mode} estimate.`);
            }
          }
        }
      }
    } catch(e) {fail(`Setup plan: ${e.message}`);}
  } else if (!setupPlanInvalid && (/<SetupPlan\b/.test(source) || structure.steps.length || /className=["']guide-step-section["']/.test(source))) {
    setupPlanInvalid=true;
    fail('The guide requires static setupPlan data.', 'INVALID_SETUP_PLAN', 'Add a literal setupPlan object.', 'setupPlan');
  }

  const stageTargets=tocTargets.filter(target=>target?.level===3);
  if (!setupPlanInvalid && stageTargets.length) {
    try {
      const eligibleStages=primaryStageIds(body,setupPlanValue);
      for (const target of stageTargets) {
        if (!eligibleStages.has(target.id)) fail(`TOC stage #${target.id} must be a direct h3 inside a primary method section`, 'TOC_STAGE_INELIGIBLE', 'Place the stage heading directly inside its primary method section.', target.id);
      }
    } catch {
      failRequirement('Cannot validate TOC stages in invalid guide MDX');
    }
  }

  if (/<Note\b(?=[^>]*\blabel\s*=\s*(["'])SCREENSHOT LIMITATION:\1)/.test(body)) {
    failRequirement('Remove SCREENSHOT LIMITATION notes. Keep capture details in the handoff and use ACCESS REQUIRED only for reader access blockers.');
  }

  const timelinePaths=Array.isArray(setupPlanValue?.paths)?setupPlanValue.paths:[];
  const primaryPaths=primarySetupPaths(setupPlanValue);
  if (resolveEvidence && setupPlanValue && !issues.some(issue=>issue.rule==='INVALID_GUIDE_MDX')) {
    const evidence = await resolveEvidence();
    noUiSteps = evidence?.noUiSteps ?? [];
    documentedSteps = evidence?.documentedSteps ?? [];
  }
  const primarySections=new Set(primaryPaths.map(method=>method?.link?.href?.slice(1)));
  const timelineSections=timelinePaths.map(method=>method?.link?.href?.slice(1));
  const routeSections=new Set([...timelineSections, ...structure.steps.map(step=>step.sectionId)]
    .filter(id=>!followUpSections.has(id)));
  const firstFollowUp=headingTargets.find(heading=>heading.level===2 && followUpSections.has(heading.id));
  if(firstFollowUp) {
    const laterRoute=headingTargets.find(heading=>heading.level===2 && heading.index>firstFollowUp.index && routeSections.has(heading.id));
    if(laterRoute) fail(`Put #${firstFollowUp.id} after the setup routes, including #${laterRoute.id}.`,
      'FOLLOW_UP_SECTION_ORDER', 'Place Troubleshooting and Production readiness after the setup routes.', firstFollowUp.id);
  }
  for(const id of timelineSections) {
    if(followUpSections.has(id)) fail(`The setup timeline cannot target follow-up section #${id}.`,
      'FOLLOW_UP_SECTION_ROUTE', 'Link the timeline to a setup route before the follow-up sections.', id);
  }
  const stepsBySection=new Map();
  const stepIds=new Set(headingTargets.map(target=>target.id));
  for (const step of structure.steps) {
    const title=typeof step.title==='string' && step.title.match(/^Step (\d+): (\S.*)$/);
    if (!title) failRequirement('Give each GuideStep a literal title in the form "Step 1: Action".');
    if (typeof step.id!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(step.id)||stepIds.has(step.id)) {
      fail(`Give each GuideStep a unique kebab-case ID: ${step.id ?? '(missing)'}`);
    }
    stepIds.add(step.id);
    if (!guideActors.has(step.actor)) fail(`GuideStep ${step.id} needs a literal manual, agent, mixed, or review actor.`);
    if (step.nested||!step.inStepList) fail(`Place GuideStep ${step.id} in a guide-step-list beside the other steps, with each step closed before the next.`);
    if (!step.sectionId || !headingTargets.some(target=>target.level===2&&target.id===step.sectionId)) {
      fail(`GuideStep ${step.id} must belong to a labeled route section.`);
    }
    if (followUpSections.has(step.sectionId)) {
      fail(`GuideStep ${step.id} belongs to a setup route, outside #${step.sectionId}.`,
        'FOLLOW_UP_SECTION_STEP', 'Move numbered setup actions into the applicable route and link to them from the follow-up section.', step.id);
    }
    const primary=primarySections.has(step.sectionId);
    if (!setupPlanInvalid && step.variant!==(primary?'primary':'secondary')) {
      const variant=primary?'primary':'secondary';
      fail(`GuideStep ${step.id} must use the ${variant} variant for route #${step.sectionId}.`, 'STEP_ROUTE_VARIANT',
        `Use the ${variant} layout for these route steps.`, step.id);
    }
    const details=step.children.filter(node=>node.attributes?.some(attr=>attr.name==='slot'&&attr.value==='details'));
    if (details.length>1||primary&&details.length) fail(`GuideStep ${step.id} may use one details slot in a secondary route.`,
      'STEP_DISCLOSURE_SLOT', primary?'Put the instructions and images in the primary step body.':'Use one supporting details slot.', step.id);
    const core=step.children.filter(node=>!details.includes(node));
    if (!core.some(hasInstructionText)) fail(`GuideStep ${step.id} needs a visible instruction in its default slot.`);
    if (details.some(node=>!node.children?.length)) fail(`GuideStep ${step.id} has an empty details slot.`);
    if (!stepsBySection.has(step.sectionId)) stepsBySection.set(step.sectionId, []);
    stepsBySection.get(step.sectionId).push({...step, number:title?.[1], actionTitle:title?.[2].trim()});
  }

  if (timelinePaths.length) {
    if (!authoredOnly && !textOnly && (expectsPlayer || walkthroughs.length)) {
      const expectedWalkthroughPaths=timelinePaths.length>1?timelinePaths.map(p=>p.id).sort():[];
      const actualWalkthroughPaths=(walkthroughValue?.paths||[]).map(p=>p.id).sort();
      if(JSON.stringify(actualWalkthroughPaths)!==JSON.stringify(expectedWalkthroughPaths)) failRequirement('InteractiveWalkthrough choices must match every setupPlan path when the guide has multiple routes');
      if(!walkthroughValue) failRequirement('The available setup screenshots require an InteractiveWalkthrough');
      for (const method of timelinePaths) {
        const option = walkthroughValue?.paths.find((item) => item.id === method.id);
        if (!option) continue;
        if (option.href !== method.link?.href) fail(`Walkthrough path ${method.id} must link to its setup section.`);
        const writtenOnly = method.walkthrough === 'written-only';
        if (writtenOnly === Boolean(option.steps.length)) {
          fail(`Walkthrough path ${method.id} must ${writtenOnly ? 'link to written steps only' : 'include visual steps'}.`);
        }
      }
    }
    if (expectsPlayer && timelinePaths.every((method) => method.walkthrough === 'written-only')) {
      failRequirement('At least one setup path must have visual walkthrough steps.');
    }
  }
  if (authoredOnly && !setupPlanInvalid) {
    for (const id of stepsBySection.keys()) {
      if (id && !followUpSections.has(id) && !timelineSections.includes(id)) {
        fail(`Setup route #${id} needs a timeline entry.`, 'TIMELINE_ROUTE_MISSING',
          'Add a setupPlan path linking to this route and timing each numbered action.', id);
      }
    }
  }
  if (timelinePaths.length) {
    const methodsBySection=new Map(timelinePaths.map(method=>[method.link?.href?.slice(1),method]));
    for (const heading of headingTargets.filter(target=>target.level===2)) {
      const method=methodsBySection.get(heading.id);
      if (!method) continue;
      methodsBySection.delete(heading.id);
      const articleSteps=stepsBySection.get(heading.id) ?? [];
      const allTimelineSteps=method.steps||[];
      const timelineSteps=allTimelineSteps.filter(step=>step.kind!=='provider');
      if(articleSteps.length!==timelineSteps.length) fail(`Setup path ${method.id} has ${articleSteps.length} numbered GuideStep components but ${timelineSteps.length} action timeline items`);
      for(let i=0;i<Math.min(articleSteps.length,timelineSteps.length);i++) {
        const step=articleSteps[i], timed=timelineSteps[i];
        if(step.number!==String(timed.number)||step.actionTitle!==timed.title) fail(`Setup path ${method.id} step ${i+1} must match its timeline number and title`, 'TIMELINE_STEP_MISMATCH', 'Match the written step number and title to the timeline.', `${method.id}#step-${i+1}`);
        const requiredKind=step.actor;
        if(step.actor!=='review'&&requiredKind!==timed.kind) fail(`Setup path ${method.id} step ${step.number} must use timeline kind "${requiredKind}" for actor "${step.actor}"`, 'TIMELINE_ACTOR_MISMATCH', 'Match the timeline kind to the written step actor.', `${method.id}#step-${step.number}`);
        if (step.actor === 'review' && allTimelineSteps[allTimelineSteps.indexOf(timed) + 1]?.kind !== 'provider') {
          fail(`Setup path ${method.id} step ${step.number} triggers provider review and needs a Provider wait item immediately after it.`, 'PROVIDER_WAIT_REQUIRED', 'Add an elapsed provider wait after the review submission.', `${method.id}#step-${step.number}`);
        }
        const blocker=typeof timed.screenshotBlocker==='string'?timed.screenshotBlocker.trim():'';
        const matchesStep = evidence => evidence.routeId === method.id && evidence.stepId === step.id;
        const sourced = documentedSteps.some(matchesStep) || noUiSteps.some(matchesStep);
        if(method.role!=='secondary'&&!step.screenshots.length&&!blocker&&!sourced) fail(`Setup path ${method.id} step ${step.number} needs an illustration or sourced directions for a step without an image`, 'STEP_CAPTURE_REQUIRED', 'Provide a live capture, a matched external reference, or documented directions for the step.', `${method.id}#step-${step.number}`);
      }
    }
    for (const method of methodsBySection.values()) fail(`Setup path ${method.id} needs a link to its method section`);
  }
  const seenAccessNotes=new Set();
  for (const {text, stepId, inDetails} of structure.accessNotes) {
    if (!stepId || inDetails) failRequirement('Put each ACCESS REQUIRED note in the default slot of its first affected GuideStep.');
    if (typeof text!=='string'||!text.trim()) {
      failRequirement('Give each ACCESS REQUIRED note literal text that explains what access is needed and how to proceed.');
      continue;
    }
    const requirement=text.trim().replace(/\s+/g,' ');
    if (seenAccessNotes.has(requirement)) fail(`GuideStep ${stepId ?? '(outside a step)'} repeats an ACCESS REQUIRED note. Keep it at the first affected step.`);
    seenAccessNotes.add(requirement);
  }
  return {ok:errors.length===0, errors, issues, images:[...images], frontmatter:front, source};
}
