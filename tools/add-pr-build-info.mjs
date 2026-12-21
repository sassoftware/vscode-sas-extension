import fs from "node:fs";

const readme = fs.readFileSync("README.md", "utf8");

const repoUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`;
const prNumber = process.env.PR_NUMBER;
const commitSha = process.env.COMMIT_SHA;
const runNumber = process.env.GITHUB_RUN_NUMBER;
const runId = process.env.GITHUB_RUN_ID;
const timestamp = new Date().toUTCString().slice(5);

const info = [
  "## PR Build Information",
  "",
  "This build information is intended for development and testing only.",
  "",
  `- **Pull Request:** [#${prNumber}](${repoUrl}/pull/${prNumber})`,
  `- **PR Head Commit:** [${commitSha.slice(0, 7)}](${repoUrl}/pull/${prNumber}/commits/${commitSha})`,
  `- **Build Number:** [#${runNumber}](${repoUrl}/actions/runs/${runId})`,
  `- **Build Timestamp:** ${timestamp}`,
  "",
  "",
].join("\n");

fs.writeFileSync("README.md", info + readme);
