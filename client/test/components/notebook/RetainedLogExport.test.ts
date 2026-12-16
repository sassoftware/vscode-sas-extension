// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import * as assert from "assert";
import proxyquire from "proxyquire";
import sinon from "sinon";

describe("retained notebook log export", () => {
  it("saves a retained SAS log without a log output item", async () => {
    const writeFile = sinon.stub().resolves();
    const showQuickPick = sinon.stub().resolves({ outputType: "log" });
    const uri = vscode.Uri.file("C:\\test.log");
    const {
      saveOutput,
    }: typeof import("../../../src/components/notebook/exporters") = proxyquire(
      "../../../src/components/notebook/exporters",
      {
        vscode: {
          "@noCallThru": true,
          l10n: vscode.l10n,
          Uri: vscode.Uri,
          window: {
            showQuickPick,
            showSaveDialog: sinon.stub().resolves(uri),
            showInformationMessage: sinon.stub(),
            showErrorMessage: sinon.stub(),
          },
          workspace: { fs: { writeFile } },
        },
      },
    );
    const cell = {
      index: 0,
      kind: vscode.NotebookCellKind.Code,
      notebook: {
        uri: vscode.Uri.file("C:\\test.sasnb"),
      } as vscode.NotebookDocument,
      executionSummary: undefined,
      document: { languageId: "sas" } as vscode.TextDocument,
      metadata: {
        sasExecutionLog: [{ type: "error", line: "ERROR: test" }],
      },
      outputs: [],
    } as vscode.NotebookCell;
    await saveOutput(cell);
    assert.strictEqual(showQuickPick.firstCall.args[0][0].outputType, "log");
    assert.strictEqual(writeFile.firstCall.args[0], uri);
    assert.strictEqual(
      new TextDecoder().decode(writeFile.firstCall.args[1]),
      "ERROR: test",
    );
  });

  it("saves a retained Python log instead of cleaned output", async () => {
    const writeFile = sinon.stub().resolves();
    const uri = vscode.Uri.file("C:\\python.log");
    const {
      saveOutput,
    }: typeof import("../../../src/components/notebook/exporters") = proxyquire(
      "../../../src/components/notebook/exporters",
      {
        vscode: {
          "@noCallThru": true,
          l10n: vscode.l10n,
          Uri: vscode.Uri,
          window: {
            showQuickPick: sinon.stub().resolves({ outputType: "log" }),
            showSaveDialog: sinon.stub().resolves(uri),
            showInformationMessage: sinon.stub(),
            showErrorMessage: sinon.stub(),
          },
          workspace: { fs: { writeFile } },
        },
      },
    );
    const cell = {
      index: 0,
      kind: vscode.NotebookCellKind.Code,
      executionSummary: undefined,
      notebook: {
        uri: vscode.Uri.file("C:\\test.sasnb"),
      } as vscode.NotebookDocument,
      document: { languageId: "python" } as vscode.TextDocument,
      metadata: { sasExecutionLog: [{ type: "normal", line: "full log" }] },
      outputs: [
        new vscode.NotebookCellOutput([
          vscode.NotebookCellOutputItem.json(
            [{ type: "normal", line: "clean output" }],
            "application/vnd.sas.compute.log.lines",
          ),
        ]),
      ],
    } as vscode.NotebookCell;
    await saveOutput(cell);
    assert.strictEqual(
      new TextDecoder().decode(writeFile.firstCall.args[1]),
      "full log",
    );
  });

  it("exports a Python retained log once only when logs are enabled", async () => {
    const includeLog = sinon.stub();
    const {
      exportToHTML,
    }: typeof import("../../../src/components/notebook/exporters/toHTML") =
      proxyquire("../../../src/components/notebook/exporters/toHTML", {
        fs: {
          readFileSync: (file: string) =>
            Buffer.from(file.endsWith("default.html") ? "${content}" : ""),
        },
        "../../utils/settings": { includeLogInNotebookExport: includeLog },
      });
    const cell = {
      index: 0,
      kind: vscode.NotebookCellKind.Code,
      notebook: {} as vscode.NotebookDocument,
      executionSummary: undefined,
      document: {
        languageId: "python",
        getText: () => "print('hello')",
      } as vscode.TextDocument,
      metadata: {
        sasExecutionLog: [{ type: "normal", line: "unique full log" }],
      },
      outputs: [
        new vscode.NotebookCellOutput([
          vscode.NotebookCellOutputItem.json(
            [{ type: "normal", line: "clean output" }],
            "application/vnd.sas.compute.log.lines",
          ),
          new vscode.NotebookCellOutputItem(
            Buffer.from('<html><body class="ods">ODS content</body></html>'),
            "application/vnd.sas.ods.html5",
          ),
        ]),
      ],
    } as vscode.NotebookCell;
    const notebook = { getCells: () => [cell] } as vscode.NotebookDocument;
    const client = {} as LanguageClient;
    includeLog.returns(true);
    const withLog = await exportToHTML(notebook, client);
    assert.strictEqual(withLog.split("unique full log").length - 1, 1);
    assert.ok(!withLog.includes("clean output"));
    assert.ok(withLog.includes("ODS content"));
    includeLog.returns(false);
    const withoutLog = await exportToHTML(notebook, client);
    assert.ok(!withoutLog.includes("unique full log"));
    assert.ok(!withoutLog.includes("clean output"));
    assert.ok(withoutLog.includes("ODS content"));
  });
});
