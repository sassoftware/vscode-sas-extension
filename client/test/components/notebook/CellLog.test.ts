// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";

import * as assert from "assert";
import proxyquire from "proxyquire";
import sinon from "sinon";

describe("notebook cell log status", () => {
  it("uses retained SAS logs for status and the Show Cell Log command", async () => {
    const registerProvider = sinon.stub().returns({ dispose() {} });
    const registerCommand = sinon.stub().returns({ dispose() {} });
    const {
      CellLog,
    }: typeof import("../../../src/components/notebook/CellLog") = proxyquire(
      "../../../src/components/notebook/CellLog",
      {
        vscode: {
          "@noCallThru": true,
          EventEmitter: vscode.EventEmitter,
          NotebookCellStatusBarItem: vscode.NotebookCellStatusBarItem,
          NotebookCellStatusBarAlignment: vscode.NotebookCellStatusBarAlignment,
          l10n: vscode.l10n,
          workspace: {
            registerTextDocumentContentProvider: () => ({ dispose() {} }),
            onDidCloseTextDocument: () => ({ dispose() {} }),
          },
          commands: { registerCommand },
          notebooks: {
            registerNotebookCellStatusBarItemProvider: registerProvider,
          },
        },
      },
    );
    const cellLog = new CellLog();
    const provider: vscode.NotebookCellStatusBarItemProvider =
      registerProvider.firstCall.args[1];
    for (const [type, text] of [
      ["note", "$(pass) Show Cell Log"],
      [
        "warning",
        "$(warning) Show Cell Log - Execution completed with warnings.",
      ],
      ["error", "$(error) Show Cell Log - Execution completed with errors."],
    ]) {
      const cell = {
        index: 0,
        kind: vscode.NotebookCellKind.Code,
        notebook: {} as vscode.NotebookDocument,
        executionSummary: undefined,
        document: { languageId: "sas" } as vscode.TextDocument,
        metadata: { sasExecutionLog: [{ type, line: "test" }] },
        outputs: [],
      } as vscode.NotebookCell;
      const item = await provider.provideCellStatusBarItems(
        cell,
        new vscode.CancellationTokenSource().token,
      );
      assert.ok(item && !Array.isArray(item));
      assert.strictEqual(item.text, text);
      assert.ok(item.command && typeof item.command !== "string");
      assert.strictEqual(item.command.command, "SAS.notebook.showCellLog");
      assert.strictEqual(item.command.arguments[0], cell);
    }
    assert.strictEqual(
      registerCommand.firstCall.args[0],
      "SAS.notebook.showCellLog",
    );
    cellLog.dispose();
  });
});
