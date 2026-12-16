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
    let closeDocument: (document: vscode.TextDocument) => void;
    const changes: vscode.Uri[] = [];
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
              provider.onDidChange((uri: vscode.Uri) => changes.push(uri));
              return { dispose() {} };
            },
            onDidCloseTextDocument: (listener) => {
              closeDocument = listener;
              return { dispose() {} };
            },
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
    const createCells = (uri: vscode.Uri) => {
      const notebook = {
        notebookType: "sas-notebook",
        isClosed: false,
        uri,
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
              uri: vscode.Uri.from({
                scheme: "vscode-notebook-cell",
                path: `/cell${index}`,
                query: uri.toString(),
              }),
            } as vscode.TextDocument,
            metadata: {
              sasExecutionLog: [{ type: "normal", line: `cell ${index}` }],
            },
            outputs: [],
            notebook,
          }) as vscode.NotebookCell,
      );
      return cells;
    };
    const cells = createCells(vscode.Uri.file("C:\\test.sasnb"));

    await cellLog.show(cells[0]);
    const firstUri = openTextDocument.firstCall.args[0];
    assert.strictEqual(firstUri.scheme, "sas-cell-log");
    assert.strictEqual(firstUri.path, "/test - SAS Log 1.log");
    assert.deepStrictEqual(JSON.parse(firstUri.query), [
      cells[0].notebook.uri.toString(),
      cells[0].document.uri.toString(),
    ]);
    assert.strictEqual(provideContent(firstUri), "cell 0");
    groups.push({
      viewColumn: vscode.ViewColumn.Three,
      tabs: [{ input: new vscode.TabInputText(firstUri) }],
    });
    cells[0].metadata.sasExecutionLog[0].line = "rerun";
    await cellLog.show(cells[0]);
    assert.strictEqual(openTextDocument.callCount, 1);
    assert.strictEqual(showTextDocument.secondCall.args[0].uri, firstUri);
    assert.strictEqual(
      showTextDocument.secondCall.args[1].viewColumn,
      vscode.ViewColumn.Three,
    );
    assert.strictEqual(provideContent(firstUri), "rerun");
    assert.deepStrictEqual(
      changes.map((uri) => uri.toString()),
      [firstUri.toString(), firstUri.toString()],
    );
    await cellLog.show(cells[0]);
    assert.strictEqual(openTextDocument.callCount, 1);
    assert.strictEqual(changes.length, 2);
    await cellLog.show(cells[1]);
    assert.strictEqual(openTextDocument.callCount, 2);
    assert.strictEqual(
      openTextDocument.secondCall.args[0].path,
      "/test - SAS Log 2.log",
    );
    assert.notStrictEqual(
      openTextDocument.secondCall.args[0].toString(),
      firstUri.toString(),
    );
    assert.strictEqual(
      provideContent(openTextDocument.secondCall.args[0]),
      "cell 1",
    );
    const notebookCases = [
      [vscode.Uri.parse("untitled:Untitled-1.sasnb"), "Untitled-1"],
      [vscode.Uri.parse("untitled:Untitled-2"), "Untitled-2"],
      [vscode.Uri.file("C:\\other\\Analysis.sasnb"), "Analysis"],
      [vscode.Uri.file("C:\\other\\A # 100% report.sasnb"), "A # 100% report"],
      [vscode.Uri.file("C:\\different\\test.sasnb"), "test"],
    ] as const;
    for (const [
      index,
      [notebookUri, notebookName],
    ] of notebookCases.entries()) {
      const [cell] = createCells(notebookUri);
      cell.metadata.sasExecutionLog[0].line = notebookName;
      await cellLog.show(cell);
      const logUri = openTextDocument.lastCall.args[0];
      assert.strictEqual(
        logUri.path,
        `/${notebookName} - SAS Log ${index + 3}.log`,
      );
      assert.deepStrictEqual(JSON.parse(logUri.query), [
        notebookUri.toString(),
        cell.document.uri.toString(),
      ]);
      assert.strictEqual(provideContent(logUri), notebookName);
      assert.notStrictEqual(logUri.toString(), firstUri.toString());
    }
    assert.strictEqual(provideContent(firstUri), "rerun");
    assert.strictEqual(openTextDocument.callCount, 2 + notebookCases.length);
    assert.strictEqual(showTextDocument.callCount, 4 + notebookCases.length);

    groups.length = 0;
    textDocuments[0].isClosed = true;
    closeDocument(textDocuments[0] as vscode.TextDocument);
    assert.throws(() => provideContent(firstUri), /no longer available/);
    await cellLog.show(cells[0]);
    assert.strictEqual(openTextDocument.lastCall.args[0], firstUri);
    assert.strictEqual(provideContent(firstUri), "rerun");
    const [nextCell] = createCells(vscode.Uri.file("C:\\next.sasnb"));
    await cellLog.show(nextCell);
    assert.strictEqual(
      openTextDocument.lastCall.args[0].path,
      "/next - SAS Log 8.log",
    );
    cellLog.dispose();
  });

  it("refreshes only open cell logs and clears empty final logs", async () => {
    let provideContent: (uri: vscode.Uri) => string;
    const changes: vscode.Uri[] = [];
    const textDocuments: Array<{ uri: vscode.Uri; isClosed: boolean }> = [];
    const groups: Array<{
      viewColumn: vscode.ViewColumn;
      tabs: Array<{ input: vscode.TabInputText }>;
    }> = [];
    const openTextDocument = sinon.stub().callsFake(async (uri: vscode.Uri) => {
      const document = { uri, isClosed: false };
      textDocuments.push(document);
      return document;
    });
    const showTextDocument = sinon.stub().resolves();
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
              provider.onDidChange((uri: vscode.Uri) => changes.push(uri));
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
    const notebookUri = vscode.Uri.file("C:\\refresh.sasnb");
    const cells = [0, 1].map((index) => {
      const cell = {
        index,
        kind: vscode.NotebookCellKind.Code,
        executionSummary: undefined,
        document: {
          languageId: index === 0 ? "python" : "python",
          uri: vscode.Uri.from({
            scheme: "vscode-notebook-cell",
            path: `/refresh-cell${index}`,
            query: notebookUri.toString(),
          }),
        } as vscode.TextDocument,
        metadata: {
          sasExecutionLog: [{ type: "normal", line: `old ${index}` }],
        },
        outputs: [],
      } as unknown as vscode.NotebookCell;
      return cell;
    });
    const notebook = {
      notebookType: "sas-notebook",
      isClosed: false,
      uri: notebookUri,
      getCells: () => cells,
      cellAt: (index: number) => cells[index],
    } as unknown as vscode.NotebookDocument;
    cells.forEach((cell) => Object.assign(cell, { notebook }));

    const retainedLogs = cells[0].metadata.sasExecutionLog;
    Object.assign(cells[0], { metadata: { sasExecutionLog: [] } });
    await cellLog.show(cells[0]);
    assert.strictEqual(openTextDocument.callCount, 0);
    Object.assign(cells[0], { metadata: { sasExecutionLog: retainedLogs } });
    await cellLog.show(cells[0]);
    await cellLog.show(cells[1]);
    const firstUri = openTextDocument.firstCall.args[0];
    const secondUri = openTextDocument.secondCall.args[0];
    assert.strictEqual(firstUri.path, "/refresh - SAS Log 1.log");
    assert.strictEqual(secondUri.path, "/refresh - SAS Log 2.log");
    groups.push({
      viewColumn: vscode.ViewColumn.One,
      tabs: [
        { input: new vscode.TabInputText(firstUri) },
        { input: new vscode.TabInputText(secondUri) },
      ],
    });

    const originalCell = cells[0];
    cells.reverse();
    cells.forEach((cell, index) => Object.assign(cell, { index }));
    cellLog.refresh(originalCell, [{ type: "normal", line: "new cell 1" }]);
    assert.strictEqual(provideContent(firstUri), "new cell 1");
    assert.strictEqual(provideContent(secondUri), "old 1");
    assert.strictEqual(openTextDocument.callCount, 2);
    assert.strictEqual(showTextDocument.callCount, 2);

    cellLog.refresh(originalCell, []);
    assert.strictEqual(provideContent(firstUri), "");
    assert.strictEqual(changes.length, 4);

    groups.length = 0;
    cellLog.refresh(cells[0], [{ type: "error", line: "closed tab" }]);
    assert.strictEqual(provideContent(secondUri), "old 1");
    assert.strictEqual(openTextDocument.callCount, 2);

    const insertedCell = {
      ...originalCell,
      index: 0,
      document: {
        ...originalCell.document,
        uri: vscode.Uri.parse("vscode-notebook-cell:/inserted"),
      },
      metadata: {
        sasExecutionLog: [{ type: "normal", line: "inserted cell" }],
      },
    };
    cells.unshift(insertedCell);
    cells.forEach((cell, index) => Object.assign(cell, { index }));
    await cellLog.show(originalCell);
    assert.strictEqual(showTextDocument.lastCall.args[0].uri, firstUri);
    assert.strictEqual(firstUri.path, "/refresh - SAS Log 1.log");
    await cellLog.show(insertedCell);
    const insertedUri = openTextDocument.lastCall.args[0];
    assert.strictEqual(insertedUri.path, "/refresh - SAS Log 3.log");
    assert.strictEqual(provideContent(insertedUri), "inserted cell");
    assert.strictEqual(provideContent(secondUri), "old 1");
    assert.strictEqual(openTextDocument.callCount, 3);
    groups.push({
      viewColumn: vscode.ViewColumn.One,
      tabs: [
        { input: new vscode.TabInputText(firstUri) },
        { input: new vscode.TabInputText(insertedUri) },
      ],
    });
    cellLog.refresh(originalCell, [
      { type: "normal", line: "after insertion" },
    ]);
    assert.strictEqual(provideContent(firstUri), "after insertion");
    assert.strictEqual(provideContent(insertedUri), "inserted cell");
    assert.strictEqual(openTextDocument.callCount, 3);
    assert.strictEqual(showTextDocument.callCount, 4);
    cellLog.dispose();
  });

  it("closes only deleted or closed notebook log tabs", async () => {
    let provideContent: (uri: vscode.Uri) => string;
    let changeNotebook:
      ((event: vscode.NotebookDocumentChangeEvent) => void) | undefined;
    let closeNotebook:
      ((notebook: vscode.NotebookDocument) => void) | undefined;
    const close = sinon.stub().resolves();
    const groups: Array<{
      viewColumn: vscode.ViewColumn;
      tabs: Array<{ input: vscode.TabInputText }>;
    }> = [];
    const closeSubscriptions: Array<{ dispose: sinon.SinonStub }> = [];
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
            onDidChangeNotebookDocument: (
              listener: (event: vscode.NotebookDocumentChangeEvent) => void,
            ) => {
              changeNotebook = listener;
              const subscription = { dispose: sinon.stub() };
              closeSubscriptions.push(subscription);
              return subscription;
            },
            onDidCloseNotebookDocument: (
              listener: (notebook: vscode.NotebookDocument) => void,
            ) => {
              closeNotebook = listener;
              const subscription = { dispose: sinon.stub() };
              closeSubscriptions.push(subscription);
              return subscription;
            },
            textDocuments: [],
            openTextDocument: sinon
              .stub()
              .callsFake(async (uri: vscode.Uri) => ({
                uri,
                isClosed: false,
              })),
          },
          commands: { registerCommand: () => ({ dispose() {} }) },
          notebooks: {
            registerNotebookCellStatusBarItemProvider: () => ({ dispose() {} }),
          },
          window: {
            tabGroups: { all: groups, close },
            showTextDocument: sinon.stub().resolves(),
            showErrorMessage: sinon.stub(),
            showWarningMessage: sinon.stub(),
            showInformationMessage: sinon.stub(),
          },
        },
      },
    );
    const cellLog = new CellLog();
    const uriA = vscode.Uri.file("C:\\A.sasnb");
    const uriB = vscode.Uri.file("C:\\B.sasnb");
    const createNotebook = (uri: vscode.Uri, prefix: string, count: number) => {
      const cells = Array.from({ length: count }, (_, index) => {
        const cell = {
          index,
          kind: vscode.NotebookCellKind.Code,
          document: {
            languageId: "python",
            uri: vscode.Uri.from({
              scheme: "vscode-notebook-cell",
              path: `/${prefix}${index}`,
              query: uri.toString(),
            }),
          } as vscode.TextDocument,
          metadata: {
            sasExecutionLog: [{ type: "normal", line: `${prefix}${index}` }],
          },
          outputs: [],
        } as unknown as vscode.NotebookCell;
        return cell;
      });
      const notebook = {
        notebookType: "sas-notebook",
        isClosed: false,
        uri,
        getCells: () => cells,
        cellAt: (index: number) => cells[index],
      } as unknown as vscode.NotebookDocument;
      cells.forEach((cell) => Object.assign(cell, { notebook }));
      return { notebook, cells };
    };
    const a = createNotebook(uriA, "A", 2);
    const b = createNotebook(uriB, "B", 1);

    await cellLog.show(a.cells[0]);
    await cellLog.show(a.cells[1]);
    await cellLog.show(b.cells[0]);
    const uris = (
      cellLog as unknown as {
        uris: WeakMap<vscode.NotebookCell, vscode.Uri>;
      }
    ).uris;
    const uriA0 = uris.get(a.cells[0]);
    const uriA1 = uris.get(a.cells[1]);
    const uriB0 = uris.get(b.cells[0]);
    assert.ok(uriA0);
    assert.ok(uriA1);
    assert.ok(uriB0);
    groups.push({
      viewColumn: vscode.ViewColumn.One,
      tabs: [
        { input: new vscode.TabInputText(uriA0) },
        { input: new vscode.TabInputText(uriA1) },
      ],
    });
    groups.push({
      viewColumn: vscode.ViewColumn.Two,
      tabs: [{ input: new vscode.TabInputText(uriB0) }],
    });

    const removedA0 = a.cells[0];
    a.cells.splice(0, 1);
    const remainingA1 = a.cells[0];
    changeNotebook?.({
      notebook: a.notebook,
      contentChanges: [
        {
          removedCells: [removedA0],
          addedCells: [],
        },
      ],
      metadata: undefined,
    } as unknown as vscode.NotebookDocumentChangeEvent);
    assert.strictEqual(close.callCount, 1);
    assert.deepStrictEqual(close.firstCall.args[0], [groups[0].tabs[0]]);
    assert.strictEqual(uris.get(removedA0), undefined);
    assert.throws(() => provideContent(uriA0), /no longer available/);
    assert.strictEqual(provideContent(uriA1), "A1");
    assert.strictEqual(provideContent(uriB0), "B0");

    const c = createNotebook(vscode.Uri.file("C:\\other\\B.sasnb"), "C", 1);
    await cellLog.show(c.cells[0]);
    const uriC0 = uris.get(c.cells[0]);
    assert.ok(uriC0);
    assert.strictEqual(uriB0.path, "/B - SAS Log 3.log");
    assert.strictEqual(uriC0.path, "/B - SAS Log 4.log");
    groups[1].tabs.push({ input: new vscode.TabInputText(uriC0) });

    close.resetHistory();
    changeNotebook?.({
      notebook: a.notebook,
      contentChanges: [
        {
          removedCells: [remainingA1],
          addedCells: [],
        },
        {
          removedCells: [],
          addedCells: [remainingA1],
        },
      ],
      metadata: undefined,
    } as unknown as vscode.NotebookDocumentChangeEvent);
    assert.strictEqual(close.callCount, 0);

    close.resetBehavior();
    close.rejects(new Error("tab close failed"));
    closeNotebook?.(a.notebook);
    assert.strictEqual(close.callCount, 1);
    const closedTabs = close.firstCall.args[0];
    assert.strictEqual(closedTabs.length, 1);
    assert.strictEqual(
      closedTabs[0].input instanceof vscode.TabInputText &&
        closedTabs[0].input.uri.toString(),
      uriA1.toString(),
    );
    assert.throws(() => provideContent(uriA1), /no longer available/);
    assert.strictEqual(provideContent(uriB0), "B0");
    assert.strictEqual(provideContent(uriC0), "C0");
    const reopened = createNotebook(uriA, "reopened", 1);
    await cellLog.show(reopened.cells[0]);
    const reopenedUri = uris.get(reopened.cells[0]);
    assert.ok(reopenedUri);
    assert.strictEqual(reopenedUri.path, "/A - SAS Log 5.log");
    assert.strictEqual(provideContent(reopenedUri), "reopened0");
    cellLog.dispose();
    closeSubscriptions.forEach((subscription) => {
      assert.strictEqual(subscription.dispose.callCount, 1);
    });
  });
});
