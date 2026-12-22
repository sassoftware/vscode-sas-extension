
import json
import os
import re
import subprocess

from datetime import date, datetime, time, timezone
from functools import lru_cache

from release_readiness_excel import generate_excel_report


repository = os.environ["GITHUB_REPOSITORY"]
owner, repo = repository.split("/")

candidate = os.environ["CANDIDATE_VERSION"].strip()
branch = os.environ.get("TARGET_BRANCH", "main")
end_date_input = os.environ.get("END_DATE", "").strip()


# Validate input arguments.

def parse_date(value):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Dates must use YYYY-MM-DD format.")

    return date.fromisoformat(value)


def parse_version(value):
    match = re.fullmatch(
        r"v?(\d+)\.(\d+)(?:\.(\d+))?",
        value
    )

    if not match:
        raise ValueError(f"Invalid release version: {value}")

    major, minor, patch = match.groups()

    return (
        int(major),
        int(minor),
        int(patch or 0)
    )


def format_version(version):
    return ".".join(str(part) for part in version)


def parse_timestamp(value):
    return datetime.fromisoformat(
        value.replace("Z", "+00:00")
    ).astimezone(timezone.utc)


if not candidate:
    raise ValueError("Release milestone is required.")

candidate_version = parse_version(candidate)

now = datetime.now(timezone.utc)

requested_end_date = (
    parse_date(end_date_input)
    if end_date_input
    else None
)

if requested_end_date and requested_end_date > now.date():
    raise ValueError("End date cannot be in the future.")


# Git helpers.

def git(*args):
    return subprocess.check_output(
        ["git", *args],
        text=True
    ).strip()


@lru_cache(maxsize=None)
def is_ancestor(commit, reference):
    result = subprocess.run(
        [
            "git",
            "merge-base",
            "--is-ancestor",
            commit,
            reference
        ],
        capture_output=True,
        text=True
    )

    if result.returncode not in (0, 1):
        raise RuntimeError(result.stderr)

    return result.returncode == 0


@lru_cache(maxsize=None)
def get_commit_timestamp(reference):
    return parse_timestamp(
        git("show", "-s", "--format=%cI", reference)
    )


# Retrieve stable release tags from the target branch.

def get_release_tags():
    tags = {}

    target_reference = f"origin/{branch}"

    for tag in git("tag", "--list").splitlines():
        if not re.fullmatch(
            r"v\d+\.\d+\.\d+",
            tag
        ):
            continue

        if not is_ancestor(tag, target_reference):
            continue

        version = parse_version(tag)
        tags[version] = tag

    if not tags:
        raise ValueError(
            f"No stable release tags found on '{branch}'."
        )

    return dict(sorted(tags.items()))


release_tags = get_release_tags()


# Validate the selected release version.
#
# Allow only existing released versions and the
# next minor version after the latest release.

latest_released_version = max(release_tags)

latest_release_tag = release_tags[
    latest_released_version
]

major, minor, patch = latest_released_version

current_release_version = (
    major,
    minor + 1,
    0
)

current_release_cycle = format_version(
    current_release_version
)

if (
    candidate_version not in release_tags
    and candidate_version != current_release_version
):
    raise ValueError(
        f"Invalid release milestone: {candidate}.\n"
        f"Latest published release: {latest_release_tag}.\n"
        f"Current release cycle: {current_release_cycle}.\n"
        "Only current and previously published "
        "releases are supported."
    )

print(f"Latest published release: {latest_release_tag}")
print(f"Current release cycle: {current_release_cycle}")


# Automatically determine release boundaries.

def resolve_release_scope():
    target_reference = f"origin/{branch}"

    current_tag = release_tags.get(
        candidate_version
    )

    if current_tag:
        target_reference = current_tag

    previous_versions = [
        version
        for version, tag in release_tags.items()
        if (
            version < candidate_version
            and is_ancestor(tag, target_reference)
        )
    ]

    if not previous_versions:
        raise ValueError(
            f"Unable to identify a previous release "
            f"for milestone '{candidate}'."
        )

    previous_tag = release_tags[
        max(previous_versions)
    ]

    start_timestamp = get_commit_timestamp(
        previous_tag
    )

    end_timestamp = (
        get_commit_timestamp(current_tag)
        if current_tag
        else now
    )

    if requested_end_date:
        requested_end_timestamp = datetime.combine(
            requested_end_date,
            time.max,
            tzinfo=timezone.utc
        )

        end_timestamp = min(
            end_timestamp,
            requested_end_timestamp
        )

    if end_timestamp < start_timestamp:
        raise ValueError(
            "End date cannot be earlier than "
            "the previous release."
        )

    release_commits = set(
        git(
            "rev-list",
            f"{previous_tag}..{target_reference}"
        ).splitlines()
    )

    return {
        "previous_tag": previous_tag,
        "current_tag": current_tag,
        "start_timestamp": start_timestamp,
        "end_timestamp": end_timestamp,
        "target_reference": target_reference,
        "release_commits": release_commits
    }


scope = resolve_release_scope()

previous_tag = scope["previous_tag"]
current_tag = scope["current_tag"]

start_timestamp = scope["start_timestamp"]
end_timestamp = scope["end_timestamp"]

start_date = start_timestamp.date()
end_date = end_timestamp.date()

release_commits = scope["release_commits"]

historical_release = current_tag is not None

print(f"Release milestone: {candidate}")
print(f"Previous release: {previous_tag}")
print(f"Current release: {current_tag or 'Upcoming'}")
print(f"Start date: {start_date}")
print(f"End date: {end_date}")
print(f"Target branch: {branch}")


# Identify the first applicable previous release
# containing a PR merge commit.

@lru_cache(maxsize=None)
def find_previous_release(merge_commit_oid):
    if not merge_commit_oid:
        return None

    for version, tag in release_tags.items():
        if version >= candidate_version:
            break

        if not is_ancestor(
            tag,
            scope["target_reference"]
        ):
            continue

        if is_ancestor(
            merge_commit_oid,
            tag
        ):
            return tag

    return None


# GitHub GraphQL API helpers.

def graphql(query, **variables):
    command = [
        "gh", "api", "graphql",
        "-f", f"query={query}"
    ]

    for key, value in variables.items():
        if value is not None:
            flag = "-F" if isinstance(value, int) else "-f"

            command.extend([
                flag,
                f"{key}={value}"
            ])

    response = json.loads(
        subprocess.check_output(
            command,
            text=True
        )
    )

    if response.get("errors"):
        raise RuntimeError(response["errors"])

    return response["data"]


def paginate(query, get_connection, **variables):
    cursor = None

    while True:
        data = graphql(
            query,
            cursor=cursor,
            **variables
        )

        connection = get_connection(data)

        yield from connection["nodes"]

        if not connection["pageInfo"]["hasNextPage"]:
            break

        cursor = connection["pageInfo"]["endCursor"]


def in_date_range(timestamp):
    if not timestamp:
        return False

    event_timestamp = parse_timestamp(timestamp)

    return (
        start_timestamp
        < event_timestamp
        <= end_timestamp
    )


def is_completed_issue(issue):
    return (
        issue["state"] == "CLOSED"
        and issue["stateReason"] == "COMPLETED"
    )


def is_bot_pr(pr):
    author = pr.get("author") or {}
    author_login = author.get("login", "").lower()

    return (
        author.get("__typename") == "Bot"
        or author_login.endswith("[bot]")
        or author_login == "dependabot"
    )


def get_merge_commit_oid(pr):
    merge_commit = pr.get("mergeCommit") or {}

    return merge_commit.get("oid")


def is_in_release_scope(pr):
    if not pr.get("mergedAt"):
        return False

    merge_commit_oid = get_merge_commit_oid(pr)

    if not merge_commit_oid:
        return False

    if merge_commit_oid not in release_commits:
        return False

    if requested_end_date or not historical_release:
        if parse_timestamp(pr["mergedAt"]) > end_timestamp:
            return False

    return True


# Documentation detection.

def is_documentation_file(filename):
    if not filename:
        return False

    path = filename.lower()
    basename = path.rsplit("/", 1)[-1]

    # Exclude release history and repository templates.
    if basename.startswith((
        "changelog.",
        "pull_request_template."
    )):
        return False

    if path.startswith(".chglog/"):
        return False

    if any(
        part in {
            "issue_template",
            "pull_request_template",
            "discussion_template",
            "node_modules",
            ".docusaurus"
        }
        for part in path.split("/")[:-1]
    ):
        return False

    # Exclude metadata files.
    if basename in {
        ".gitignore",
        ".gitkeep",
        ".nojekyll",
        ".ds_store",
        "thumbs.db"
    }:
        return False

    # Include documentation directories and assets.
    if path.startswith((
        "website/docs/",
        "website/static/images/",
        "website/i18n/",
        "doc/",
        "docs/",
        "documentation/"
    )):
        return True

    # Include documentation formats anywhere in the repository.
    return path.endswith((
        ".md",
        ".mdx",
        ".markdown",
        ".rst",
        ".adoc",
        ".asciidoc"
    ))


def has_documentation_changes(pr):
    pages = json.loads(
        subprocess.check_output(
            [
                "gh",
                "api",
                f"repos/{repository}/pulls/"
                f"{pr['number']}/files?per_page=100",
                "--paginate",
                "--slurp"
            ],
            text=True
        )
    )

    changed_files = [
        changed_file
        for page in pages
        for changed_file in page
    ]

    # GitHub returns a maximum of 3,000 changed files.
    # Do not report None when the response is incomplete.
    if len(changed_files) != pr["changedFiles"]:
        raise RuntimeError(
            f"Incomplete changed-files data "
            f"for PR #{pr['number']}."
        )

    # Check both paths to include renamed or moved files.
    return any(
        is_documentation_file(
            changed_file["filename"]
        )
        or is_documentation_file(
            changed_file.get("previous_filename")
        )
        for changed_file in changed_files
    )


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


PR_FIELDS = """
    number
    title
    url
    body
    mergedAt
    updatedAt
    baseRefName
    changedFiles
    mergeCommit {
        oid
    }
    author {
        login
        __typename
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
""" + PR_FIELDS + """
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


MILESTONE_QUERY = """
query(
    $owner: String!,
    $repo: String!,
    $cursor: String
) {
    repository(owner: $owner, name: $repo) {
        milestones(
            first: 100,
            after: $cursor
        ) {
            nodes {
                number
                title
                state
            }
            pageInfo {
                hasNextPage
                endCursor
            }
        }
    }
}
"""


OPEN_MILESTONE_ISSUES_QUERY = """
query(
    $owner: String!,
    $repo: String!,
    $number: Int!,
    $cursor: String
) {
    repository(owner: $owner, name: $repo) {
        milestone(number: $number) {
            issues(
                first: 100,
                after: $cursor,
                states: [OPEN]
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


ASSOCIATED_PRS_SEARCH_QUERY = """
query(
    $search: String!,
    $cursor: String
) {
    search(
        query: $search,
        type: ISSUE,
        first: 100,
        after: $cursor
    ) {
        nodes {
            ... on PullRequest {
""" + PR_FIELDS + """
            }
        }
        pageInfo {
            hasNextPage
            endCursor
        }
    }
}
"""


# Validate that the release milestone exists.

milestones = list(paginate(
    MILESTONE_QUERY,
    lambda data: data["repository"]["milestones"],
    owner=owner,
    repo=repo
))

candidate_milestone = next(
    (
        item
        for item in milestones
        if item["title"] == candidate
    ),
    None
)

if not candidate_milestone:
    raise ValueError(
        f"Release milestone '{candidate}' does not exist."
    )


# Cache linked issue lookups.

@lru_cache(maxsize=None)
def get_linked_issues(pr_number):
    return list(paginate(
        LINKED_ISSUES_QUERY,
        lambda data: data["repository"]["pullRequest"][
            "closingIssuesReferences"
        ],
        owner=owner,
        repo=repo,
        number=pr_number
    ))


# Collect merged PRs and linked issues.

merged_prs = []
linked_issues = {}

# Selected release associations for validation and counting.
issue_prs = {}

# Display associations including previous releases.
all_issue_prs = {}

pr_issues = {}
unlinked_prs = []
completed_issues = {}

print("Retrieving merged pull requests...")

for pr in paginate(
    PR_QUERY,
    lambda data: data["repository"]["pullRequests"],
    owner=owner,
    repo=repo,
    branch=branch
):
    merge_commit_oid = get_merge_commit_oid(pr)

    if not merge_commit_oid:
        if in_date_range(pr["mergedAt"]):
            raise RuntimeError(
                f"Unable to identify merge commit "
                f"for PR #{pr['number']}."
            )

        continue

    if not is_in_release_scope(pr):
        continue

    if is_bot_pr(pr):
        continue

    pr["documentation_changed"] = (
        has_documentation_changes(pr)
    )

    merged_prs.append(pr)

    issues = get_linked_issues(
        pr["number"]
    )

    # Retain all linked references for PR details.
    pr_issues[pr["number"]] = issues

    if not issues:
        unlinked_prs.append(pr)

    for issue in issues:
        # Only validate issues belonging to this repository.
        if issue["repository"]["nameWithOwner"] != repository:
            continue

        issue_id = issue["id"]

        issue_prs.setdefault(
            issue_id,
            []
        ).append(pr)

        linked_issues[issue_id] = issue


merged_prs.sort(
    key=lambda pr: pr["mergedAt"]
)

print(f"Found {len(merged_prs)} merged pull requests.")


# Collect completed issues linked to merged PRs.

completed_linked_issues = {
    issue_id: issue
    for issue_id, issue in linked_issues.items()
    if is_completed_issue(issue)
}

print(
    f"Found {len(completed_linked_issues)} "
    "completed issues linked to merged PRs."
)


# Collect completed issues without merged PRs
# within the selected release scope.

print("Retrieving completed issues without merged PRs...")

for issue in paginate(
    CLOSED_ISSUES_QUERY,
    lambda data: data["repository"]["issues"],
    owner=owner,
    repo=repo
):
    if parse_timestamp(issue["updatedAt"]) < start_timestamp:
        break

    if not in_date_range(issue["closedAt"]):
        continue

    if not is_completed_issue(issue):
        continue

    if issue["id"] not in linked_issues:
        completed_issues[issue["id"]] = issue


print(
    f"Found {len(completed_issues)} "
    "completed issues without merged PRs."
)


# Collect all open issues in the release milestone.

print("Retrieving open issues in the release milestone...")

open_milestone_issues = list(paginate(
    OPEN_MILESTONE_ISSUES_QUERY,
    lambda data: data["repository"]["milestone"]["issues"],
    owner=owner,
    repo=repo,
    number=candidate_milestone["number"]
))

print(
    f"Found {len(open_milestone_issues)} "
    "open issues in the release milestone."
)


# Classify milestone assignments.

def milestone_status(issue):
    milestone = issue.get("milestone")

    if not milestone:
        return "Missing"

    if milestone["title"] != candidate:
        return "Incorrect"

    return "Correct"


# All tracked issues are retained for milestone validation.

all_issues = {
    **linked_issues,
    **completed_issues
}


# Only completed issues are included in the release overview.

all_completed_issues = {
    **completed_linked_issues,
    **completed_issues
}


assigned = []
missing = []
mismatched = []
open_linked_issues = []

for issue in all_issues.values():
    status = milestone_status(issue)

    if status == "Correct":
        assigned.append(issue)
    elif status == "Missing":
        missing.append(issue)
    else:
        mismatched.append(issue)

    if issue["state"] == "OPEN":
        open_linked_issues.append(issue)


# Historical associated PR discovery.
#
# Historical associations are used for display only
# and do not affect existing release counts.

def has_explicit_issue_reference(pr, issue_number):
    body = pr.get("body") or ""

    # Ignore fenced code, inline code and HTML comments.
    body = re.sub(
        r"```.*?```|~~~.*?~~~|<!--.*?-->",
        "",
        body,
        flags=re.DOTALL
    )

    body = re.sub(
        r"`[^`\n]*`",
        "",
        body
    )

    repository_pattern = re.escape(repository)

    reference_pattern = (
        rf"(?:"
        rf"#{issue_number}"
        rf"|{repository_pattern}#{issue_number}"
        rf"|https://github\.com/"
        rf"{repository_pattern}/issues/{issue_number}"
        rf")(?![\w/])"
    )

    pattern = (
        rf"\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)"
        rf"\s*:?\s*{reference_pattern}"
    )

    return bool(
        re.search(
            pattern,
            body,
            flags=re.IGNORECASE
        )
    )


def has_verified_issue_association(pr, issue):
    linked = get_linked_issues(
        pr["number"]
    )

    if any(
        linked_issue["id"] == issue["id"]
        for linked_issue in linked
    ):
        return True

    return has_explicit_issue_reference(
        pr,
        issue["number"]
    )


def get_pr_display_label(pr, release_tag=None):
    label = f"#{pr['number']}"

    if release_tag:
        label += f" (Released in {release_tag})"

    return label


def create_display_pr(pr, release_tag=None):
    return {
        **pr,
        "release_tag": release_tag,
        "display_label": get_pr_display_label(
            pr,
            release_tag
        )
    }


# Retrieve merged PR candidates for an issue.

def find_associated_pr_candidates(issue):
    search = (
        f"repo:{repository} "
        f"is:pr "
        f"is:merged "
        f"base:{branch} "
        f"in:body "
        f"\"{issue['number']}\""
    )

    for pr in paginate(
        ASSOCIATED_PRS_SEARCH_QUERY,
        lambda data: data["search"],
        search=search
    ):
        if not pr:
            continue

        if pr["repository"]["nameWithOwner"] != repository:
            continue

        if pr.get("baseRefName") != branch:
            continue

        if not pr.get("mergedAt"):
            continue

        if parse_timestamp(pr["mergedAt"]) > end_timestamp:
            continue

        if is_bot_pr(pr):
            continue

        if not get_merge_commit_oid(pr):
            continue

        yield pr


def collect_associated_prs(issue):
    issue_id = issue["id"]

    associations = {}

    # Retain all known in-scope PRs.
    for pr in issue_prs.get(
        issue_id,
        []
    ):
        associations[pr["number"]] = create_display_pr(pr)

    # Search for additional associated PRs.
    for pr in find_associated_pr_candidates(issue):
        pr_number = pr["number"]

        if pr_number in associations:
            continue

        merge_commit_oid = get_merge_commit_oid(pr)

        if is_in_release_scope(pr):
            release_tag = None

        else:
            release_tag = find_previous_release(
                merge_commit_oid
            )

            if not release_tag:
                continue

        if not has_verified_issue_association(
            pr,
            issue
        ):
            continue

        associations[pr_number] = create_display_pr(
            pr,
            release_tag
        )

    # Display current release PRs first.
    return sorted(
        associations.values(),
        key=lambda pr: (
            pr["release_tag"] is not None,
            pr["mergedAt"],
            pr["number"]
        )
    )


# Collect unique issues requiring displayed PR associations.

display_issues = {
    **all_issues,
    **{
        issue["id"]: issue
        for issue in open_milestone_issues
    }
}


print(
    f"Retrieving associated PRs for "
    f"{len(display_issues)} issues..."
)

historical_association_count = 0

for issue_id, issue in display_issues.items():
    associated_prs = collect_associated_prs(
        issue
    )

    all_issue_prs[issue_id] = associated_prs

    previous_release_prs = [
        pr
        for pr in associated_prs
        if pr["release_tag"]
    ]

    historical_association_count += len(
        previous_release_prs
    )

    if previous_release_prs:
        references = ", ".join(
            pr["display_label"]
            for pr in previous_release_prs
        )

        print(
            f"Issue #{issue['number']}: "
            f"{references}"
        )


print(
    f"Found {historical_association_count} "
    "previous-release PR associations."
)

print(f"Total merged PRs: {len(merged_prs)}")
print(f"Total completed issues: {len(all_completed_issues)}")
print(f"Total tracked issues: {len(all_issues)}")
print(f"Open issues linked to merged PRs: {len(open_linked_issues)}")


# Markdown report helpers.

def link(item):
    label = item.get(
        "display_label",
        f"#{item['number']}"
    )

    return f"[{label}]({item['url']})"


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


def sorted_issues(issues):
    return sorted(
        issues,
        key=lambda issue: issue["number"]
    )


def issue_table(issues):
    lines = [
        "| Issue | Title | Associated PRs | Milestone | State |",
        "|---|---|---|---|---|"
    ]

    for issue in sorted_issues(issues):
        prs = ", ".join(
            link(pr)
            for pr in all_issue_prs.get(
                issue["id"],
                []
            )
        ) or "—"

        milestone = issue.get("milestone")

        milestone_name = (
            milestone["title"]
            if milestone
            else "—"
        )

        lines.append(
            f"| {link(issue)} "
            f"| {safe_text(issue['title'])} "
            f"| {prs} "
            f"| {safe_text(milestone_name)} "
            f"| {issue['state']} |"
        )

    lines.append("")

    return lines


def pr_table(prs):
    lines = [
        "| PR | Title | Author | Merge Date | "
        "Linked Issues | Documentation Changed |",
        "|---|---|---|---|---|---|"
    ]

    for pr in sorted(
        prs,
        key=lambda item: item["mergedAt"]
    ):
        issues = ", ".join(
            link(issue)
            for issue in pr_issues.get(
                pr["number"],
                []
            )
        ) or "—"

        author = pr.get("author") or {}

        documentation_changed = (
            "Yes"
            if pr["documentation_changed"]
            else "None"
        )

        lines.append(
            f"| {link(pr)} "
            f"| {safe_text(pr['title'])} "
            f"| {safe_text(author.get('login', '—'))} "
            f"| {pr['mergedAt'][:10]} "
            f"| {issues} "
            f"| {documentation_changed} |"
        )

    lines.append("")

    return lines


def add_collapsible_section(
    report,
    title,
    count,
    content
):
    report.extend([
        "<details>",
        f"<summary><b>{safe_text(title)} ({count})</b></summary>",
        "",
        *content,
        "</details>",
        ""
    ])


# Determine release status.

partial_historical_report = (
    historical_release
    and end_timestamp < get_commit_timestamp(current_tag)
)

if partial_historical_report:
    release_status = "Released (partial report)"
elif historical_release:
    release_status = "Released"
else:
    release_status = "Upcoming"


# Release information.

metadata = {
    "Release milestone": candidate,
    "Previous release": previous_tag,
    "Release status": release_status,
    "Start date (UTC)": str(start_date),
    "End date (UTC)": str(end_date),
    "Target branch": branch
}


# Release overview.

overview = {
    "Total Merged PRs": len(merged_prs),
    "Total Completed Issues": len(all_completed_issues),
    "Completed Issues Linked to Merged PRs":
        len(completed_linked_issues),
    "Completed Issues Without Merged PRs":
        len(completed_issues)
}


# Release readiness checks.

checks = {
    "Issues with Correct Milestone": len(assigned),
    "Issues with Missing Milestone": len(missing),
    "Issues with Incorrect Milestone": len(mismatched),
    "Merged PRs Without Linked Issues": len(unlinked_prs),
    "Open Issues Linked to Merged PRs": len(open_linked_issues),
    "Open Issues in Release Milestone": len(open_milestone_issues)
}


# Generate the Markdown report.

report = [
    "# Release Readiness Report",
    "",
    "| Release Information | Details |",
    "|---|---|"
]

for name, value in metadata.items():
    report.append(
        f"| {safe_text(name)} | {safe_text(value)} |"
    )

report.append("")

if historical_release:
    report.extend([
        "> Historical report: issue states, issue links "
        "and milestone assignments reflect their current "
        "values, not necessarily their values at release time.",
        ""
    ])


# Release overview.

report.extend([
    "## Release Overview",
    "",
    "| Metric | Count |",
    "|---|---:|"
])

for name, count in overview.items():
    report.append(
        f"| {name} | {count} |"
    )

report.extend([
    "",
    "> Release Overview counts are scoped to the selected "
    "release period. Completed issues are issues currently "
    "closed with the reason Completed.",
    "",
    "> Associated PRs from previous releases are displayed "
    "for reference only and do not affect the release counts.",
    ""
])


# Release readiness checks.

report.extend([
    "## Release Readiness Checks",
    "",
    "| Validation | Count |",
    "|---|---:|"
])

for name, count in checks.items():
    report.append(
        f"| {name} | {count} |"
    )

report.extend([
    "",
    "> Milestone validation includes all tracked issues, "
    "including open issues linked to merged PRs. "
    "Therefore, milestone counts may differ from "
    "the total completed issue count.",
    ""
])


# Display items requiring attention.

has_findings = any([
    missing,
    mismatched,
    unlinked_prs,
    open_linked_issues,
    open_milestone_issues
])

report.extend([
    "## Items Requiring Attention",
    ""
])

if not has_findings:
    report.extend([
        "No tracking discrepancies identified.",
        ""
    ])


if missing:
    add_collapsible_section(
        report,
        "Issues with Missing Milestone",
        len(missing),
        issue_table(missing)
    )


if mismatched:
    add_collapsible_section(
        report,
        "Issues with Incorrect Milestone",
        len(mismatched),
        issue_table(mismatched)
    )


if unlinked_prs:
    add_collapsible_section(
        report,
        "Merged PRs Without Linked Issues",
        len(unlinked_prs),
        pr_table(unlinked_prs)
    )


if open_linked_issues:
    add_collapsible_section(
        report,
        "Open Issues Linked to Merged PRs",
        len(open_linked_issues),
        issue_table(open_linked_issues)
    )


if open_milestone_issues:
    add_collapsible_section(
        report,
        "Open Issues in Release Milestone",
        len(open_milestone_issues),
        issue_table(open_milestone_issues)
    )


# Complete release details.

report.extend([
    "## Complete Release Details",
    "",
    "> Documentation Changed indicates whether a PR "
    "includes documentation or documentation asset changes. "
    "Changelog-only changes are excluded.",
    ""
])

add_collapsible_section(
    report,
    "All Merged PRs",
    len(merged_prs),
    pr_table(merged_prs)
)

add_collapsible_section(
    report,
    "All Completed Issues",
    len(all_completed_issues),
    issue_table(
        list(all_completed_issues.values())
    )
)

add_collapsible_section(
    report,
    "Completed Issues Without Merged PRs",
    len(completed_issues),
    issue_table(
        list(completed_issues.values())
    )
)


# Generate the Excel report.

print("Generating Excel report...")

generate_excel_report(
    filename="release-readiness-report.xlsx",
    metadata=metadata,
    overview=overview,
    checks=checks,
    merged_prs=merged_prs,
    all_issues=list(all_completed_issues.values()),
    missing=missing,
    mismatched=mismatched,
    unlinked_prs=unlinked_prs,
    open_linked_issues=open_linked_issues,
    open_milestone_issues=open_milestone_issues,
    completed_issues=list(completed_issues.values()),
    issue_prs=all_issue_prs,
    pr_issues=pr_issues
)

report.extend([
    "## Excel Report",
    "",
    "The complete Excel report is available "
    "under the workflow run's **Artifacts** section.",
    "",
    "[View workflow run]"
    f"({os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}"
    f"/{repository}/actions/runs/"
    f"{os.environ.get('GITHUB_RUN_ID', '')})",
    ""
])


# Write the report to the GitHub Actions Summary.

with open(
    os.environ["GITHUB_STEP_SUMMARY"],
    "a",
    encoding="utf-8"
) as summary:
    summary.write(
        "\n".join(report) + "\n"
    )

print("Release readiness report generated successfully.")
