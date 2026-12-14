// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";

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
});
