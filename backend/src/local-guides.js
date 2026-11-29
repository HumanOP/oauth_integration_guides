import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { repo } from './config.js';
const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export async function findPublishedGuide(provider, cfg, guideDir = path.join(repo,'frontend/src/content/guides')) {
  const entries=await readdir(guideDir,{withFileTypes:true}); const matches=[];
  for(const entry of entries) {
    if(!entry.isFile() || !entry.name.endsWith('.mdx')) continue;
    const slug=entry.name.slice(0,-4); const source=await readFile(path.join(guideDir,entry.name),'utf8');
    const header=source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\s*\r?\n|$)/); if(!header) continue;
    const meta=YAML.parse(header[1]); if(meta?.draft !== false || typeof meta.title!=='string') continue;
    // A managed edition is available only after the publisher verifies its live marker.
    if (meta.guideVersion) continue;
    const extracted=meta.title.match(/^How to connect (.+?) to Composio(?:\b|$)/i)?.[1];
    if(normalize(slug)!==normalize(provider.id) && (!extracted || normalize(extracted)!==normalize(provider.name))) continue;
    const url=meta.destination==='internal' ? `${cfg.publicBase}/auth/${slug}` : meta.href || `https://composio.dev/auth/${slug}`;
    const parsed=new URL(url,cfg.publicBase); if(!['http:','https:'].includes(parsed.protocol)) throw Error('Invalid published guide URL');
    matches.push({provider_id:provider.id,slug,title:meta.title,url:parsed.href});
  }
  if(matches.length>1) throw Error('Multiple guides match this toolkit; resolve the mapping');
  return matches[0] || null;
}
