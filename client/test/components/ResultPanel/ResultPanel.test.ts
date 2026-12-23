// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";

import { assert } from "chai";
import * as sinon from "sinon";

import * as extensionContext from "../../../src/components/ExtensionContext";
import {
  SAS_RESULT_PANEL,
  deserializeWebviewPanel,
  fetchHtmlFor,
  showResult,
} from "../../../src/components/ResultPanel/ResultPanel";
import { ResultPanelSubscriptionProvider } from "../../../src/components/ResultPanel/ResultPanelSubscriptionProvider";
import * as settings from "../../../src/components/utils/settings";

const html = "<!DOCTYPE html><html><head></head><body>result</body></html>";

describe("ResultPanel public workflows", () => {
  let disposeListeners: Array<() => void>;
  let getContextValue: sinon.SinonStub;
  let setContextValue: sinon.SinonStub;
  let sideResultEnabled: sinon.SinonStub;
  let singlePanelEnabled: sinon.SinonStub;

  const createPanel = (title: string) => {
    const panel = {
      title,
      webview: { html: "" },
      reveal: sinon.stub(),
      onDidDispose: sinon.stub().callsFake((listener: () => void) => {
        disposeListeners.push(listener);
        return { dispose: sinon.stub() };
      }),
    };
    return panel as unknown as vscode.WebviewPanel;
  };

  beforeEach(() => {
    disposeListeners = [];
    sideResultEnabled = sinon
      .stub(settings, "isSideResultEnabled")
      .returns(false as never);
    singlePanelEnabled = sinon
      .stub(settings, "isSinglePanelEnabled")
      .returns(true as never);
    getContextValue = sinon
      .stub(extensionContext, "getContextValue")
      .resolves(undefined);
    setContextValue = sinon
      .stub(extensionContext, "setContextValue")
      .resolves();
  });

  afterEach(() => {
    // Simulate VS Code disposing panels so module-level panel state cannot leak between tests.
    for (const dispose of disposeListeners) {
      dispose();
    }
    sinon.restore();
  });

  it("creates a result panel with expected webview options and wrapped HTML", () => {
    const panel = createPanel("Result");
    const createWebviewPanel = sinon
      .stub(vscode.window, "createWebviewPanel")
      .returns(panel);
    showResult(
      '<!DOCTYPE html><html><head></head><body class="report">result</body></html>',
    );

    assert.isTrue(createWebviewPanel.calledOnce);
    assert.deepEqual(createWebviewPanel.firstCall.args, [
      SAS_RESULT_PANEL,
      "Result",
      { preserveFocus: true, viewColumn: vscode.ViewColumn.Active },
      { enableScripts: true, enableFindWidget: true },
    ]);
    assert.include(panel.webview.html, "data-vscode-context=");
    assert.include(panel.webview.html, "preventDefaultContextMenuItems");
    assert.include(panel.webview.html, "panelId");
    assert.include(panel.webview.html, "acquireVsCodeApi");
    assert.include(panel.webview.html, "height: 100% !important");
    assert.isTrue(setContextValue.calledOnce);
    assert.strictEqual(setContextValue.firstCall.args[1], panel.webview.html);
  });

  it("reuses the existing panel, reveals it beside the active editor, and updates its title and HTML", () => {
    const panel = createPanel("First result");
    const createWebviewPanel = sinon
      .stub(vscode.window, "createWebviewPanel")
      .returns(panel);
    sideResultEnabled.returns(true as never);
    sinon
      .stub(vscode.window, "activeTextEditor")
      .get(() => ({ viewColumn: vscode.ViewColumn.Two }) as vscode.TextEditor);

    showResult(html, undefined, "First result");
    showResult(
      "<html><head></head><body>updated</body></html>",
      undefined,
      "Updated result",
    );

    assert.isTrue(createWebviewPanel.calledOnce);
    assert.strictEqual(panel.title, "Updated result");
    assert.isTrue(
      (panel.reveal as sinon.SinonStub).calledOnceWithExactly(
        vscode.ViewColumn.Beside,
        true,
      ),
    );
    assert.include(panel.webview.html, "updated");
    assert.isTrue(setContextValue.calledTwice);
  });

  it("reveals a reused result beside the editor matching its source URI", () => {
    const panel = createPanel("Result");
    sinon.stub(vscode.window, "createWebviewPanel").returns(panel);
    const resultUri = vscode.Uri.file("C:/reports/source.sas");
    const editor = {
      document: { uri: resultUri },
      viewColumn: vscode.ViewColumn.Two,
    } as vscode.TextEditor;
    sinon.stub(vscode.window, "visibleTextEditors").get(() => [editor]);

    showResult(html, undefined, "Result");
    showResult("<html><head></head><body>refreshed</body></html>", resultUri);

    assert.isTrue(
      (panel.reveal as sinon.SinonStub).calledOnceWithExactly(
        vscode.ViewColumn.Two,
        true,
      ),
    );
    assert.include(panel.webview.html, "refreshed");
  });

  it("creates separate panels when the user disables single-panel mode", () => {
    singlePanelEnabled.returns(false as never);
    const firstPanel = createPanel("First result");
    const secondPanel = createPanel("Second result");
    const createWebviewPanel = sinon
      .stub(vscode.window, "createWebviewPanel")
      .onFirstCall()
      .returns(firstPanel)
      .onSecondCall()
      .returns(secondPanel);

    showResult(
      "<html><head></head><body>first</body></html>",
      undefined,
      "First result",
    );
    showResult(
      "<html><head></head><body>second</body></html>",
      undefined,
      "Second result",
    );

    assert.isTrue(createWebviewPanel.calledTwice);
    assert.include(firstPanel.webview.html, "first");
    assert.include(secondPanel.webview.html, "second");
    assert.isFalse((firstPanel.reveal as sinon.SinonStub).called);
  });

  it("restores saved panel content and cleans up its state when VS Code disposes it", async () => {
    const panel = createPanel("Restored result");
    const replacementPanel = createPanel("New result");
    const createWebviewPanel = sinon
      .stub(vscode.window, "createWebviewPanel")
      .returns(replacementPanel);
    const storedHtml = "<html><head></head><body>restored</body></html>";
    getContextValue.resolves(storedHtml);

    await deserializeWebviewPanel(panel, { panelId: "restored-panel" });

    assert.strictEqual(panel.webview.html, storedHtml);
    assert.isTrue(getContextValue.calledOnceWithExactly("restored-panel"));
    disposeListeners[0]();
    assert.isTrue(
      setContextValue.calledOnceWithExactly(
        "restored-panel",
        undefined as never,
      ),
    );

    showResult(html);
    assert.isTrue(createWebviewPanel.calledOnce);
    assert.include(replacementPanel.webview.html, "result");
  });

  it("returns saved panel content without embedded scripts for export", async () => {
    const panelId = "panel-for-export";
    getContextValue.resolves(
      "<html><head><script>doNotExport()</script></head><body>report<script src='unsafe.js'></script>done</body></html>",
    );

    const result = await fetchHtmlFor(panelId);

    assert.isTrue(getContextValue.calledOnceWithExactly(panelId));
    assert.include(result, "reportdone");
    assert.notInclude(result, "<script");
  });
});

describe("ResultPanelSubscriptionProvider save workflow", () => {
  let getContextValue: sinon.SinonStub;
  let registerCommand: sinon.SinonStub;
  let showSaveDialog: sinon.SinonStub;
  let writeFile: sinon.SinonStub;
  let registration: vscode.Disposable;
  let subscription: vscode.Disposable;
  let saveHandler: (context: { panelId: string }) => Promise<void>;

  beforeEach(() => {
    getContextValue = sinon
      .stub(extensionContext, "getContextValue")
      .resolves(html);
    writeFile = sinon.stub().resolves();
    sinon.stub(vscode.workspace, "fs").get(() => ({ writeFile }));
    showSaveDialog = sinon.stub(vscode.window, "showSaveDialog");
    registration = { dispose: sinon.stub() };
    registerCommand = sinon
      .stub(vscode.commands, "registerCommand")
      .returns(registration);

    const subscriptions =
      new ResultPanelSubscriptionProvider().getSubscriptions();
    assert.lengthOf(subscriptions, 1);
    subscription = subscriptions[0];
    saveHandler = registerCommand.firstCall.args[1] as typeof saveHandler;
  });

  afterEach(() => sinon.restore());

  it("registers the save command and writes the selected result as UTF-8", async () => {
    const destination = vscode.Uri.file("C:/reports/results.html");
    getContextValue.resolves(
      "<html><head><script>internal()</script></head><body>report<script src='unsafe.js'></script>done</body></html>",
    );
    showSaveDialog.resolves(destination);

    await saveHandler({ panelId: "result-panel" });

    assert.isTrue(registerCommand.calledOnce);
    assert.strictEqual(registerCommand.firstCall.args[0], "SAS.saveHTML");
    assert.isTrue(getContextValue.calledOnceWithExactly("result-panel"));
    assert.isTrue(showSaveDialog.calledOnce);
    assert.isTrue(
      showSaveDialog.firstCall.args[0].defaultUri.fsPath.endsWith(
        "results.html",
      ),
    );
    assert.isTrue(writeFile.calledOnce);
    assert.strictEqual(writeFile.firstCall.args[0], destination);
    const savedHtml = new TextDecoder().decode(writeFile.firstCall.args[1]);
    assert.include(savedHtml, "report");
    assert.include(savedHtml, "done");
    assert.notInclude(savedHtml, "<script");
  });

  it("skips empty content and does not write when the save dialog is cancelled", async () => {
    getContextValue.resolves("");
    await saveHandler({ panelId: "empty-panel" });
    assert.isFalse(showSaveDialog.called);
    assert.isFalse(writeFile.called);

    getContextValue.resolves(html);
    showSaveDialog.resolves(undefined);
    await saveHandler({ panelId: "cancelled-panel" });
    assert.isTrue(showSaveDialog.calledOnce);
    assert.isFalse(writeFile.called);
  });

  it("propagates save failures and disposes the registered command subscription", async () => {
    const destination = vscode.Uri.file("C:/reports/results.html");
    const failure = new Error("disk is full");
    showSaveDialog.resolves(destination);
    writeFile.rejects(failure);

    let caught: unknown;
    try {
      await saveHandler({ panelId: "result-panel" });
    } catch (error) {
      caught = error;
    }

    assert.strictEqual(caught, failure);
    assert.isTrue(writeFile.calledOnce);
    subscription.dispose();
    assert.isTrue((registration.dispose as sinon.SinonStub).calledOnce);
  });

  it("reports a content lookup failure without opening the save dialog", async () => {
    const failure = new Error("panel state is unavailable");
    getContextValue.rejects(failure);

    let caught: unknown;
    try {
      await saveHandler({ panelId: "missing-state" });
    } catch (error) {
      caught = error;
    }

    assert.strictEqual(caught, failure);
    assert.isFalse(showSaveDialog.called);
    assert.isFalse(writeFile.called);
  });
});
