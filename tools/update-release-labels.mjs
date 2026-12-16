import { appendFileSync } from "node:fs";

const READY_LABEL = "ready for release";
const RELEASED_LABEL = "released";
const REQUEST_TIMEOUT = 30000;

const repository =
  process.env.GITHUB_REPOSITORY || "sassoftware/vscode-sas-extension";

const token = process.env.GITHUB_TOKEN;
const apiUrl = process.env.GITHUB_API_URL || "https://api.github.com";

const releaseVersion = process.env.RELEASE_VERSION || "Not specified";

const dryRun = process.argv.includes("--dry-run");

const log = (message) => console.log(`[release-labels] ${message}`);

async function request(path, method = "GET", body) {
  const response = await fetch(`${apiUrl}/repos/${repository}${path}`, {
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  if (!response.ok) {
    throw new Error(
      `${method} ${path} failed (${response.status}): ${await response.text()}`,
    );
  }

  return response.status === 204 ? null : response.json();
}

async function getAllPages(path, showProgress = false) {
  const results = [];
  let page = 1;

  while (true) {
    const separator = path.includes("?") ? "&" : "?";

    if (showProgress) {
      log(`Fetching page ${page}...`);
    }

    const data = await request(`${path}${separator}per_page=100&page=${page}`);

    results.push(...data);

    if (showProgress) {
      log(`Fetched ${results.length} items so far`);
    }

    if (data.length < 100) {
      break;
    }

    page++;
  }

  return results;
}

async function getReadyForReleasePullRequests() {
  log(`Fetching closed items with "${READY_LABEL}" label...`);

  const items = await getAllPages(
    `/issues?state=closed&labels=${encodeURIComponent(READY_LABEL)}`,
    true,
  );

  // Ignore issues and retain only pull requests.
  const candidates = items.filter((item) => item.pull_request);

  log(`Closed items identified: ${items.length}`);
  log(`Pull request candidates: ${candidates.length}`);
  log("Verifying pull request merge status...");

  const pullRequests = [];

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];

    const pr = await request(`/pulls/${item.number}`);

    // Only include pull requests merged into main.
    if (
      pr.merged_at &&
      pr.base.ref === "main" &&
      pr.labels.some((label) => label.name === READY_LABEL)
    ) {
      pullRequests.push(pr);
    }

    const processed = i + 1;

    if (processed % 25 === 0 || processed === candidates.length) {
      log(
        `Verified ${processed}/${candidates.length} PRs (${pullRequests.length} eligible)`,
      );
    }
  }

  return pullRequests.sort((a, b) => a.number - b.number);
}

async function updateLabels(pr) {
  // Reuse previously fetched labels during dry runs.
  if (dryRun) {
    return pr.labels.some((label) => label.name === READY_LABEL)
      ? "Would update"
      : "Skipped";
  }

  // Fetch the latest labels before performing actual updates.
  const labels = await getAllPages(`/issues/${pr.number}/labels`);

  const labelNames = labels.map((label) => label.name);

  if (!labelNames.includes(READY_LABEL)) {
    return "Skipped";
  }

  // Add the released label before removing the existing label.
  if (!labelNames.includes(RELEASED_LABEL)) {
    await request(`/issues/${pr.number}/labels`, "POST", {
      labels: [RELEASED_LABEL],
    });
  }

  await request(
    `/issues/${pr.number}/labels/${encodeURIComponent(READY_LABEL)}`,
    "DELETE",
  );

  return "Updated";
}

function writeSummary(results) {
  const updated = results.filter(
    (result) => result.status === "Updated",
  ).length;

  const planned = results.filter(
    (result) => result.status === "Would update",
  ).length;

  const skipped = results.filter(
    (result) => result.status === "Skipped",
  ).length;

  const failed = results.filter((result) => result.status === "Failed").length;

  const summary = [
    "## Post-Release Label Update",
    "",
    `- **Release version:** ${releaseVersion}`,
    `- **Mode:** ${dryRun ? "Dry run" : "Live"}`,
    "",
    "| Metric | Count |",
    "| --- | ---: |",
    `| PRs identified | ${results.length} |`,
    `| Labels updated | ${updated} |`,
    `| Would update | ${planned} |`,
    `| Skipped | ${skipped} |`,
    `| Failed | ${failed} |`,
    "",
    "| Pull request | Status |",
    "| --- | --- |",
    ...results.map(
      ({ number, status }) =>
        `| [#${number}](https://github.com/${repository}/pull/${number}) | ${status} |`,
    ),
    "",
  ].join("\n");

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }

  log("----------------------------------------");
  log(`PRs identified: ${results.length}`);
  log(`Labels updated: ${updated}`);
  log(`Would update: ${planned}`);
  log(`Skipped: ${skipped}`);
  log(`Failed: ${failed}`);
  log("----------------------------------------");

  return failed;
}

async function main() {
  if (!token) {
    throw new Error("GITHUB_TOKEN is required.");
  }

  log(`Release version: ${releaseVersion}`);

  if (dryRun) {
    log("Dry-run mode enabled. No labels will be modified.");
  }

  // Validate the target label only during actual updates.
  if (!dryRun) {
    log(`Validating "${RELEASED_LABEL}" label...`);

    await request(`/labels/${encodeURIComponent(RELEASED_LABEL)}`);
  }

  const pullRequests = await getReadyForReleasePullRequests();

  log(`Pull requests identified: ${pullRequests.length}`);

  if (pullRequests.length === 0) {
    log("No eligible pull requests found.");
  } else {
    log(dryRun ? "Previewing label updates..." : "Updating release labels...");
  }

  const results = [];

  for (const pr of pullRequests) {
    try {
      const status = await updateLabels(pr);

      log(`#${pr.number}: ${status}`);

      results.push({
        number: pr.number,
        status,
      });
    } catch (error) {
      console.error(`[release-labels] #${pr.number}: ${error.message}`);

      results.push({
        number: pr.number,
        status: "Failed",
      });
    }
  }

  const failed = writeSummary(results);

  if (failed > 0) {
    process.exitCode = 1;
    return;
  }

  log(
    dryRun
      ? "Dry run completed successfully."
      : "Release label update completed successfully.",
  );
}

main().catch((error) => {
  console.error(`[release-labels] ${error.message}`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Post-Release Label Update\n\n❌ ${error.message}\n`,
    );
  }

  process.exitCode = 1;
});
