const terminalDeploymentStatuses = new Set(["failure", "canceled", "skipped"]);

export function findPendingProductionDeployments(deployments) {
  return deployments.filter((deployment) => {
    if (deployment.is_skipped) return false;
    const { status, name } = deployment.latest_stage ?? {};
    if (terminalDeploymentStatuses.has(status)) return false;
    if (status === "success") return name !== "deploy";
    if (status === "idle" || status === "active") return true;
    throw new Error(`Unknown Pages deployment status ${String(status)}; refusing to upload`);
  });
}

export function isExpectedProductionDeploymentActive(deployment, expectedSha) {
  return (
    deployment?.environment === "production" &&
    deployment.is_skipped !== true &&
    deployment.deployment_trigger?.metadata?.commit_hash === expectedSha &&
    deployment.latest_stage?.name === "deploy" &&
    deployment.latest_stage?.status === "success"
  );
}
