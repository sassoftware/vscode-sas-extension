import * as vscode from "vscode";

import * as assert from "assert";
import * as sinon from "sinon";

import { getTestFixtureContent, getUri, openNotebookDoc } from "../../utils";

const normalizeLineEndings = (value: string) => value.replace(/\r\n/g, "\n");

describe("export notebook", () => {
  let writeFileFn: sinon.SinonSpy;
  let showQuickPickStub: sinon.SinonStub;
  let showSaveDialogStub: sinon.SinonStub;

  beforeEach(async () => {
    writeFileFn = sinon.spy();
    await openNotebookDoc(getUri("sasnb_export.sasnb"));
    showQuickPickStub = sinon.stub(vscode.window, "showQuickPick");
    showSaveDialogStub = sinon.stub(vscode.window, "showSaveDialog");
    sinon.stub(vscode.workspace, "fs").get(() => ({
      writeFile: writeFileFn,
    }));
  });

  afterEach(() => {
    sinon.restore();
  });

  it("exports the sasnb to sas file correctly", async () => {
    const uri = vscode.Uri.file("/test.sas");
    showQuickPickStub.resolves({
      label: "SAS Code",
      description: "Export as SAS program file",
      format: "sas",
      extension: "sas",
    });
    showSaveDialogStub.resolves(uri);

    await vscode.commands.executeCommand("SAS.notebook.export");

    assert.strictEqual(writeFileFn.calledOnce, true);
    assert.strictEqual(writeFileFn.firstCall.args[0], uri);

    const sasContent = new TextDecoder().decode(writeFileFn.firstCall.args[1]);
    const expectedContent = new TextDecoder().decode(
      getTestFixtureContent("sasnb_export.sas"),
    );

    const normalizeLineEndings = (text: string) => text.replace(/\r\n/g, "\n");
    assert.strictEqual(
      normalizeLineEndings(sasContent),
      normalizeLineEndings(expectedContent),
    );
  });

  it("cancels export when no format is selected", async () => {
    showQuickPickStub.resolves(undefined);

    await vscode.commands.executeCommand("SAS.notebook.export");
    assert.strictEqual(writeFileFn.called, false);
  });

  it("cancels export when no save location is selected", async () => {
    showQuickPickStub.resolves({
      label: "SAS Code",
      description: "Export as SAS program file",
      format: "sas",
      extension: "sas",
    });
    showSaveDialogStub.resolves(undefined);

    await vscode.commands.executeCommand("SAS.notebook.export");
    assert.strictEqual(writeFileFn.called, false);
  });

  it("exports mixed Markdown and Python notebook cells as HTML", async () => {
    const notebook = await openOutputTestNotebook([
      new vscode.NotebookCellData(
        vscode.NotebookCellKind.Markup,
        "# Results\n\nA **summary**.",
        "markdown",
      ),
      new vscode.NotebookCellData(
        vscode.NotebookCellKind.Code,
        "value = 1",
        "python",
      ),
    ]);
    const uri = vscode.Uri.file("/results.html");
    showQuickPickStub.resolves({
      label: "HTML",
      description: "Export as HTML file",
      format: "html",
      extension: "html",
    });
    showSaveDialogStub.resolves(uri);

    await vscode.commands.executeCommand("SAS.notebook.export");

    assert.strictEqual(writeFileFn.calledOnce, true);
    assert.strictEqual(writeFileFn.firstCall.args[0], uri);
    const html = new TextDecoder().decode(writeFileFn.firstCall.args[1]);
    assert.ok(html.includes('<div class="markdown-cell">'));
    assert.ok(html.includes("<h1>Results</h1>"));
    assert.ok(html.includes('<div class="languageId">python</div>'));
    assert.ok(html.includes("value"));
    assert.ok(!html.includes("${content}"));
    assert.strictEqual(notebook.getCells().length, 2);
  });

  it("saves Buffer-backed ODS output from the selected cell with an HTML filename", async () => {
    setActiveOutputCell([
      {
        mime: "application/vnd.sas.ods.html5",
        data: Buffer.from("<html><body>table output</body></html>"),
      },
    ]);
    const uri = vscode.Uri.file("/saved-output.html");
    showQuickPickStub.resolves({ label: "Save ODS HTML", outputType: "html" });
    showSaveDialogStub.resolves(uri);

    await vscode.commands.executeCommand("SAS.notebook.saveOutput");

    assert.strictEqual(writeFileFn.calledOnce, true);
    assert.strictEqual(writeFileFn.firstCall.args[0], uri);
    assert.strictEqual(
      new TextDecoder().decode(writeFileFn.firstCall.args[1]),
      "<html><body>table output</body></html>",
    );
    const quickPickItems = showQuickPickStub.firstCall.args[0] as {
      label: string;
      outputType: string;
    }[];
    assert.deepStrictEqual(quickPickItems, [
      { label: "Save ODS HTML", outputType: "html" },
    ]);
    assert.strictEqual(
      showSaveDialogStub.firstCall.args[0].filters.HTML[0],
      "html",
    );
  });

  it("saves Buffer-backed compute logs as newline-delimited text", async () => {
    setActiveOutputCell([
      {
        mime: "application/vnd.sas.compute.log.lines",
        data: Buffer.from(
          JSON.stringify([
            { line: "NOTE: First", type: "note" },
            { line: "WARNING: Second", type: "warning" },
          ]),
        ),
      },
    ]);
    const uri = vscode.Uri.file("/saved-output.log");
    showQuickPickStub.resolves({ label: "Save Log", outputType: "log" });
    showSaveDialogStub.resolves(uri);

    await vscode.commands.executeCommand("SAS.notebook.saveOutput");

    assert.strictEqual(writeFileFn.calledOnce, true);
    assert.strictEqual(writeFileFn.firstCall.args[0], uri);
    assert.strictEqual(
      new TextDecoder().decode(writeFileFn.firstCall.args[1]),
      "NOTE: First\nWARNING: Second",
    );
    assert.strictEqual(
      showSaveDialogStub.firstCall.args[0].filters.LOG[0],
      "log",
    );
  });

  it("reports malformed compute logs without opening a save dialog", async () => {
    setActiveOutputCell([
      {
        mime: "application/vnd.sas.compute.log.lines",
        data: new TextEncoder().encode("not-json"),
      },
    ]);
    const showErrorMessageStub = sinon.stub(vscode.window, "showErrorMessage");
    showQuickPickStub.resolves({ label: "Save Log", outputType: "log" });

    await vscode.commands.executeCommand("SAS.notebook.saveOutput");

    assert.strictEqual(showErrorMessageStub.calledOnce, true);
    assert.ok(
      showErrorMessageStub.firstCall.args[0].includes(
        "Failed to extract output content.",
      ),
    );
    assert.strictEqual(showSaveDialogStub.called, false);
    assert.strictEqual(writeFileFn.called, false);
  });
});

const setActiveOutputCell = (items: { mime: string; data: Uint8Array }[]) => {
  const cell = { outputs: [{ items }] };
  const notebook = {
    uri: vscode.Uri.file("C:/temp/results.sasnb"),
    cellAt: sinon.stub().returns(cell),
  };
  sinon.stub(vscode.window, "activeNotebookEditor").get(
    () =>
      ({
        notebook,
        selection: { start: 0 },
      }) as unknown as vscode.NotebookEditor,
  );
};

const openOutputTestNotebook = async (cells: vscode.NotebookCellData[]) => {
  const notebook = await vscode.workspace.openNotebookDocument(
    "sas-notebook",
    new vscode.NotebookData(cells),
  );
  await vscode.window.showNotebookDocument(notebook, {
    selections: [new vscode.NotebookRange(0, 0)],
  });
  return notebook;
};
