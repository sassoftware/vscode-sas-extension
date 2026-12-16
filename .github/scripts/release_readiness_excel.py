
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


# Workbook styles.

HEADER_FILL = PatternFill(
    fill_type="solid",
    fgColor="1F4E78"
)

HEADER_FONT = Font(
    bold=True,
    color="FFFFFF"
)

SECTION_FILL = PatternFill(
    fill_type="solid",
    fgColor="D9E5F2"
)

WARNING_FILL = PatternFill(
    fill_type="solid",
    fgColor="FFF2CC"
)

SUCCESS_FILL = PatternFill(
    fill_type="solid",
    fgColor="E2EFDA"
)

ALTERNATE_FILL = PatternFill(
    fill_type="solid",
    fgColor="F5F7FA"
)

LINK_FONT = Font(
    color="0563C1",
    underline="single"
)

REVIEW_HEADERS = [
    "Reviewed By",
    "Remarks"
]


# Common worksheet helpers.

def set_cell(worksheet, row, column, value):
    cell = worksheet.cell(
        row=row,
        column=column,
        value=value
    )

    # Treat GitHub-provided text as literal text,
    # rather than allowing Excel formulas.
    if isinstance(value, str):
        cell.data_type = "s"

    return cell


def append_row(worksheet, values):
    row = worksheet.max_row + 1

    for column, value in enumerate(values, start=1):
        set_cell(
            worksheet,
            row,
            column,
            value
        )

    return row


def style_header(worksheet, row=1):
    for cell in worksheet[row]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT

        cell.alignment = Alignment(
            vertical="center",
            wrap_text=True
        )

    worksheet.row_dimensions[row].height = 24


def style_section(worksheet, row):
    for cell in worksheet[row]:
        cell.fill = SECTION_FILL
        cell.font = Font(bold=True)

    worksheet.row_dimensions[row].height = 22


def add_hyperlink(cell, url):
    if url:
        cell.hyperlink = url
        cell.font = LINK_FONT


def auto_size_columns(worksheet):
    for column in worksheet.columns:
        column_letter = get_column_letter(
            column[0].column
        )

        header = column[0].value

        if header == "Reviewed By":
            worksheet.column_dimensions[
                column_letter
            ].width = 24

            continue

        if header == "Remarks":
            worksheet.column_dimensions[
                column_letter
            ].width = 40

            continue

        maximum_length = max(
            (
                len(str(cell.value))
                for cell in column
                if cell.value is not None
            ),
            default=0
        )

        # Reference columns may contain release information,
        # such as "#1951 (Released in v1.21.0)".
        # Adjust their widths according to the actual content.
        if isinstance(header, str) and (
            header.startswith("Associated PR ")
            or header.startswith("Linked Issue ")
        ):
            worksheet.column_dimensions[
                column_letter
            ].width = min(
                max(maximum_length + 4, 19),
                45
            )

            continue

        worksheet.column_dimensions[
            column_letter
        ].width = min(
            max(maximum_length + 4, 12),
            80
        )


def finalize_worksheet(worksheet):
    worksheet.freeze_panes = "A2"

    worksheet.auto_filter.ref = worksheet.dimensions

    worksheet.sheet_view.showGridLines = False

    style_header(worksheet)

    for row in worksheet.iter_rows(min_row=2):
        for cell in row:
            cell.alignment = Alignment(
                vertical="top",
                wrap_text=True
            )

            if cell.row % 2 == 0:
                if cell.fill.patternType is None:
                    cell.fill = ALTERNATE_FILL

    auto_size_columns(worksheet)


def milestone_name(issue):
    milestone = issue.get("milestone")

    return (
        milestone["title"]
        if milestone
        else "—"
    )


# Dynamic reference column helpers.

def get_max_reference_count(
    items,
    reference_mapping,
    key
):
    # Retain at least one reference column,
    # even if no items have associated references.
    return max(
        1,
        max(
            (
                len(
                    reference_mapping.get(
                        item[key],
                        []
                    )
                )
                for item in items
            ),
            default=0
        )
    )


def create_reference_headers(prefix, count):
    return [
        f"{prefix} {index}"
        for index in range(1, count + 1)
    ]


def create_reference_values(references, count):
    # Use the display label when available.
    #
    # Current release:
    #   #2101
    #
    # Previous release:
    #   #1951 (Released in v1.21.0)
    #
    # Regular issue references continue to display
    # only their issue number.

    values = [
        reference.get(
            "display_label",
            f"#{reference['number']}"
        )
        for reference in references
    ]

    # Keep unused reference cells empty.
    values.extend(
        [None] * (count - len(values))
    )

    return values


def add_reference_hyperlinks(
    worksheet,
    row,
    start_column,
    references
):
    for index, reference in enumerate(references):
        add_hyperlink(
            worksheet.cell(
                row=row,
                column=start_column + index
            ),
            reference["url"]
        )


# Generate the Summary worksheet.

def create_summary_sheet(
    workbook,
    metadata,
    overview,
    checks
):
    worksheet = workbook.active
    worksheet.title = "Summary"

    set_cell(
        worksheet,
        1,
        1,
        "Release Readiness Report"
    )

    worksheet.merge_cells("A1:B1")

    worksheet["A1"].font = Font(
        bold=True,
        size=16,
        color="FFFFFF"
    )

    worksheet["A1"].fill = HEADER_FILL
    worksheet["B1"].fill = HEADER_FILL

    worksheet["A1"].alignment = Alignment(
        vertical="center"
    )

    worksheet.row_dimensions[1].height = 30

    append_row(
        worksheet,
        ["", ""]
    )

    row = append_row(
        worksheet,
        ["Release Information", "Details"]
    )

    style_section(worksheet, row)

    for name, value in metadata.items():
        append_row(
            worksheet,
            [name, value]
        )

    append_row(
        worksheet,
        ["", ""]
    )

    row = append_row(
        worksheet,
        ["Release Overview", "Count"]
    )

    style_section(worksheet, row)

    for name, count in overview.items():
        append_row(
            worksheet,
            [name, count]
        )

    append_row(
        worksheet,
        ["", ""]
    )

    row = append_row(
        worksheet,
        ["Release Readiness Checks", "Count"]
    )

    style_section(worksheet, row)

    for name, count in checks.items():
        row = append_row(
            worksheet,
            [name, count]
        )

        count_cell = worksheet.cell(
            row=row,
            column=2
        )

        count_cell.font = Font(bold=True)

        if name == "Issues with Correct Milestone":
            count_cell.fill = SUCCESS_FILL
        elif count > 0:
            count_cell.fill = WARNING_FILL
        else:
            count_cell.fill = SUCCESS_FILL

    worksheet.freeze_panes = "A2"

    worksheet.sheet_view.showGridLines = False

    worksheet.column_dimensions["A"].width = 52
    worksheet.column_dimensions["B"].width = 32


# Generate PR worksheets.

def create_pr_sheet(
    workbook,
    sheet_name,
    pull_requests,
    pr_issues
):
    worksheet = workbook.create_sheet(
        title=sheet_name
    )

    max_linked_issues = get_max_reference_count(
        pull_requests,
        pr_issues,
        "number"
    )

    issue_headers = create_reference_headers(
        "Linked Issue",
        max_linked_issues
    )

    headers = [
        "PR",
        "Title",
        "Author",
        "Merge Date (UTC)",
        *issue_headers,
        *REVIEW_HEADERS
    ]

    worksheet.append(headers)

    linked_issue_start_column = 5

    for pr in sorted(
        pull_requests,
        key=lambda item: item["mergedAt"]
    ):
        issues = sorted(
            pr_issues.get(
                pr["number"],
                []
            ),
            key=lambda item: (
                item["number"],
                item["url"]
            )
        )

        author = pr.get("author") or {}

        issue_values = create_reference_values(
            issues,
            max_linked_issues
        )

        row = append_row(
            worksheet,
            [
                f"#{pr['number']}",
                pr["title"],
                author.get("login", "—"),
                pr["mergedAt"][:10],
                *issue_values,
                None,
                None
            ]
        )

        # Add the primary PR hyperlink.
        add_hyperlink(
            worksheet.cell(row, 1),
            pr["url"]
        )

        # Add an individual hyperlink for each linked issue.
        add_reference_hyperlinks(
            worksheet,
            row,
            linked_issue_start_column,
            issues
        )

        # Highlight PRs without linked issues.
        if not issues:
            worksheet.cell(
                row,
                linked_issue_start_column
            ).fill = WARNING_FILL

    finalize_worksheet(worksheet)


# Generate issue worksheets.

def create_issue_sheet(
    workbook,
    sheet_name,
    issues,
    issue_prs,
    candidate
):
    worksheet = workbook.create_sheet(
        title=sheet_name
    )

    max_associated_prs = get_max_reference_count(
        issues,
        issue_prs,
        "id"
    )

    pr_headers = create_reference_headers(
        "Associated PR",
        max_associated_prs
    )

    headers = [
        "Issue",
        "Title",
        *pr_headers,
        "Milestone",
        "Milestone Status",
        "State",
        "Closed Date (UTC)",
        *REVIEW_HEADERS
    ]

    worksheet.append(headers)

    associated_pr_start_column = 3

    # Resolve column positions dynamically because
    # the number of associated PR columns may vary.
    milestone_status_column = (
        headers.index("Milestone Status") + 1
    )

    state_column = (
        headers.index("State") + 1
    )

    for issue in sorted(
        issues,
        key=lambda item: item["number"]
    ):
        # Display PRs from the selected release first,
        # followed by PRs from previous releases.
        associated_prs = sorted(
            issue_prs.get(
                issue["id"],
                []
            ),
            key=lambda item: (
                bool(item.get("release_tag")),
                item["number"]
            )
        )

        milestone = issue.get("milestone")

        if not milestone:
            milestone_status = "Missing"
        elif milestone["title"] != candidate:
            milestone_status = "Incorrect"
        else:
            milestone_status = "Correct"

        closed_at = issue.get("closedAt")

        pr_values = create_reference_values(
            associated_prs,
            max_associated_prs
        )

        row = append_row(
            worksheet,
            [
                f"#{issue['number']}",
                issue["title"],
                *pr_values,
                milestone_name(issue),
                milestone_status,
                issue["state"],
                closed_at[:10] if closed_at else "—",
                None,
                None
            ]
        )

        # Add the primary issue hyperlink.
        add_hyperlink(
            worksheet.cell(row, 1),
            issue["url"]
        )

        # Add an individual hyperlink for each associated PR.
        # The entire display label remains clickable,
        # including previous release information.
        add_reference_hyperlinks(
            worksheet,
            row,
            associated_pr_start_column,
            associated_prs
        )

        # Highlight milestone validation results.
        milestone_cell = worksheet.cell(
            row,
            milestone_status_column
        )

        if milestone_status == "Correct":
            milestone_cell.fill = SUCCESS_FILL
        else:
            milestone_cell.fill = WARNING_FILL

        # Highlight open issues.
        if issue["state"] == "OPEN":
            worksheet.cell(
                row,
                state_column
            ).fill = WARNING_FILL

    finalize_worksheet(worksheet)


# Main Excel report generation function.

def generate_excel_report(
    *,
    filename,
    metadata,
    overview,
    checks,
    merged_prs,
    all_issues,
    missing,
    mismatched,
    unlinked_prs,
    open_linked_issues,
    open_milestone_issues,
    completed_issues,
    issue_prs,
    pr_issues
):
    workbook = Workbook()

    candidate = metadata["Release milestone"]

    create_summary_sheet(
        workbook,
        metadata,
        overview,
        checks
    )

    create_pr_sheet(
        workbook,
        "Merged PRs",
        merged_prs,
        pr_issues
    )

    create_issue_sheet(
        workbook,
        "Completed Issues",
        all_issues,
        issue_prs,
        candidate
    )

    create_issue_sheet(
        workbook,
        "Missing Milestones",
        missing,
        issue_prs,
        candidate
    )

    create_issue_sheet(
        workbook,
        "Incorrect Milestones",
        mismatched,
        issue_prs,
        candidate
    )

    create_pr_sheet(
        workbook,
        "Merged PRs Without Issues",
        unlinked_prs,
        pr_issues
    )

    create_issue_sheet(
        workbook,
        "Open Linked Issues",
        open_linked_issues,
        issue_prs,
        candidate
    )

    create_issue_sheet(
        workbook,
        "Open Milestone Issues",
        open_milestone_issues,
        issue_prs,
        candidate
    )

    create_issue_sheet(
        workbook,
        "Completed Without Merged PRs",
        completed_issues,
        issue_prs,
        candidate
    )

    workbook.active = 0

    workbook.save(filename)

    print(
        f"Excel report generated successfully: "
        f"{filename}"
    )
