import YAML from 'yaml';

const hotResearchSteps = ['investigate_documentation', 'compare_permissions_and_branches'];
const hotArticleSections = ['introduction', 'before_you_start', 'setup_paths', 'troubleshooting', 'production-readiness'];
const sharedAuthoringHeading = '## Shared guide artifact and evidence contract';

export function sharedAuthoringContract(source) {
  const start = source.indexOf(sharedAuthoringHeading);
  if (start < 0) throw Error(`Guide authoring contract is missing "${sharedAuthoringHeading}".`);
  const end = source.indexOf('\n## ', start + sharedAuthoringHeading.length);
  return source.slice(start, end < 0 ? undefined : end).trim();
}

function selectSections(sections, ids) {
  return ids.map(id => {
    const section = sections.find(entry => entry.id === id);
    if (!section) throw Error(`Hot guide handoff references missing spec section "${id}".`);
    return section;
  });
}

export function hotGuideSpec(source) {
  const { purpose, research, content } = YAML.parse(source);
  return YAML.stringify({
    purpose,
    research: {
      route_selection: research.route_selection,
      source_policy: research.source_policy,
      steps: selectSections(research.steps, hotResearchSteps),
    },
    content: {
      article_order: selectSections(content.article_order, hotArticleSections),
      writing: content.writing,
      timing_and_permissions: content.timing_and_permissions,
    },
  }, { lineWidth: 0 });
}

export function setupPlanSchemaForHotPrompt(source) {
  const schema = JSON.parse(source);
  if (!schema.$defs?.path?.properties?.requiresProviderSetup) {
    throw Error('Hot setup-plan projection must keep requiresProviderSetup for research coverage.');
  }
  delete schema.$defs.path.properties.walkthrough;
  delete schema.$defs.step.properties.screenshotBlocker;
  return JSON.stringify(schema, null, 2);
}
