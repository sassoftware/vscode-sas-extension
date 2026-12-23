import * as vscode from "vscode";

import * as assert from "assert";
import { assert as coverageAssert } from "chai";
import sinon from "sinon";

import * as profileCommands from "../../src/commands/profile";
import { profileConfig } from "../../src/commands/profile";
import {
  hasRunningTask,
  onRunError,
  run,
  runRegion,
  runSelected,
  runTask,
} from "../../src/commands/run";
import * as extensionContext from "../../src/components/ExtensionContext";
import * as logViewer from "../../src/components/logViewer";
import { sasDiagnostic } from "../../src/components/logViewer/sasDiagnostics";
import { ConnectionType, Profile } from "../../src/components/profile";
import { SASCodeDocument } from "../../src/components/utils/SASCodeDocument";
import * as codeDocumentHelper from "../../src/components/utils/SASCodeDocumentHelper";
import * as settings from "../../src/components/utils/settings";
import * as connection from "../../src/connection";
import { Session } from "../../src/connection/session";
import { useRunStore } from "../../src/store";

class MockSession extends Session {
  async setup(): Promise<void> {}

  protected async establishConnection(): Promise<void> {}

  protected async _run(): Promise<connection.RunResult> {
    return {};
  }

  protected _close(): void {}

  sessionId(): string | undefined {
    return undefined;
  }
}

describe("run - SAS Server and Libraries", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();

    const code = "data test; run;";
    const uri = vscode.Uri.file("/test/SampleCode.sas");

    // Mock the editor instead of opening a real SAS document.
    sandbox.stub(vscode.window, "activeTextEditor").value({
      document: {
        uri,
        fileName: uri.fsPath,
        languageId: "sas",
        lineCount: 1,
        getText: () => code,
        lineAt: () => ({ text: code }),
      },
      selections: [],
    });

    // Avoid creating diagnostic subscriptions during the test.
    sandbox.stub(sasDiagnostic, "generateLogFn").returns(() => {});
  });

  afterEach(() => {
    sandbox.restore();
  });

  for (const connectionType of [ConnectionType.IOM, ConnectionType.COM]) {
    it(`connects and displays SAS Server and Libraries for ${connectionType}`, async () => {
      const session = new MockSession();
      let connected = false;

      const setupStub = sandbox.stub(session, "setup").callsFake(async () => {
        connected = true;
      });

      const runStub = sandbox.spy(session, "run");

      sandbox.stub(connection, "getSession").returns(session);

      sandbox.stub(profileConfig, "getActiveProfile").returns("test-profile");

      const profile: Profile =
        connectionType === ConnectionType.IOM
          ? {
              connectionType: ConnectionType.IOM,
              host: "localhost",
              username: "test",
              port: 8591,
            }
          : {
              connectionType: ConnectionType.COM,
              host: "localhost",
            };

      sandbox.stub(profileConfig, "getProfileByName").returns(profile);

      sandbox.stub(profileConfig, "getActiveProfileDetail").returns({
        name: "test-profile",
        profile,
      });

      const commandSpy = sandbox.spy(vscode.commands, "executeCommand");

      // Initially disconnected.
      assert.strictEqual(connected, false);

      // Run SAS program.
      await run();

      // Session should now be connected.
      assert.strictEqual(connected, true);
      sinon.assert.calledOnce(setupStub);

      // Program should execute.
      sinon.assert.calledOnce(runStub);

      // Libraries should be displayed.
      sinon.assert.calledWith(
        commandSpy,
        "setContext",
        "SAS.librariesDisplayed",
        true,
      );

      // SAS Server should be displayed.
      sinon.assert.calledWith(
        commandSpy,
        "setContext",
        "SAS.serverDisplayed",
        true,
      );
    });
  }
});

describe("run command user workflows", () => {
  const sourceUri = vscode.Uri.file("C:/sas/program.sas");
  const codeParameters = {
    languageId: "sas",
    code: "data work.sample; run;",
    selectedCode: "",
    uri: sourceUri.toString(),
    fileName: sourceUri.fsPath,
    selections: [new vscode.Selection(0, 0, 0, 21)],
    outputHtml: false,
    htmlStyle: "",
    checkKeyword: async () => false,
  };
  const createWorkflowSession = () => ({
    setup: sinon.stub().resolves(),
    run: sinon.stub().resolves({ html5: "<html><body>result</body></html>" }),
    cancel: sinon.stub().resolves(),
    onExecutionLogFn: undefined as unknown,
    onSessionLogFn: undefined as unknown,
  });
  const createWorkflowEditor = (uri = sourceUri) =>
    ({
      document: { uri, languageId: "sas", getText: () => codeParameters.code },
      selections: [new vscode.Selection(0, 0, 0, 21)],
      viewColumn: vscode.ViewColumn.Two,
    }) as unknown as vscode.TextEditor;

  let session: ReturnType<typeof createWorkflowSession>;
  let getSession: sinon.SinonStub;
  let getParameters: sinon.SinonStub;
  let withProgress: sinon.SinonStub;
  let executeCommand: sinon.SinonStub;
  let showErrorMessage: sinon.SinonStub;
  let switchProfile: sinon.SinonStub;
  let getActiveProfile: sinon.SinonStub;
  let visibleEditors: vscode.TextEditor[];
  let disposeListeners: Array<() => void>;
  let resultPanel: vscode.WebviewPanel;
  let createWebviewPanel: sinon.SinonStub;
  let activeEditor: vscode.TextEditor;
  let originalRunState: ReturnType<typeof useRunStore.getState>;
  let emitters: Array<{ dispose(): void }>;

  beforeEach(() => {
    originalRunState = useRunStore.getState();
    useRunStore.setState({ isExecutingCode: false });
    emitters = [];
    session = createWorkflowSession();
    getSession = sinon.stub(connection, "getSession").returns(session as never);
    getParameters = sinon
      .stub(codeDocumentHelper, "getCodeDocumentConstructionParameters")
      .returns(codeParameters as never);
    activeEditor = createWorkflowEditor();
    visibleEditors = [activeEditor];
    disposeListeners = [];
    sinon.stub(vscode.window, "activeTextEditor").get(() => activeEditor);
    sinon.stub(vscode.window, "visibleTextEditors").get(() => visibleEditors);
    withProgress = sinon
      .stub(vscode.window, "withProgress")
      .callsFake((_options, task) =>
        task({ report: sinon.spy() }, {
          onCancellationRequested: sinon.stub(),
        } as unknown as vscode.CancellationToken),
      );
    executeCommand = sinon.stub(vscode.commands, "executeCommand").resolves();
    showErrorMessage = sinon.stub(vscode.window, "showErrorMessage").resolves();
    sinon.stub(settings, "isOutputHtmlEnabled").returns(false as never);
    sinon.stub(settings, "isSideResultEnabled").returns(false as never);
    // Always create our own panel rather than reusing another suite's panel.
    sinon.stub(settings, "isSinglePanelEnabled").returns(false as never);
    sinon.stub(extensionContext, "getContextValue").resolves(undefined);
    sinon.stub(extensionContext, "setContextValue").resolves();
    resultPanel = {
      title: "Result",
      webview: { html: "" },
      reveal: sinon.stub(),
      onDidDispose: sinon.stub().callsFake((listener: () => void) => {
        disposeListeners.push(listener);
        return { dispose: sinon.stub() };
      }),
    } as unknown as vscode.WebviewPanel;
    createWebviewPanel = sinon
      .stub(vscode.window, "createWebviewPanel")
      .callsFake((_viewType, title) => {
        resultPanel.title = title;
        return resultPanel;
      });
    sinon.stub(logViewer, "setFileName");
    sinon.stub(sasDiagnostic, "generateLogFn").returns(sinon.stub());
    getActiveProfile = sinon
      .stub(profileConfig, "getActiveProfile")
      .returns("default");
    // Keep these workflows independent of the user's configured connection type.
    sinon.stub(profileConfig, "getProfileByName").returns(undefined);
    switchProfile = sinon.stub(profileCommands, "switchProfile").resolves();
    sinon.stub(console, "dir");
  });

  afterEach(() => {
    for (const dispose of disposeListeners) {
      dispose();
    }
    for (const emitter of emitters) {
      emitter.dispose();
    }
    useRunStore.setState(originalRunState);
    sinon.restore();
  });

  it("runs the active editor through session setup and reports progress", async () => {
    (settings.isOutputHtmlEnabled as sinon.SinonStub).returns(true as never);
    await run();

    coverageAssert.isTrue(getSession.calledOnce);
    coverageAssert.isTrue(session.setup.calledOnce);
    coverageAssert.isTrue(session.run.calledOnce);
    coverageAssert.include(session.run.firstCall.args[0], codeParameters.code);
    coverageAssert.deepEqual(session.run.firstCall.args[1], {
      baseDirectory: vscode.Uri.file("C:/sas").fsPath,
    });
    coverageAssert.strictEqual(
      session.onSessionLogFn,
      logViewer.appendSessionLogFn,
    );
    coverageAssert.isTrue(withProgress.calledOnce);
    coverageAssert.strictEqual(
      withProgress.firstCall.args[0].title,
      "SAS code running...",
    );
    coverageAssert.include(resultPanel.webview.html, "<body>result</body>");
    coverageAssert.deepEqual(
      executeCommand.args.filter(([command]) => command === "setContext"),
      [
        ["setContext", "SAS.running", true],
        ["setContext", "SAS.running", false],
      ],
    );
    coverageAssert.isFalse(hasRunningTask());
  });

  it("prompts for a profile instead of starting a session when none is active", async () => {
    getActiveProfile.returns("");
    await run();
    coverageAssert.isTrue(switchProfile.calledOnce);
    coverageAssert.isTrue(getSession.notCalled);
    coverageAssert.isTrue(session.setup.notCalled);
    coverageAssert.isFalse(hasRunningTask());
  });

  it("prompts for a profile before starting a task when none is active", async () => {
    getActiveProfile.returns("");
    await runTask(new SASCodeDocument(codeParameters));
    coverageAssert.isTrue(switchProfile.calledOnce);
    coverageAssert.isTrue(getSession.notCalled);
    coverageAssert.isFalse(hasRunningTask());
  });

  it("runs only the selected code from the editor matching the requested URI", async () => {
    const requestedEditor = createWorkflowEditor(sourceUri);
    visibleEditors = [
      createWorkflowEditor(vscode.Uri.file("C:/sas/other.sas")),
      requestedEditor,
    ];
    await runSelected(sourceUri);
    coverageAssert.isTrue(
      getParameters.calledOnceWithExactly(requestedEditor.document, {
        selections: requestedEditor.selections,
      }),
    );
    coverageAssert.isTrue(session.run.calledOnce);
    coverageAssert.include(session.run.firstCall.args[0], codeParameters.code);
  });

  it("runs the language-server-selected SAS region from the active editor", async () => {
    const selection = new vscode.Selection(0, 0, 0, 21);
    const document = {
      uri: sourceUri,
      languageId: "sas",
      getText: (range?: vscode.Range) =>
        range ? codeParameters.code.slice(0, 21) : codeParameters.code,
      offsetAt: (position: vscode.Position) => position.character,
      positionAt: (offset: number) => new vscode.Position(0, offset),
    };
    activeEditor = {
      document,
      selections: [selection],
      viewColumn: vscode.ViewColumn.Two,
    } as unknown as vscode.TextEditor;
    visibleEditors = [activeEditor];
    const client = {
      sendRequest: sinon
        .stub()
        .resolves({ startLine: 0, startCol: 0, endLine: 0, endCol: 21 }),
    };
    await runRegion(client as never);
    coverageAssert.isTrue(client.sendRequest.called);
    coverageAssert.strictEqual(
      client.sendRequest.firstCall.args[0],
      "sas/getFoldingBlock",
    );
    coverageAssert.isTrue(getParameters.calledOnce);
    coverageAssert.deepEqual(getParameters.firstCall.args[1], {
      selections: activeEditor.selections,
    });
    coverageAssert.isTrue(session.run.calledOnce);
  });

  it("cancels the running session when the user cancels progress", async () => {
    let cancellationListener: (() => void) | undefined;
    let finishRun!: (result: { html5?: string }) => void;
    session.run.returns(
      new Promise((resolve) => {
        finishRun = resolve;
      }),
    );
    withProgress.callsFake((_options, task) =>
      task({ report: sinon.spy() }, {
        onCancellationRequested: (listener: () => void) => {
          cancellationListener = listener;
        },
      } as unknown as vscode.CancellationToken),
    );
    const running = run();
    try {
      await Promise.resolve();
      await Promise.resolve();
      coverageAssert.isFunction(cancellationListener);
      cancellationListener!();
      coverageAssert.isTrue(session.cancel.calledOnce);
    } finally {
      finishRun({});
      await running;
    }
    coverageAssert.isFalse(hasRunningTask());
  });

  it("shows server error details and resets execution state after setup fails", async () => {
    session.setup.rejects({
      message: "Unable to execute SAS code",
      response: {
        data: {
          message: "SAS execution failed",
          details: ["Invalid statement", "Check the log"],
          errorCode: "EXECUTION_ERROR",
        },
      },
    });
    await run();
    coverageAssert.isTrue(showErrorMessage.calledOnce);
    coverageAssert.strictEqual(
      showErrorMessage.firstCall.args[0],
      "SAS execution failed",
    );
    coverageAssert.deepEqual(showErrorMessage.firstCall.args[1], {
      modal: true,
      detail: "Invalid statement\nCheck the log",
    });
    coverageAssert.isFalse(hasRunningTask());
    coverageAssert.isTrue(
      executeCommand.calledWith("setContext", "SAS.librariesDisplayed", false),
    );
    coverageAssert.isTrue(
      executeCommand.calledWith("setContext", "SAS.serverDisplayed", false),
    );
  });

  it("runs task code and publishes result HTML to the task output", async () => {
    (settings.isOutputHtmlEnabled as sinon.SinonStub).returns(true as never);
    const messageEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<number>();
    emitters.push(messageEmitter, closeEmitter);
    const messages: string[] = [];
    messageEmitter.event((message) => messages.push(message));
    await runTask(
      new SASCodeDocument(codeParameters),
      messageEmitter,
      closeEmitter,
      "Program output",
    );
    coverageAssert.isTrue(session.setup.calledOnceWithExactly(true));
    coverageAssert.isTrue(session.run.calledOnce);
    coverageAssert.include(messages.join(""), "Connecting to SAS session...");
    coverageAssert.include(messages.join(""), "SAS code running...");
    coverageAssert.include(messages.join(""), "Show results...");
    coverageAssert.strictEqual(
      createWebviewPanel.firstCall.args[1],
      "Result: Program output",
    );
    coverageAssert.include(resultPanel.webview.html, "<body>result</body>");
    coverageAssert.isFalse(hasRunningTask());
  });

  it("does not submit task code after the task is cancelled during connection setup", async () => {
    const messageEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<number>();
    emitters.push(messageEmitter, closeEmitter);
    const messages: string[] = [];
    messageEmitter.event((message) => messages.push(message));
    session.setup.callsFake(async () => {
      closeEmitter.fire(1);
    });
    await runTask(
      new SASCodeDocument(codeParameters),
      messageEmitter,
      closeEmitter,
      "Cancelled program",
    );
    coverageAssert.isTrue(session.cancel.calledOnce);
    coverageAssert.isTrue(session.run.notCalled);
    coverageAssert.include(messages.join(""), "Connecting to SAS session...");
    coverageAssert.isFalse(hasRunningTask());
  });
});

describe("run error reporting", () => {
  afterEach(() => sinon.restore());

  it("shows the original message when an error has no HTTP response", () => {
    const showErrorMessage = sinon
      .stub(vscode.window, "showErrorMessage")
      .resolves();
    sinon.stub(vscode.commands, "executeCommand").resolves();
    sinon.stub(console, "dir");
    onRunError(new Error("Connection lost"));
    coverageAssert.isTrue(showErrorMessage.calledOnce);
    coverageAssert.strictEqual(
      showErrorMessage.firstCall.args[0],
      "Connection lost",
    );
  });

  it("shows the original message when an HTTP response has no structured error details", () => {
    const showErrorMessage = sinon
      .stub(vscode.window, "showErrorMessage")
      .resolves();
    sinon.stub(vscode.commands, "executeCommand").resolves();
    sinon.stub(console, "dir");
    onRunError({
      message: "Request failed with status code 500",
      response: { data: { message: "ignored unstructured response" } },
    });
    coverageAssert.isTrue(showErrorMessage.calledOnce);
    coverageAssert.strictEqual(
      showErrorMessage.firstCall.args[0],
      "Request failed with status code 500",
    );
  });
});
