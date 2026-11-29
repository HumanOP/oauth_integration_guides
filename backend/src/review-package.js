import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { validatePackage } from './validate.js';
export async function inspectCandidate(dir, slug, evidence, options = {}) {
  const result = await validatePackage(dir, slug, {
    ...options,
    noUiSteps: evidence?.noUiSteps ?? [],
    documentedSteps: evidence?.documentedSteps ?? [],
    resolveEvidence: undefined,
  });
  if (!result.ok) throw Object.assign(Error(`Validation failed: ${result.errors.join('; ')}`), { issues: result.issues });
  const hash = createHash('sha256');
  const add = (name, data) => {const label=Buffer.from(name); const size=Buffer.alloc(8); size.writeBigUInt64BE(BigInt(data.length)); hash.update(label).update(Buffer.from([0])).update(size).update(data);};
  add('guide.mdx', Buffer.from(result.source));
  for (const name of [...result.images].sort()) add(`images/${name}`, await readFile(path.join(dir, 'images', name)));
  return {...result, sha256:hash.digest('hex')};
}
