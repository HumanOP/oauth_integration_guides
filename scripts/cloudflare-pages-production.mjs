import {
  findPendingProductionDeployments,
  isExpectedProductionDeploymentActive,
} from "./cloudflare-pages-production-logic.mjs";

const mode = process.argv[2];
if (mode !== "wait-for-clear" && mode !== "wait-for-current") {
  throw new Error("Use wait-for-clear or wait-for-current");
}

const required = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_PAGES_PROJECT",
];
if (mode === "wait-for-current") required.push("GITHUB_SHA", "PAGES_DEPLOY_STARTED_AT");
for (const name of required) {
  if (!process.env[name]) throw new Error(`${name} must be set`);
}

const timeoutMs = Number(process.env.PAGES_DEPLOY_WAIT_TIMEOUT_MS ?? 15 * 60 * 1000);
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
  throw new Error("PAGES_DEPLOY_WAIT_TIMEOUT_MS must be a positive integer");
}

const {
  CLOUDFLARE_API_TOKEN: token,
  CLOUDFLARE_ACCOUNT_ID: accountId,
  CLOUDFLARE_PAGES_PROJECT: project,
  GITHUB_SHA: expectedSha,
} = process.env;
const startedAt = Number(process.env.PAGES_DEPLOY_STARTED_AT) * 1000;
if (mode === "wait-for-current" && (!Number.isSafeInteger(startedAt) || startedAt <= 0)) {
  throw new Error("PAGES_DEPLOY_STARTED_AT must be a Unix timestamp in seconds");
}

const projectUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(project)}`;
const productionDeploymentsUrl = new URL(`${projectUrl}/deployments`);
productionDeploymentsUrl.searchParams.set("env", "production");
productionDeploymentsUrl.searchParams.set("per_page", "100");

async function getJson(url) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare Pages API request failed with HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (payload.success !== true) {
    throw new Error("Cloudflare Pages API returned an unsuccessful response");
  }
  return payload;
}

async function getAllProductionDeployments() {
  const deployments = [];
  let page = 1;
  while (true) {
    const url = new URL(productionDeploymentsUrl);
    url.searchParams.set("page", String(page));
    const payload = await getJson(url);
    if (!Array.isArray(payload.result)) {
      throw new Error("Cloudflare Pages returned an unexpected deployment list");
    }
    deployments.push(...payload.result);

    const totalPages = Number(payload.result_info?.total_pages);
    if (Number.isFinite(totalPages) && totalPages > 0) {
      if (page >= totalPages) break;
    } else if (payload.result.length < 100) {
      break;
    }
    page += 1;
  }
  return deployments;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const deadline = Date.now() + timeoutMs;
if (mode === "wait-for-clear") {
  const payload = await getJson(new URL(projectUrl));
  if (payload.result?.source?.config?.production_deployments_enabled === true) {
    throw new Error("Disable Cloudflare automatic production deployments before using the ordered uploader");
  }
  while (Date.now() < deadline) {
    const deployments = await getAllProductionDeployments();
    const pending = findPendingProductionDeployments(deployments);
    if (pending.length === 0) {
      console.log("No previous production deployments are pending.");
      process.exit(0);
    }
    console.log(`Waiting for ${pending.length} prior production deployment(s) to finish.`);
    await sleep(5000);
  }
  throw new Error("Timed out waiting for prior production deployments; refusing to upload");
}

const projectUrlObject = new URL(projectUrl);
while (Date.now() < deadline) {
  const payload = await getJson(projectUrlObject);
  const deployment = payload.result?.canonical_deployment;
  if (deployment) {
    // canonical_deployment is the project's current production deployment.
    const deployedSha = deployment.deployment_trigger?.metadata?.commit_hash;
    const createdAt = Date.parse(deployment.created_on ?? "");
    if (
      deployedSha &&
      deployedSha !== expectedSha &&
      Number.isFinite(createdAt) &&
      createdAt >= startedAt &&
      deployment.latest_stage?.status === "success"
    ) {
      throw new Error(`A different revision (${deployedSha}) became the canonical production deployment`);
    }
    if (deployedSha === expectedSha) {
      const status = deployment.latest_stage?.status;
      if (deployment.environment !== "production" || deployment.is_skipped) {
        throw new Error("The expected revision did not produce an active production deployment");
      }
      if (["failure", "canceled", "skipped"].includes(status)) {
        throw new Error(`Production deployment for ${expectedSha} ended with status ${status}`);
      }
      if (isExpectedProductionDeploymentActive(deployment, expectedSha)) {
        console.log(`Production deployment for ${expectedSha} is active at ${deployment.url}`);
        process.exit(0);
      }
    }
  }
  await sleep(5000);
}

throw new Error(`Timed out waiting for production deployment ${expectedSha} to activate`);
