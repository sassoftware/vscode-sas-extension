// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";

import * as path from "path";

import type { LogLine } from "../../connection";
import { SUPPORTED_CELL_LANGUAGES, getStoredSasLog } from "./Serializer";

const scheme = "sas-cell-log";
const command = "SAS.notebook.showCellLog";
const logMime = "application/vnd.sas.compute.log.lines";

function getCellLog(cell: vscode.NotebookCell): LogLine[] | undefined {
  if (!SUPPORTED_CELL_LANGUAGES.includes(cell.document.languageId)) {
    return undefined;
  }
  let parsed: unknown = getStoredSasLog(cell);
  if (parsed === undefined) {
    if (cell.document.languageId === "python") {
      return undefined;
    }
    const item = cell.outputs
      .flatMap((output) => output.items)
      .find((output) => output.mime === logMime);
    if (!item) {
      return undefined;
    }
    parsed = JSON.parse(new TextDecoder().decode(item.data));
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (line) =>
        line && typeof line.line === "string" && typeof line.type === "string",
    )
  ) {
    throw new Error(vscode.l10n.t("The cell log has an invalid format."));
  }
  return parsed;
}

export class CellLog implements vscode.Disposable {
  private readonly snapshots = new Map<string, string>();
  private readonly uris = new WeakMap<vscode.NotebookCell, vscode.Uri>();
  private nextLogNumber = 1;
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  private readonly subscriptions: vscode.Disposable[];

  constructor() {
    this.subscriptions = [
      this.changed,
      vscode.workspace.registerTextDocumentContentProvider(scheme, {
        onDidChange: this.changed.event,
        provideTextDocumentContent: (uri) => {
          const content = this.snapshots.get(uri.toString());
          if (content === undefined) {
            throw new Error(
              vscode.l10n.t("This cell log is no longer available."),
            );
          }
          return content;
        },
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        if (document.uri.scheme === scheme) {
          this.snapshots.delete(document.uri.toString());
        }
      }),
      vscode.commands.registerCommand(command, (cell: vscode.NotebookCell) =>
        this.show(cell),
      ),
      vscode.notebooks.registerNotebookCellStatusBarItemProvider(
        "sas-notebook",
        {
          provideCellStatusBarItems: (cell) => {
            let logs: LogLine[] | undefined;
            try {
              logs = getCellLog(cell);
            } catch (error) {
              console.error("Unable to read notebook cell log:", error);
              return;
            }
            const hasErrors = logs?.some((line) => line.type === "error");
            const hasWarnings = logs?.some(
              (line) =>
                line.type === "warning" || line.line.startsWith("WARNING:"),
            );

            if (!logs?.length) {
              return;
            }

            let icon: string;
            let text: string;

            if (hasErrors) {
              icon = "error";
              text = vscode.l10n.t(
                "Show Cell Log - Execution completed with errors.",
              );
            } else if (hasWarnings) {
              icon = "warning";
              text = vscode.l10n.t(
                "Show Cell Log - Execution completed with warnings.",
              );
            } else if (cell.executionSummary?.success === false) {
              icon = "error";
              text = vscode.l10n.t("Show Cell Log");
            } else if (cell.executionSummary?.success === true) {
              icon = "pass";
              text = vscode.l10n.t("Show Cell Log");
            } else {
              icon = "output";
              text = vscode.l10n.t("Show Cell Log");
            }
            const item = new vscode.NotebookCellStatusBarItem(
              `$(${icon}) ${text}`,
              vscode.NotebookCellStatusBarAlignment.Left,
            );
            item.command = {
              title: vscode.l10n.t("Show Cell Log"),
              command,
              arguments: [cell],
            };
            item.tooltip = vscode.l10n.t("Open the log for this cell.");
            return item;
          },
        },
      ),
    ];
    if (typeof vscode.workspace.onDidChangeNotebookDocument === "function") {
      this.subscriptions.push(
        vscode.workspace.onDidChangeNotebookDocument((event) => {
          for (const change of event.contentChanges) {
            for (const removedCell of change.removedCells) {
              if (
                this.isCellPresent(
                  event.notebook,
                  removedCell,
                  change.addedCells ?? [],
                )
              ) {
                continue;
              }
              const uri = this.uris.get(removedCell);
              if (!uri) {
                continue;
              }
              this.closeLogTabs(uri);
              this.snapshots.delete(uri.toString());
              this.uris.delete(removedCell);
            }
          }
        }),
      );
    }
    if (typeof vscode.workspace.onDidCloseNotebookDocument === "function") {
      this.subscriptions.push(
        vscode.workspace.onDidCloseNotebookDocument((notebook) => {
          const notebookUri = notebook.uri.toString();
          const matchingUris: vscode.Uri[] = [];
          for (const key of this.snapshots.keys()) {
            try {
              const uri = vscode.Uri.parse(key);
              if (
                uri.scheme === scheme &&
                this.getNotebookUri(uri) === notebookUri
              ) {
                matchingUris.push(uri);
              }
            } catch {
              // Ignore malformed virtual URIs.
            }
          }
          for (const uri of matchingUris) {
            this.closeLogTabs(uri);
            this.snapshots.delete(uri.toString());
          }
        }),
      );
    }
  }

  async show(cell: vscode.NotebookCell): Promise<void> {
    if (!this.isValidCell(cell)) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("Select a SAS notebook cell to show its log."),
      );
      return;
    }

    let uri: vscode.Uri | undefined;
    try {
      const logs = getCellLog(cell);
      if (!logs?.length) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t("No retained log is available for this cell."),
        );
        return;
      }
      uri = this.uris.get(cell);
      if (!uri) {
        const notebookName = path.posix
          .basename(cell.notebook.uri.path.replace(/\\/g, "/"))
          .replace(/\.sasnb$/i, "");
        uri = vscode.Uri.from({
          scheme,
          path: `/${notebookName} - SAS Log ${this.nextLogNumber}.log`,
          query: JSON.stringify([
            cell.notebook.uri.toString(),
            cell.document.uri.toString(),
          ]),
        });
        this.uris.set(cell, uri);
        this.nextLogNumber++;
      }
      const key = uri.toString();
      const content = logs.map((line) => line.line).join("\n");
      const previous = this.snapshots.get(key);
      this.snapshots.set(key, content);
      if (previous !== content) {
        this.changed.fire(uri);
      }
      const document =
        vscode.workspace.textDocuments.find(
          (document) => !document.isClosed && document.uri.toString() === key,
        ) ?? (await vscode.workspace.openTextDocument(uri));
      const group = vscode.window.tabGroups.all.find((group) =>
        group.tabs.some(
          (tab) =>
            tab.input instanceof vscode.TabInputText &&
            tab.input.uri.toString() === key,
        ),
      );
      await vscode.window.showTextDocument(document, {
        viewColumn: group?.viewColumn ?? vscode.ViewColumn.Beside,
        preview: false,
      });
    } catch (error) {
      if (uri) {
        this.snapshots.delete(uri.toString());
      }
      void vscode.window.showErrorMessage(
        vscode.l10n.t("Unable to open the cell log: {0}", String(error)),
      );
    }
  }

  refresh(cell: vscode.NotebookCell, logs: LogLine[]): void {
    if (!this.isValidCell(cell)) {
      return;
    }
    const uri = this.uris.get(cell);
    if (!uri || !this.isLogTabOpen(uri)) {
      return;
    }
    const content = logs.map((line) => line.line).join("\n");
    const key = uri.toString();
    const previous = this.snapshots.get(key);
    this.snapshots.set(key, content);
    if (previous !== content) {
      this.changed.fire(uri);
    }
  }

  private isCellPresent(
    notebook: vscode.NotebookDocument,
    removedCell: vscode.NotebookCell,
    addedCells: readonly vscode.NotebookCell[],
  ): boolean {
    if (addedCells.includes(removedCell)) {
      return true;
    }
    const removedDocumentUri = removedCell.document.uri.toString();
    if (
      addedCells.some(
        (cell) => cell.document.uri.toString() === removedDocumentUri,
      )
    ) {
      return true;
    }
    if (typeof notebook.getCells === "function") {
      for (const cell of notebook.getCells()) {
        if (
          cell === removedCell ||
          cell.document.uri.toString() === removedDocumentUri
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private getNotebookUri(uri: vscode.Uri): string | undefined {
    try {
      const parsed: unknown = JSON.parse(uri.query);
      if (Array.isArray(parsed) && typeof parsed[0] === "string") {
        return parsed[0];
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private isValidCell(cell: vscode.NotebookCell | undefined): boolean {
    try {
      return (
        !!cell?.notebook &&
        cell.notebook.notebookType === "sas-notebook" &&
        !cell.notebook.isClosed &&
        cell.index >= 0 &&
        typeof cell.notebook.cellAt === "function" &&
        cell.notebook.cellAt(cell.index) === cell
      );
    } catch {
      return false;
    }
  }

  private isLogTabOpen(uri: vscode.Uri): boolean {
    return vscode.window.tabGroups.all.some((group) =>
      group.tabs.some(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          tab.input.uri.toString() === uri.toString(),
      ),
    );
  }

  private closeLogTabs(uri: vscode.Uri): void {
    const matchingTabs = vscode.window.tabGroups.all.flatMap((group) =>
      group.tabs.filter(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          tab.input.uri.toString() === uri.toString(),
      ),
    );
    if (matchingTabs.length === 0) {
      return;
    }
    try {
      const closing = vscode.window.tabGroups.close(matchingTabs);
      void Promise.resolve(closing).catch(() => {});
    } catch {
      // Tab cleanup must not interrupt notebook editing.
    }
  }

  dispose(): void {
    this.subscriptions.forEach((subscription) => subscription.dispose());
    this.snapshots.clear();
  }
}
