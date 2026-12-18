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
      ["note", "$(output) Show Cell Log"],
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
    for (const [logs, text, executionSummary] of [
      [
        [{ type: "normal", line: "hello" }],
        "$(output) Show Cell Log",
        undefined,
      ],
      [
        [{ type: "normal", line: "WARNING: test" }],
        "$(warning) Show Cell Log - Execution completed with warnings.",
        { success: false },
      ],
      [
        [{ type: "warning", line: "test" }],
        "$(warning) Show Cell Log - Execution completed with warnings.",
        { success: false },
      ],
      [
        [
          { type: "warning", line: "warning" },
          { type: "error", line: "error" },
        ],
        "$(error) Show Cell Log - Execution completed with errors.",
        { success: true },
      ],
    ] as const) {
      const cell = {
        index: 0,
        kind: vscode.NotebookCellKind.Code,
        notebook: {} as vscode.NotebookDocument,
        executionSummary,
        document: { languageId: "python" } as vscode.TextDocument,
        metadata: { sasExecutionLog: logs },
        outputs: [],
      } as vscode.NotebookCell;
      const item = await provider.provideCellStatusBarItems(
        cell,
        new vscode.CancellationTokenSource().token,
      );
      assert.ok(item && !Array.isArray(item));
      assert.strictEqual(item.text, text);
    }
    const outcomes: [
      vscode.NotebookCellExecutionSummary | undefined,
      string,
    ][] = [
      [{ success: true }, "$(pass) Show Cell Log"],
      [{ success: false }, "$(error) Show Cell Log"],
      [{ success: undefined }, "$(output) Show Cell Log"],
      [undefined, "$(output) Show Cell Log"],
    ];
    for (const languageId of ["sas", "python"]) {
      for (const type of ["normal", "note"]) {
        const cell = {
          index: 0,
          kind: vscode.NotebookCellKind.Code,
          notebook: {} as vscode.NotebookDocument,
          executionSummary: outcomes[0][0],
          document: { languageId } as vscode.TextDocument,
          metadata: { sasExecutionLog: [{ type, line: "test" }] },
          outputs: [],
        };
        for (const [executionSummary, text] of outcomes) {
          cell.executionSummary = executionSummary;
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
      }
    }
    const oldPythonCell = {
      index: 0,
      kind: vscode.NotebookCellKind.Code,
      notebook: {} as vscode.NotebookDocument,
      executionSummary: undefined,
      document: { languageId: "python" } as vscode.TextDocument,
      metadata: {},
      outputs: [
        new vscode.NotebookCellOutput([
          vscode.NotebookCellOutputItem.json(
            [{ type: "normal", line: "clean output" }],
            "application/vnd.sas.compute.log.lines",
          ),
        ]),
      ],
    } as vscode.NotebookCell;
    assert.strictEqual(
      await provider.provideCellStatusBarItems(
        oldPythonCell,
        new vscode.CancellationTokenSource().token,
      ),
      undefined,
    );
    const oldSasCell = {
      ...oldPythonCell,
      document: { languageId: "sas" } as vscode.TextDocument,
    };
    const legacyItem = await provider.provideCellStatusBarItems(
      oldSasCell,
      new vscode.CancellationTokenSource().token,
    );
    assert.ok(legacyItem && !Array.isArray(legacyItem));
    assert.strictEqual(legacyItem.text, "$(output) Show Cell Log");
    assert.ok(legacyItem.command && typeof legacyItem.command !== "string");
    assert.strictEqual(legacyItem.command.command, "SAS.notebook.showCellLog");
    assert.strictEqual(legacyItem.command.arguments[0], oldSasCell);
    assert.strictEqual(
      registerCommand.firstCall.args[0],
      "SAS.notebook.showCellLog",
    );
    cellLog.dispose();
  });

  it("reuses Python log documents and keeps cell snapshots separate", async () => {
    let provideContent: (uri: vscode.Uri) => string;
    const textDocuments: Array<{ uri: vscode.Uri; isClosed: boolean }> = [];
    const openTextDocument = sinon.stub().callsFake(async (uri: vscode.Uri) => {
      const document = { uri, isClosed: false };
      textDocuments.push(document);
      return document;
    });
    const showTextDocument = sinon.stub().resolves();
    const groups: Array<{
      viewColumn: vscode.ViewColumn;
      tabs: Array<{ input: vscode.TabInputText }>;
    }> = [];
    const {
      CellLog,
    }: typeof import("../../../src/components/notebook/CellLog") = proxyquire(
      "../../../src/components/notebook/CellLog",
      {
        vscode: {
          "@noCallThru": true,
          EventEmitter: vscode.EventEmitter,
          Uri: vscode.Uri,
          ViewColumn: vscode.ViewColumn,
          TabInputText: vscode.TabInputText,
          NotebookCellStatusBarItem: vscode.NotebookCellStatusBarItem,
          NotebookCellStatusBarAlignment: vscode.NotebookCellStatusBarAlignment,
          l10n: vscode.l10n,
          workspace: {
            registerTextDocumentContentProvider: (_scheme, provider) => {
              provideContent = provider.provideTextDocumentContent;
              return { dispose() {} };
            },
            onDidCloseTextDocument: () => ({ dispose() {} }),
            textDocuments,
            openTextDocument,
          },
          commands: { registerCommand: () => ({ dispose() {} }) },
          notebooks: {
            registerNotebookCellStatusBarItemProvider: () => ({ dispose() {} }),
          },
          window: {
            tabGroups: { all: groups },
            showTextDocument,
            showErrorMessage: sinon.stub(),
            showWarningMessage: sinon.stub(),
            showInformationMessage: sinon.stub(),
          },
        },
      },
    );
    const cellLog = new CellLog();
    const notebook = {
      notebookType: "sas-notebook",
      isClosed: false,
      uri: vscode.Uri.file("C:\\test.sasnb"),
      cellAt: (index: number) => cells[index],
    } as vscode.NotebookDocument;
    const cells = [0, 1].map(
      (index) =>
        ({
          index,
          kind: vscode.NotebookCellKind.Code,
          executionSummary: undefined,
          document: {
            languageId: "python",
            uri: vscode.Uri.parse(`vscode-notebook-cell:/test/cell${index}`),
          } as vscode.TextDocument,
          metadata: {
            sasExecutionLog: [{ type: "normal", line: `cell ${index}` }],
          },
          outputs: [],
          notebook,
        }) as vscode.NotebookCell,
    );

    await cellLog.show(cells[0]);
    const firstUri = openTextDocument.firstCall.args[0];
    assert.strictEqual(provideContent(firstUri), "cell 0");
    groups.push({
      viewColumn: vscode.ViewColumn.Three,
      tabs: [{ input: new vscode.TabInputText(firstUri) }],
    });
    cells[0].metadata.sasExecutionLog[0].line = "rerun";
    await cellLog.show(cells[0]);
    assert.strictEqual(openTextDocument.callCount, 1);
    assert.strictEqual(
      showTextDocument.secondCall.args[1].viewColumn,
      vscode.ViewColumn.Three,
    );
    assert.strictEqual(provideContent(firstUri), "rerun");
    await cellLog.show(cells[1]);
    assert.strictEqual(openTextDocument.callCount, 2);
    assert.notStrictEqual(
      openTextDocument.secondCall.args[0].toString(),
      firstUri.toString(),
    );
    assert.strictEqual(
      provideContent(openTextDocument.secondCall.args[0]),
      "cell 1",
    );
    assert.strictEqual(showTextDocument.callCount, 3);
    cellLog.dispose();
  });
});
