import assert from "node:assert/strict";
import test from "node:test";

import {
  findPendingProductionDeployments,
  isExpectedProductionDeploymentActive,
} from "./cloudflare-pages-production-logic.mjs";

test("previous terminal production deployments do not block a new upload", () => {
  const deployments = ["success", "failure", "canceled", "skipped"].map((status) => ({
    latest_stage: { name: "deploy", status },
  }));
  deployments.push({ is_skipped: true, latest_stage: { status: "active" } });

  assert.deepEqual(findPendingProductionDeployments(deployments), []);
});

test("prior active and idle production deployments block a new upload", () => {
  const active = { id: "active", latest_stage: { status: "active" } };
  const idle = { id: "idle", latest_stage: { status: "idle" } };
  const built = { id: "built", latest_stage: { name: "build", status: "success" } };

  assert.deepEqual(findPendingProductionDeployments([active, idle, built]), [active, idle, built]);
});

test("only the expected successful production deploy is considered active", () => {
  const deployment = {
    environment: "production",
    is_skipped: false,
    deployment_trigger: { metadata: { commit_hash: "new-sha" } },
    latest_stage: { name: "deploy", status: "success" },
  };

  assert.equal(isExpectedProductionDeploymentActive(deployment, "new-sha"), true);
  assert.equal(isExpectedProductionDeploymentActive(deployment, "older-sha"), false);
  assert.equal(
    isExpectedProductionDeploymentActive(
      { ...deployment, latest_stage: { name: "deploy", status: "active" } },
      "new-sha",
    ),
    false,
  );
});
