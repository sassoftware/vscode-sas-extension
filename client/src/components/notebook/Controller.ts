// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";
import type { BaseLanguageClient } from "vscode-languageclient";

import { isAxiosError } from "axios";

import { LogLine, RunResult } from "../../connection";
import { getSession } from "../../connection";
import { appendExecutionLogFn } from "../logViewer";
import { SASCodeDocument } from "../utils/SASCodeDocument";
import { getCodeDocumentConstructionParameters } from "../utils/SASCodeDocumentHelper";
import { Deferred, deferred } from "../utils/deferred";
import { getNotebookCleanOutput } from "../utils/settings";
import { buildPythonError, processPythonLog } from "./PythonOutputProcessor";
import { SAS_LOG_METADATA_KEY } from "./Serializer";

export class NotebookController {
  readonly controllerId = "sas-notebook-controller-id";
  readonly notebookType = "sas-notebook";
  readonly label = "SAS Notebook";
  readonly supportedLanguages = ["sas", "sql", "python", "r"];

  private readonly _controller: vscode.NotebookController;
  private _executionOrder = 0;
  private _interrupted: Deferred<void> | undefined;
  private _executionQueue: Promise<void> = Promise.resolve();
  private _generation = 0;
  private _disposed = false;
  private _cancellation: vscode.CancellationTokenSource | undefined;
  private _running = false;

  constructor(
    private readonly client?: BaseLanguageClient,
    private readonly onCellLogPersisted?: (
      cell: vscode.NotebookCell,
      logs: LogLine[],
    ) => void,
  ) {
    this._controller = vscode.notebooks.createNotebookController(
      this.controllerId,
      this.notebookType,
      this.label,
    );

    this._controller.supportedLanguages = this.supportedLanguages;
    this._controller.supportsExecutionOrder = true;
    this._controller.executeHandler = this._execute.bind(this);
    this._controller.interruptHandler = this._interrupt.bind(this);
  }

  dispose(): void {
    this._disposed = true;
    this._interrupt();
    this._controller.dispose();
  }

  private _execute(cells: vscode.NotebookCell[]): Promise<void> {
    const generation = this._generation;
    const pending = this._executionQueue.then(async () => {
      if (this._disposed || generation !== this._generation) {
        return;
      }
      await this._executeCells(cells);
    });
    this._executionQueue = pending.catch(() => {});
    return pending;
  }

  private async _executeCells(cells: vscode.NotebookCell[]): Promise<void> {
    this._interrupted = undefined;
    const cancellation = new vscode.CancellationTokenSource();
    this._cancellation = cancellation;

    try {
      const session = getSession();
      await session.setup();
      for (const cell of cells) {
        await this._doExecution(cell);
      }
    } catch (err) {
      if (!this._disposed && !cancellation.token.isCancellationRequested) {
        vscode.window.showErrorMessage(
          err.response?.data ? JSON.stringify(err.response.data) : err.message,
        );
      }
    } finally {
      this._interrupted?.resolve();
      this._cancellation = undefined;
      cancellation.dispose();
    }
  }

  private async _doExecution(cell: vscode.NotebookCell): Promise<void> {
    if (this._interrupted || this._disposed) {
      return;
    }

    const execution = this._controller.createNotebookCellExecution(cell);
    execution.executionOrder = ++this._executionOrder;
    execution.start(Date.now()); // Keep track of elapsed time to execute cell.

    const isPythonCell = cell.document.languageId === "python";
    const session = getSession();
    let logs: LogLine[] = [];
    let collecting = false;
    const cellCancellation = execution.token?.onCancellationRequested(() =>
      this._interrupt(),
    );

    const parameters = getCodeDocumentConstructionParameters(cell.document);
    const codeDoc = new SASCodeDocument(parameters);

    const cleanOutput = getNotebookCleanOutput();
    let executionSuccess: boolean | undefined;
    let retainLog = true;
    let stopRemainingCells = false;

    try {
      if (Array.isArray(cell.metadata[SAS_LOG_METADATA_KEY])) {
        retainLog = false;
        try {
          const edit = new vscode.WorkspaceEdit();
          edit.set(cell.notebook.uri, [
            vscode.NotebookEdit.updateCellMetadata(cell.index, {
              ...cell.metadata,
              [SAS_LOG_METADATA_KEY]: [],
            }),
          ]);
          if (!(await vscode.workspace.applyEdit(edit))) {
            throw new Error("Notebook metadata edit was rejected.");
          }
          retainLog = true;
        } catch {
          if (!this._interrupted && !this._disposed) {
            vscode.window.showErrorMessage(
              vscode.l10n.t(
                "Unable to start the cell because its previous SAS log could not be cleared.",
              ),
            );
          }
          return;
        }
      }
      if (this._interrupted || this._disposed) {
        return;
      }
      await execution.clearOutput();
      if (this._interrupted || this._disposed) {
        return;
      }
      const code =
        isPythonCell && cleanOutput
          ? await codeDoc.getWrappedNotebookCode(
              this.client,
              this._cancellation?.token,
            )
          : codeDoc.getWrappedCode();
      if (this._interrupted || this._disposed) {
        return;
      }
      collecting = true;
      session.onExecutionLogFn = (logLines) => {
        if (collecting) {
          logs = logs.concat(logLines);
          appendExecutionLogFn(logLines);
        }
      };
      this._running = true;
      let result: RunResult;
      try {
        result = await session.run(code, {
          baseDirectory: codeDoc.getBaseDirectory(),
        });
      } finally {
        this._running = false;
        collecting = false;
      }
      if (this._interrupted || this._disposed) {
        return;
      }

      const outputs: vscode.NotebookCellOutput[] = [];
      const outputItems: vscode.NotebookCellOutputItem[] = [];
      let success = true;

      if (isPythonCell && cleanOutput) {
        // Existing Python cleanup logic

        const pythonOutput = processPythonLog(
          logs,
          codeDoc.getPythonAutodisplayId(),
        );

        // ODS output (from SAS.show(), SAS.pyplot(), etc.) is always shown
        if (result.html5?.length) {
          outputItems.push(
            vscode.NotebookCellOutputItem.text(
              result.html5,
              "application/vnd.sas.ods.html5",
            ),
          );
        }

        if (pythonOutput.isPythonError) {
          success = false;

          const pyErr = buildPythonError(pythonOutput.errorLines);

          outputItems.push(
            vscode.NotebookCellOutputItem.error({
              name: pyErr.name,
              message: pyErr.message,
              stack: pyErr.stack,
            }),
          );
        } else if (pythonOutput.isSASError) {
          success = false;

          outputItems.push(
            vscode.NotebookCellOutputItem.json(
              pythonOutput.outputLines,
              "application/vnd.sas.compute.log.lines",
            ),
          );
        } else {
          if (pythonOutput.outputLines.length > 0) {
            outputItems.push(
              vscode.NotebookCellOutputItem.json(
                pythonOutput.outputLines,
                "application/vnd.sas.compute.log.lines",
              ),
            );
          }
        }
      } else {
        const hasErrors = logs.some((line) => line.type === "error");
        const hasWarnings = logs.some(
          (line) => line.type === "warning" || line.line.startsWith("WARNING:"),
        );

        success = !hasErrors;

        if (hasErrors || hasWarnings) {
          outputs.push(
            new vscode.NotebookCellOutput([
              vscode.NotebookCellOutputItem.text(
                hasErrors
                  ? vscode.l10n.t(
                      "⚠ Execution completed with errors. See the cell status bar or cell menu for details.",
                    )
                  : vscode.l10n.t(
                      "⚠ Execution completed with warnings. See the cell status bar or cell menu for details.",
                    ),
              ),
            ]),
          );
        }

        if (result.html5?.length) {
          outputs.push(
            new vscode.NotebookCellOutput([
              vscode.NotebookCellOutputItem.text(
                result.html5,
                "application/vnd.sas.ods.html5",
              ),
            ]),
          );
        }
      }

      if (outputItems.length > 0) {
        outputs.push(new vscode.NotebookCellOutput(outputItems));
      }
      await execution.replaceOutput(outputs);
      executionSuccess = success;
    } catch (error) {
      if (this._interrupted || this._disposed) {
        return;
      }
      if (isPythonCell) {
        const contextLines: LogLine[] = [
          { type: "error", line: vscode.l10n.t("Execution failed.") },
        ];
        logs = logs.concat(contextLines);
        appendExecutionLogFn(contextLines);
        execution.replaceOutput([
          new vscode.NotebookCellOutput([
            vscode.NotebookCellOutputItem.error(error),
          ]),
        ]);
      } else {
        const context = [vscode.l10n.t("Execution failed.")];
        if (isAxiosError(error)) {
          if (error.response?.status) {
            context.push(`HTTP ${error.response.status}`);
          }
          const data = error.response?.data;
          if (typeof data?.errorCode === "number") {
            context.push(`Compute error ${data.errorCode}`);
          }
        }
        const contextLines: LogLine[] = [
          { type: "error", line: context.join("\n") },
        ];
        logs = logs.concat(contextLines);
        appendExecutionLogFn(contextLines);
        await execution.replaceOutput([
          new vscode.NotebookCellOutput([
            vscode.NotebookCellOutputItem.text(
              vscode.l10n.t(
                "⚠ Execution completed with errors. See the cell status bar or cell menu for details.",
              ),
            ),
          ]),
        ]);
      }
      executionSuccess = false;
      stopRemainingCells = true;
    } finally {
      collecting = false;
      cellCancellation?.dispose();
      try {
        if (retainLog && !cell.notebook.isClosed && cell.index >= 0) {
          let saved = false;
          try {
            const edit = new vscode.WorkspaceEdit();
            edit.set(cell.notebook.uri, [
              vscode.NotebookEdit.updateCellMetadata(cell.index, {
                ...cell.metadata,
                [SAS_LOG_METADATA_KEY]: logs,
              }),
            ]);
            saved = await vscode.workspace.applyEdit(edit);
          } catch {
            saved = false;
          }
          if (!saved) {
            appendExecutionLogFn([
              {
                type: "warning",
                line: vscode.l10n.t(
                  "Unable to retain the SAS log for notebook export.",
                ),
              },
            ]);
            vscode.window.showWarningMessage(
              vscode.l10n.t(
                "Unable to retain the cell log. See the SAS Log for details.",
              ),
            );
          } else if (this.isCellValidForLogRefresh(cell)) {
            try {
              this.onCellLogPersisted?.(cell, [...logs]);
            } catch (error) {
              console.error("Unable to refresh the retained cell log:", error);
            }
          }
        }
      } finally {
        if (!this.endInterruptedExecution(execution)) {
          execution.end(executionSuccess, Date.now());
        }
        if (stopRemainingCells && !this._interrupted) {
          this._interrupted = deferred();
        }
        this._interrupted?.resolve();
      }
    }
  }

  private isCellValidForLogRefresh(cell: vscode.NotebookCell): boolean {
    try {
      if (
        !cell?.notebook ||
        cell.notebook.isClosed ||
        cell.index < 0 ||
        typeof cell.notebook.cellAt !== "function"
      ) {
        return false;
      }
      return cell.notebook.cellAt(cell.index) === cell;
    } catch (error) {
      console.error("Unable to validate the retained cell log:", error);
      return false;
    }
  }

  private endInterruptedExecution(
    execution: vscode.NotebookCellExecution,
  ): boolean {
    const interruption = this._interrupted;
    if (
      !interruption &&
      !this._disposed &&
      !this._cancellation?.token.isCancellationRequested
    ) {
      return false;
    }
    execution.end(undefined, Date.now());
    interruption?.resolve();
    return true;
  }

  private _interrupt() {
    ++this._generation;
    this._cancellation?.cancel();
    if (this._interrupted) {
      return;
    }
    this._interrupted = deferred();
    const interruption = this._interrupted;
    if (!this._cancellation) {
      interruption.resolve();
      return;
    }
    vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: vscode.l10n.t("Cancelling job..."),
      },
      () => interruption.promise,
    );
    if (this._running) {
      const session = getSession();
      session.cancel?.();
    }
  }
}
