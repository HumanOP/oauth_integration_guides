import { readFile } from 'node:fs/promises';
import { config } from './config.js';

// Request submissions already contain the stable toolkit ID selected from the
// frontend catalog. Use the checked-in snapshot here instead of requiring a
// live Composio lookup for every submission.
export async function findCatalogProvider(input, settings=config) {
  let catalog;
  try { catalog=JSON.parse(await readFile(settings.catalogPath,'utf8')); }
  catch(error) { if(error.code==='ENOENT') return null; throw Error('Local toolkit catalog is unavailable'); }
  if(!Array.isArray(catalog.toolkits)) throw Error('Local toolkit catalog is invalid');
  const entry=catalog.toolkits.find(item=>item?.id===input||item?.slug===input);
  if(!entry) return null;
  if(typeof entry.id!=='string'||typeof entry.slug!=='string'||typeof entry.name!=='string') throw Error('Local toolkit catalog entry is invalid');
  return {id:entry.id,slug:entry.slug,name:entry.name};
}
