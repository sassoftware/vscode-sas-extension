// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";

import { assert } from "chai";
import * as sinon from "sinon";

import {
  exportNotebook,
  saveOutput,
} from "../../../src/components/notebook/exporters";
import { exportToSAS } from "../../../src/components/notebook/exporters/toSAS";

describe("Notebook exporter APIs", () => {
  let writeFile: sinon.SinonSpy;
  let quickPick: sinon.SinonStub;
  let saveDialog: sinon.SinonStub;
  let activeNotebookEditor: sinon.SinonStub;

  beforeEach(() => {
    writeFile = sinon.spy();
    quickPick = sinon.stub(vscode.window, "showQuickPick");
    saveDialog = sinon.stub(vscode.window, "showSaveDialog");
    sinon.stub(vscode.workspace, "fs").get(() => ({ writeFile }));
  });

  afterEach(() => sinon.restore());

  const setActiveNotebook = (
    cells: Array<{
      document: { getText: () => string; languageId: string };
      outputs?: unknown[];
    }>,
    activeCell = 0,
  ) => {
    const notebook = {
      uri: vscode.Uri.file("C:/reports/analysis.sasnb"),
      getCells: () => cells,
      cellAt: (index: number) => cells[index],
    };
    activeNotebookEditor = sinon
      .stub(vscode.window, "activeNotebookEditor")
      .get(
        () =>
          ({
            notebook,
            selection: { start: activeCell },
          }) as unknown as vscode.NotebookEditor,
      );
    return notebook;
  };

  it("exports SAS, SQL, Python, R, and Markdown cells as valid SAS blocks", () => {
    const cells = [
      { languageId: "sas", text: "data work.a; run;" },
      { languageId: "sql", text: "select * from work.a" },
      { languageId: "python", text: "print('hello')" },
      { languageId: "r", text: "print('hello')" },
      { languageId: "markdown", text: "A note" },
    ].map(({ languageId, text }) => ({
      document: { languageId, getText: () => text },
      outputs: [],
    }));
    const notebook = setActiveNotebook(
      cells,
    ) as unknown as vscode.NotebookDocument;

    const sas = exportToSAS(notebook);

    assert.include(sas, "data work.a; run;");
    assert.include(sas, "proc sql;\nselect * from work.a;\nquit;");
    assert.include(
      sas,
      "proc python;\nsubmit;\nprint('hello')\nendsubmit;\nrun;",
    );
    assert.include(sas, "proc r;\nsubmit;\nprint('hello')\nendsubmit;\nrun;");
    assert.include(sas, "/*\nA note\n*/");
  });

  it("exports notebook cells as SAS through the user-facing command flow", async () => {
    const notebook = setActiveNotebook([
      { document: { languageId: "sas", getText: () => "data a; run;" } },
    ]);
    const destination = vscode.Uri.file("C:/reports/export.sas");
    quickPick.resolves({ format: "sas", extension: "sas" });
    saveDialog.resolves(destination);
    const information = sinon.stub(vscode.window, "showInformationMessage");

    await exportNotebook(undefined);

    assert.strictEqual(writeFile.calledOnce, true);
    assert.strictEqual(writeFile.firstCall.args[0], destination);
    assert.strictEqual(
      new TextDecoder().decode(writeFile.firstCall.args[1]),
      "data a; run;\n",
    );
    assert.strictEqual(information.calledOnce, true);
    assert.strictEqual(notebook.getCells().length, 1);
  });

  it("does nothing when no notebook is active or export selection is cancelled", async () => {
    activeNotebookEditor = sinon
      .stub(vscode.window, "activeNotebookEditor")
      .get(() => undefined);
    await exportNotebook(undefined);
    assert.strictEqual(quickPick.called, false);

    activeNotebookEditor.restore();
    setActiveNotebook([
      { document: { languageId: "sas", getText: () => "data a; run;" } },
    ]);
    quickPick.resolves(undefined);
    await exportNotebook(undefined);

    assert.strictEqual(saveDialog.called, false);
    assert.strictEqual(writeFile.called, false);
  });

  it("saves Buffer-backed selected-cell ODS output using the HTML file type", async () => {
    const html = "<html><body>table output</body></html>";
    setActiveNotebook([
      {
        document: { languageId: "sas", getText: () => "proc print; run;" },
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.ods.html5",
                data: Buffer.from(html),
              },
            ],
          },
        ],
      },
    ]);
    quickPick.resolves({ outputType: "html", label: "Save ODS HTML" });
    saveDialog.resolves(vscode.Uri.file("C:/reports/output.html"));

    await saveOutput();

    assert.strictEqual(writeFile.calledOnce, true);
    assert.strictEqual(
      new TextDecoder().decode(writeFile.firstCall.args[1]),
      html,
    );
    assert.deepInclude(quickPick.firstCall.args[0], {
      outputType: "html",
      label: "Save ODS HTML",
    });
    assert.deepStrictEqual(saveDialog.firstCall.args[0].filters, {
      HTML: ["html"],
    });
  });

  it("saves Buffer-backed compute log entries as one line per entry", async () => {
    const log = [
      { line: "NOTE: Started", type: "note" },
      { line: "WARNING: Check result", type: "warning" },
    ];
    setActiveNotebook([
      {
        document: { languageId: "sas", getText: () => "data a; run;" },
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: Buffer.from(JSON.stringify(log)),
              },
            ],
          },
        ],
      },
    ]);
    quickPick.resolves({ outputType: "log", label: "Save Log" });
    saveDialog.resolves(vscode.Uri.file("C:/reports/output.log"));

    await saveOutput();

    assert.strictEqual(
      new TextDecoder().decode(writeFile.firstCall.args[1]),
      "NOTE: Started\nWARNING: Check result",
    );
    assert.deepStrictEqual(saveDialog.firstCall.args[0].filters, {
      LOG: ["log"],
    });
  });

  it("reports invalid log output and avoids writing a corrupt file", async () => {
    const showErrorMessage = sinon.stub(vscode.window, "showErrorMessage");
    setActiveNotebook([
      {
        document: { languageId: "sas", getText: () => "data a; run;" },
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: Buffer.from("invalid-json"),
              },
            ],
          },
        ],
      },
    ]);
    quickPick.resolves({ outputType: "log", label: "Save Log" });

    await saveOutput();

    assert.strictEqual(showErrorMessage.calledOnce, true);
    assert.include(
      showErrorMessage.firstCall.args[0],
      "Failed to extract output content.",
    );
    assert.strictEqual(saveDialog.called, false);
    assert.strictEqual(writeFile.called, false);
  });

  it("saves plain Uint8Array ODS data as comma-separated byte values", async () => {
    setActiveNotebook([
      {
        document: { languageId: "sas", getText: () => "proc print; run;" },
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.ods.html5",
                data: new TextEncoder().encode("<body>OK</body>"),
              },
            ],
          },
        ],
      },
    ]);
    quickPick.resolves({ outputType: "html", label: "Save ODS HTML" });
    saveDialog.resolves(vscode.Uri.file("C:/reports/output.html"));

    await saveOutput();

    assert.strictEqual(writeFile.calledOnce, true);
    assert.strictEqual(
      new TextDecoder().decode(writeFile.firstCall.args[1]),
      "60,98,111,100,121,62,79,75,60,47,98,111,100,121,62",
    );
  });

  it("reports an extraction error for valid log JSON in a plain Uint8Array", async () => {
    const showErrorMessage = sinon.stub(vscode.window, "showErrorMessage");
    setActiveNotebook([
      {
        document: { languageId: "sas", getText: () => "data a; run;" },
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: new TextEncoder().encode(
                  JSON.stringify([{ line: "NOTE: Started", type: "note" }]),
                ),
              },
            ],
          },
        ],
      },
    ]);
    quickPick.resolves({ outputType: "log", label: "Save Log" });

    await saveOutput();

    assert.strictEqual(showErrorMessage.calledOnce, true);
    assert.include(
      showErrorMessage.firstCall.args[0],
      "Failed to extract output content.",
    );
    assert.strictEqual(saveDialog.called, false);
    assert.strictEqual(writeFile.called, false);
  });
});
