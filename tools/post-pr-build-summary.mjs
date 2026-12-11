export default async function postBuildSummary({ github, context, core }) {
  const prNumber = context.issue.number;
  const commitSha = context.payload.pull_request.head.sha;

  // Ensure the build belongs to the latest PR commit.
  const { data: pr } = await github.rest.pulls.get({
    ...context.repo,
    pull_number: prNumber,
  });

  if (pr.state !== "open" || pr.head.sha !== commitSha) {
    core.info("Skipping comment for closed PR or outdated build.");
    return;
  }

  const buildUrl = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;

  const vsixUrl = process.env.VSIX_URL;
  const statusText =
    process.env.BUILD_STATUS === "success" ? "✅ Passed" : "❌ Failed";

  const marker = "<!-- pr-build-summary -->";
  const runNumber = Number(process.env.GITHUB_RUN_NUMBER);
  const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT);
  const runMarker = `<!-- build-run: ${runNumber}, attempt: ${runAttempt} -->`;

  const body = [
    marker,
    runMarker,
    "<table>",
    "  <tr>",
    "    <td><strong>Status:</strong></td>",
    `    <td><a href="${buildUrl}">${statusText}</a></td>`,
    "  </tr>",
    "  <tr>",
    "    <td><strong>VSIX:</strong></td>",
    `    <td>${vsixUrl ? `<a href="${vsixUrl}">Download VSIX</a>` : "Not available"}</td>`,
    "  </tr>",
    "</table>",
  ].join("\n");

  // Retrieve previous PR comments.
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo,
    issue_number: prNumber,
  });

  // Skip if a newer build summary already exists.
  const hasNewerBuild = comments.some((comment) => {
    if (
      comment.user?.login !== "github-actions[bot]" ||
      !comment.body?.includes(marker)
    ) {
      return false;
    }

    const match = comment.body.match(
      /<!-- build-run: (\d+), attempt: (\d+) -->/,
    );

    if (!match) {
      return false;
    }

    const previousRun = Number(match[1]);
    const previousAttempt = Number(match[2]);

    return (
      previousRun > runNumber ||
      (previousRun === runNumber && previousAttempt > runAttempt)
    );
  });

  if (hasNewerBuild) {
    core.info("Skipping comment for outdated build.");
    return;
  }

  // Post the latest build summary.
  await github.rest.issues.createComment({
    ...context.repo,
    issue_number: prNumber,
    body,
  });

  // Minimize previous automated build summaries as outdated.
  for (const comment of comments) {
    if (
      comment.user?.login === "github-actions[bot]" &&
      comment.body?.includes(marker)
    ) {
      try {
        await github.graphql(
          `
          mutation($id: ID!) {
            minimizeComment(input: {
              subjectId: $id,
              classifier: OUTDATED
            }) {
              minimizedComment {
                isMinimized
              }
            }
          }
        `,
          {
            id: comment.node_id,
          },
        );
      } catch (error) {
        core.warning(
          `Unable to minimize comment ${comment.id}: ${error.message}`,
        );
      }
    }
  }
}
