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
  const artifactId = process.env.ARTIFACT_ID;
  const statusText =
    process.env.BUILD_STATUS === "success" ? "✅ Passed" : "❌ Failed";

  const marker = "<!-- pr-build-summary -->";

  let expiresAt;

  // Retrieve the actual artifact expiry timestamp.
  if (artifactId) {
    try {
      const { data: artifact } = await github.rest.actions.getArtifact({
        ...context.repo,
        artifact_id: Number(artifactId),
      });

      expiresAt = artifact.expires_at;
    } catch (error) {
      core.warning(
        `Unable to retrieve artifact expiry information: ${error.message}`,
      );
    }
  }

  // Store artifact information for scheduled expiry checks.
  const artifactMarker = artifactId
    ? `<!-- pr-build-artifact: ${JSON.stringify({
        artifactId,
        expiresAt,
        runId: context.runId,
        commitSha,
      })} -->`
    : "";

  const body = [
    marker,
    artifactMarker,
    "<table>",
    "  <tr>",
    "    <td><strong>Status:</strong></td>",
    `    <td><a href="${buildUrl}">${statusText}</a></td>`,
    "  </tr>",
    "  <tr>",
    "    <td><strong>VSIX:</strong></td>",
    `    <td>${vsixUrl ? `<a href="${vsixUrl}">Download VSIX</a>` : "Not available"}</td>`,
    "  </tr>",
    ...(expiresAt
      ? [
          "  <tr>",
          "    <td><strong>Expires:</strong></td>",
          `    <td>${new Date(expiresAt).toUTCString().slice(5)}</td>`,
          "  </tr>",
        ]
      : []),
    "</table>",
  ]
    .filter(Boolean)
    .join("\n");

  // Retrieve previous PR comments.
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo,
    issue_number: prNumber,
  });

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
