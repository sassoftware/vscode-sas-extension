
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
        maximum_length = 0

        column_letter = get_column_letter(
            column[0].column
        )

        header = column[0].value

        # Keep sufficient space for manual review entries.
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

        for cell in column:
            if cell.value is not None:
                maximum_length = max(
                    maximum_length,
                    len(str(cell.value))
                )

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


def format_references(items):
    return ", ".join(
        f"#{item['number']}"
        for item in items
    ) or "—"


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

    headers = [
        "PR",
        "Title",
        "Author",
        "Merge Date (UTC)",
        "Linked Issues",
        *REVIEW_HEADERS
    ]

    worksheet.append(headers)

    for pr in sorted(
        pull_requests,
        key=lambda item: item["mergedAt"]
    ):
        issues = pr_issues.get(
            pr["number"],
            []
        )

        author = pr.get("author") or {}

        row = append_row(
            worksheet,
            [
                f"#{pr['number']}",
                pr["title"],
                author.get("login", "—"),
                pr["mergedAt"][:10],
                format_references(issues),
                None,
                None
            ]
        )

        add_hyperlink(
            worksheet.cell(row, 1),
            pr["url"]
        )

        if len(issues) == 1:
            add_hyperlink(
                worksheet.cell(row, 5),
                issues[0]["url"]
            )

        if not issues:
            worksheet.cell(
                row,
                5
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

    headers = [
        "Issue",
        "Title",
        "Associated PRs",
        "Milestone",
        "Milestone Status",
        "State",
        "Closed Date (UTC)",
        *REVIEW_HEADERS
    ]

    worksheet.append(headers)

    for issue in sorted(
        issues,
        key=lambda item: item["number"]
    ):
        associated_prs = issue_prs.get(
            issue["id"],
            []
        )

        milestone = issue.get("milestone")

        if not milestone:
            milestone_status = "Missing"
        elif milestone["title"] != candidate:
            milestone_status = "Incorrect"
        else:
            milestone_status = "Correct"

        closed_at = issue.get("closedAt")

        row = append_row(
            worksheet,
            [
                f"#{issue['number']}",
                issue["title"],
                format_references(associated_prs),
                milestone_name(issue),
                milestone_status,
                issue["state"],
                closed_at[:10] if closed_at else "—",
                None,
                None
            ]
        )

        add_hyperlink(
            worksheet.cell(row, 1),
            issue["url"]
        )

        if len(associated_prs) == 1:
            add_hyperlink(
                worksheet.cell(row, 3),
                associated_prs[0]["url"]
            )

        milestone_cell = worksheet.cell(
            row,
            5
        )

        if milestone_status == "Correct":
            milestone_cell.fill = SUCCESS_FILL
        else:
            milestone_cell.fill = WARNING_FILL

        if issue["state"] == "OPEN":
            worksheet.cell(
                row,
                6
            ).fill = WARNING_FILL

    finalize_worksheet(worksheet)


# Generate individual PR-Issue relationships.

def create_pr_issue_mapping_sheet(
    workbook,
    merged_prs,
    pr_issues
):
    worksheet = workbook.create_sheet(
        title="PR-Issue Mapping"
    )

    headers = [
        "PR",
        "PR Title",
        "Issue",
        "Issue Title",
        "Milestone",
        "Issue State",
        *REVIEW_HEADERS
    ]

    worksheet.append(headers)

    for pr in sorted(
        merged_prs,
        key=lambda item: item["number"]
    ):
        for issue in pr_issues.get(
            pr["number"],
            []
        ):
            row = append_row(
                worksheet,
                [
                    f"#{pr['number']}",
                    pr["title"],
                    f"#{issue['number']}",
                    issue["title"],
                    milestone_name(issue),
                    issue["state"],
                    None,
                    None
                ]
            )

            add_hyperlink(
                worksheet.cell(row, 1),
                pr["url"]
            )

            add_hyperlink(
                worksheet.cell(row, 3),
                issue["url"]
            )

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
    external_issues,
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

    create_issue_sheet(
        workbook,
        "External Issues",
        external_issues,
        issue_prs,
        candidate
    )

    create_pr_issue_mapping_sheet(
        workbook,
        merged_prs,
        pr_issues
    )

    workbook.active = 0

    workbook.save(filename)

    print(
        f"Excel report generated successfully: "
        f"{filename}"
    )
