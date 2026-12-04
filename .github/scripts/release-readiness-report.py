import json
import os
import re
import subprocess

from datetime import date, datetime, timezone


repository = os.environ["GITHUB_REPOSITORY"]
owner, repo = repository.split("/")

candidate = os.environ["CANDIDATE_VERSION"].strip()
branch = os.environ.get("TARGET_BRANCH", "main")


# Validate input arguments.

def parse_date(value):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Dates must use YYYY-MM-DD format.")

    return date.fromisoformat(value)


start_date = parse_date(os.environ["START_DATE"])
end_date = parse_date(os.environ["END_DATE"])

if start_date > end_date:
    raise ValueError("Start date cannot be later than end date.")

if end_date > datetime.now(timezone.utc).date():
    raise ValueError("End date cannot be in the future.")

if not candidate:
    raise ValueError("Candidate milestone is required.")


# GitHub GraphQL API helpers.

def graphql(query, **variables):
    command = [
        "gh", "api", "graphql",
        "-f", f"query={query}"
    ]

    for key, value in variables.items():
        if value is not None:
            flag = "-F" if isinstance(value, int) else "-f"
            command.extend([flag, f"{key}={value}"])

    response = json.loads(
        subprocess.check_output(command, text=True)
    )

    if response.get("errors"):
        raise RuntimeError(response["errors"])

    return response["data"]


def paginate(query, get_connection, **variables):
    cursor = None

    while True:
        data = graphql(query, cursor=cursor, **variables)
        connection = get_connection(data)

        yield from connection["nodes"]

        if not connection["pageInfo"]["hasNextPage"]:
            break

        cursor = connection["pageInfo"]["endCursor"]


def in_date_range(timestamp):
    if not timestamp:
        return False

    event_date = datetime.fromisoformat(
        timestamp.replace("Z", "+00:00")
    ).date()

    return start_date <= event_date <= end_date


# GraphQL query definitions.

ISSUE_FIELDS = """
    id
    number
    title
    url
    state
    stateReason
    closedAt
    milestone {
        title
    }
    repository {
        nameWithOwner
    }
"""


PR_QUERY = """
query(
    $owner: String!,
    $repo: String!,
    $branch: String!,
    $cursor: String
) {
    repository(owner: $owner, name: $repo) {
        pullRequests(
            first: 100,
            after: $cursor,
            states: [MERGED],
            baseRefName: $branch,
            orderBy: {
                field: UPDATED_AT,
                direction: DESC
            }
        ) {
            nodes {
                number
                title
                url
                mergedAt
                updatedAt
                author {
                    login
                    __typename
                }
            }
            pageInfo {
                hasNextPage
                endCursor
            }
        }
    }
}
"""


LINKED_ISSUES_QUERY = """
query(
    $owner: String!,
    $repo: String!,
    $number: Int!,
    $cursor: String
) {
    repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
            closingIssuesReferences(
                first: 100,
                after: $cursor
            ) {
                nodes {
""" + ISSUE_FIELDS + """
                }
                pageInfo {
                    hasNextPage
                    endCursor
                }
            }
        }
    }
}
"""


CLOSED_ISSUES_QUERY = """
query(
    $owner: String!,
    $repo: String!,
    $cursor: String
) {
    repository(owner: $owner, name: $repo) {
        issues(
            first: 100,
            after: $cursor,
            states: [CLOSED],
            orderBy: {
                field: UPDATED_AT,
                direction: DESC
            }
        ) {
            nodes {
                updatedAt
""" + ISSUE_FIELDS + """
            }
            pageInfo {
                hasNextPage
                endCursor
            }
        }
    }
}
"""


# Validate that the candidate milestone exists.

MILESTONE_QUERY = """
query(
    $owner: String!,
    $repo: String!,
    $cursor: String
) {
    repository(owner: $owner, name: $repo) {
        milestones(first: 100, after: $cursor) {
            nodes {
                title
            }
            pageInfo {
                hasNextPage
                endCursor
            }
        }
    }
}
"""


milestones = list(paginate(
    MILESTONE_QUERY,
    lambda data: data["repository"]["milestones"],
    owner=owner,
    repo=repo
))

if not any(item["title"] == candidate for item in milestones):
    raise ValueError(
        f"Candidate milestone '{candidate}' does not exist."
    )


# Collect merged PRs and linked issues.

merged_prs = []
linked_issues = {}
issue_prs = {}
unlinked_prs = []
external_issues = {}
completed_issues = {}

print("Retrieving merged pull requests...")

for pr in paginate(
    PR_QUERY,
    lambda data: data["repository"]["pullRequests"],
    owner=owner,
    repo=repo,
    branch=branch
):
    if date.fromisoformat(pr["updatedAt"][:10]) < start_date:
        break

    if not in_date_range(pr["mergedAt"]):
        continue

    # Ignore PRs opened by bots, including Dependabot.
    author = pr.get("author") or {}
    author_login = author.get("login", "").lower()

    if (
        author.get("__typename") == "Bot"
        or author_login.endswith("[bot]")
        or author_login == "dependabot"
    ):
        continue

    merged_prs.append(pr)

    issues = list(paginate(
        LINKED_ISSUES_QUERY,
        lambda data: data["repository"]["pullRequest"][
            "closingIssuesReferences"
        ],
        owner=owner,
        repo=repo,
        number=pr["number"]
    ))

    if not issues:
        unlinked_prs.append(pr)

    for issue in issues:
        issue_id = issue["id"]

        issue_prs.setdefault(issue_id, []).append(pr)

        if issue["repository"]["nameWithOwner"] != repository:
            external_issues[issue_id] = issue
            continue

        linked_issues[issue_id] = issue

print(f"Found {len(merged_prs)} merged pull requests.")


# Collect completed issues without in-scope merged PRs.

print("Retrieving completed issues...")

for issue in paginate(
    CLOSED_ISSUES_QUERY,
    lambda data: data["repository"]["issues"],
    owner=owner,
    repo=repo
):
    if date.fromisoformat(issue["updatedAt"][:10]) < start_date:
        break

    if not in_date_range(issue["closedAt"]):
        continue

    if issue["stateReason"] != "COMPLETED":
        continue

    if issue["id"] not in linked_issues:
        completed_issues[issue["id"]] = issue

print(f"Found {len(completed_issues)} additional completed issues.")


# Classify milestone assignments.

def milestone_status(issue):
    milestone = issue.get("milestone")

    if not milestone:
        return "Missing"

    if milestone["title"] != candidate:
        return "Mismatch"

    return "Assigned"


all_issues = {
    **linked_issues,
    **completed_issues
}

assigned = []
missing = []
mismatched = []
open_issues = []

for issue in all_issues.values():
    status = milestone_status(issue)

    if status == "Assigned":
        assigned.append(issue)
    elif status == "Missing":
        missing.append(issue)
    else:
        mismatched.append(issue)

    if issue["state"] == "OPEN":
        open_issues.append(issue)


# Markdown report helpers.

def link(item):
    return f"[#{item['number']}]({item['url']})"


def safe_text(value):
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("|", "&#124;")
        .replace("\r", " ")
        .replace("\n", " ")
    )


def issue_table(issues):
    lines = [
        "| PR | Issue | Title | Milestone | State |",
        "|---|---|---|---|---|"
    ]

    for issue in issues:
        prs = ", ".join(
            link(pr) for pr in issue_prs.get(issue["id"], [])
        ) or "—"

        milestone = issue.get("milestone")
        milestone_name = milestone["title"] if milestone else "—"

        lines.append(
            f"| {prs} "
            f"| {link(issue)} "
            f"| {safe_text(issue['title'])} "
            f"| {safe_text(milestone_name)} "
            f"| {issue['state']} |"
        )

    lines.append("")
    return lines


# Generate summary counts.

report = [
    "# Release Readiness Report",
    "",
    f"**Start date:** {start_date}",
    "",
    f"**End date:** {end_date}",
    "",
    f"**Candidate milestone:** {safe_text(candidate)}",
    "",
    f"**Target branch:** {safe_text(branch)}",
    "",
    "## Summary",
    "",
    "| Metric | Count |",
    "|---|---:|",
    f"| Total merged PRs | {len(merged_prs)} |",
    f"| Unique linked issues | {len(linked_issues)} |",
    f"| Completed issues without in-scope PRs | {len(completed_issues)} |",
    f"| Total unique issues tracked | {len(all_issues)} |",
    f"| Correct milestone | {len(assigned)} |",
    f"| Missing milestone | {len(missing)} |",
    f"| Incorrect milestone | {len(mismatched)} |",
    f"| PRs without linked issues | {len(unlinked_prs)} |",
    f"| Linked issues still open | {len(open_issues)} |",
    f"| External linked issues | {len(external_issues)} |",
    ""
]


# Display only findings requiring attention.

has_findings = any([
    missing,
    mismatched,
    unlinked_prs,
    open_issues,
    external_issues
])

if has_findings:
    report.extend([
        "## Issues Requiring Attention",
        ""
    ])


# Missing milestones.

if missing:
    report.extend([
        f"### Missing Milestones ({len(missing)})",
        "",
        *issue_table(missing)
    ])


# Incorrect milestones.

if mismatched:
    report.extend([
        f"### Milestone Mismatches ({len(mismatched)})",
        "",
        *issue_table(mismatched)
    ])


# Merged PRs without linked issues.

if unlinked_prs:
    report.extend([
        f"### PRs Without Linked Issues ({len(unlinked_prs)})",
        "",
        "| PR | Title | Merge Date |",
        "|---|---|---|"
    ])

    for pr in unlinked_prs:
        report.append(
            f"| {link(pr)} "
            f"| {safe_text(pr['title'])} "
            f"| {pr['mergedAt'][:10]} |"
        )

    report.append("")


# Linked issues that remain open.

if open_issues:
    report.extend([
        f"### Linked Issues Still Open ({len(open_issues)})",
        "",
        *issue_table(open_issues)
    ])


# Issues belonging to other repositories.

if external_issues:
    report.extend([
        f"### External Linked Issues ({len(external_issues)})",
        "",
        *issue_table(list(external_issues.values()))
    ])


# Final release status.

report.extend([
    "## Release Status",
    ""
])

if has_findings:
    report.append("⚠️ **Review required.**")
elif not merged_prs and not all_issues:
    report.append("ℹ️ No qualifying activity found.")
else:
    report.append(
        "✅ No milestone tracking issues detected."
    )


# Write the report to the GitHub Actions Summary.

with open(
    os.environ["GITHUB_STEP_SUMMARY"],
    "a",
    encoding="utf-8"
) as summary:
    summary.write("\n".join(report) + "\n")

print("Release readiness report generated successfully.")