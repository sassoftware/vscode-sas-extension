export default async function checkExpiredVsix({ github, context, core }) {
  const marker = "<!-- pr-build-summary -->";
  const artifactMarker = /<!-- pr-build-artifact: (.*?) -->/;

  // Retrieve open pull requests.
  const pullRequests = await github.paginate(github.rest.pulls.list, {
    ...context.repo,
    state: "open",
    per_page: 100,
  });

  for (const pr of pullRequests) {
    try {
      // Retrieve previous PR comments.
      const comments = await github.paginate(github.rest.issues.listComments, {
        ...context.repo,
        issue_number: pr.number,
      });

      // Identify the latest automated build summary.
      const latestComment = comments
        .filter(
          (comment) =>
            comment.user?.login === "github-actions[bot]" &&
            comment.body?.includes(marker),
        )
        .sort((a, b) => b.id - a.id)[0];

      if (!latestComment) {
        continue;
      }

      // Retrieve the stored artifact information.
      const match = latestComment.body.match(artifactMarker);

      if (!match) {
        continue;
      }

      const { artifactId, expiresAt, runId, commitSha } = JSON.parse(match[1]);

      if (!artifactId || !runId) {
        continue;
      }

      // Skip summaries belonging to outdated PR commits.
      if (pr.head.sha !== commitSha) {
        continue;
      }

      let isExpired = false;
      let expiryDate = expiresAt;

      // Check the current artifact status.
      try {
        const { data: artifact } = await github.rest.actions.getArtifact({
          ...context.repo,
          artifact_id: Number(artifactId),
        });

        isExpired = artifact.expired;
        expiryDate = artifact.expires_at;
      } catch (error) {
        if (error.status !== 404) {
          throw error;
        }

        // GitHub may have already removed the expired artifact.
        if (expiryDate && Date.now() >= Date.parse(expiryDate)) {
          isExpired = true;
        } else {
          core.info(
            `Artifact ${artifactId} is unavailable for PR #${pr.number}.`,
          );
          continue;
        }
      }

      if (!isExpired) {
        continue;
      }

      const buildUrl = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${runId}`;

      // Check whether the original workflow is still eligible for a rerun.
      let canRerun = false;

      try {
        const { data: run } = await github.rest.actions.getWorkflowRun({
          ...context.repo,
          run_id: Number(runId),
        });

        canRerun =
          run.status === "completed" &&
          Date.now() - Date.parse(run.created_at) < 30 * 24 * 60 * 60 * 1000;
      } catch (error) {
        core.warning(
          `Unable to retrieve workflow run ${runId}: ${error.message}`,
        );
      }

      const body = [
        marker,
        match[0],
        "<table>",
        "  <tr>",
        "    <td><strong>Status:</strong></td>",
        `    <td><a href="${buildUrl}">✅ Passed</a></td>`,
        "  </tr>",
        "  <tr>",
        "    <td><strong>VSIX:</strong></td>",
        "    <td>Expired</td>",
        "  </tr>",
        ...(expiryDate
          ? [
              "  <tr>",
              "    <td><strong>Expired on:</strong></td>",
              `    <td>${new Date(expiryDate).toUTCString().slice(5)}</td>`,
              "  </tr>",
            ]
          : []),
        ...(canRerun
          ? [
              "  <tr>",
              "    <td><strong>Rebuild:</strong></td>",
              `    <td><a href="${buildUrl}">Re-run workflow</a></td>`,
              "  </tr>",
            ]
          : []),
        "</table>",
      ].join("\n");

      // Avoid updating an unchanged comment.
      if (latestComment.body === body) {
        continue;
      }

      // Revalidate the PR before updating the comment.
      const { data: currentPr } = await github.rest.pulls.get({
        ...context.repo,
        pull_number: pr.number,
      });

      if (currentPr.state !== "open" || currentPr.head.sha !== commitSha) {
        continue;
      }

      // Ensure a newer build summary has not been posted.
      const currentComments = await github.paginate(
        github.rest.issues.listComments,
        {
          ...context.repo,
          issue_number: pr.number,
        },
      );

      const currentLatestComment = currentComments
        .filter(
          (comment) =>
            comment.user?.login === "github-actions[bot]" &&
            comment.body?.includes(marker),
        )
        .sort((a, b) => b.id - a.id)[0];

      if (currentLatestComment?.id !== latestComment.id) {
        continue;
      }

      // Update the expired build summary.
      await github.rest.issues.updateComment({
        ...context.repo,
        comment_id: latestComment.id,
        body,
      });

      core.info(`Updated expired VSIX summary for PR #${pr.number}.`);
    } catch (error) {
      core.warning(
        `Unable to check VSIX expiry for PR #${pr.number}: ${error.message}`,
      );
    }
  }
}
