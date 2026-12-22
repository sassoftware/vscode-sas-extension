import * as vscode from "vscode";
import { LanguageClient } from "vscode-languageclient/node";

import assert from "assert";
import proxyquire from "proxyquire";
import sinon from "sinon";

import { SASCodeDocument } from "../../../src/components/utils/SASCodeDocument";
import type { LogLine } from "../../../src/connection";

describe("Notebook execution preparation", () => {
  function createController(
    source?: string,
    onCellLogPersisted?: (cell: vscode.NotebookCell, logs: LogLine[]) => void,
    cellAt?: (index: number) => vscode.NotebookCell,
  ) {
    const execution = {
      start: sinon.stub(),
      clearOutput: sinon.stub(),
      replaceOutput: sinon.stub(),
      end: sinon.stub(),
    };
    const controller = {
      executeHandler: sinon.stub().resolves(),
      interruptHandler: sinon.stub(),
      dispose: sinon.stub(),
      createNotebookCellExecution: sinon.stub().returns(execution),
    };
    const session: {
      setup: sinon.SinonStub;
      run: sinon.SinonStub;
      cancel: sinon.SinonStub;
      onExecutionLogFn?: (lines: LogLine[]) => void;
    } = {
      setup: sinon.stub().resolves(),
      run: sinon.stub().resolves({}),
      cancel: sinon.stub(),
      onExecutionLogFn: undefined,
    };
    const prepare = sinon.stub().resolves("prepared notebook code");
    const cleanOutput = sinon.stub().returns(true);
    const progress = sinon.stub().callsFake((_options, task) => task());
    const appendExecutionLog = sinon.stub();
    const applyEdit = sinon.stub().resolves(true);
    const updateCellMetadata = sinon.stub().callsFake((index, metadata) => ({
      index,
      metadata,
    }));
    class WorkspaceEdit {
      set = sinon.stub();
    }
    class CodeDocument {
      getWrappedNotebookCode = prepare;
      getPythonAutodisplayId() {
        return undefined;
      }
      getWrappedCode() {
        return "original notebook code";
      }
      getBaseDirectory() {
        return "/notebook";
      }
    }
    const {
      NotebookController,
    }: typeof import("../../../src/components/notebook/Controller") =
      proxyquire("../../../src/components/notebook/Controller", {
        vscode: {
          "@noCallThru": true,
          l10n: vscode.l10n,
          ProgressLocation: vscode.ProgressLocation,
          CancellationTokenSource: vscode.CancellationTokenSource,
          NotebookCellOutput: vscode.NotebookCellOutput,
          NotebookCellOutputItem: vscode.NotebookCellOutputItem,
          NotebookEdit: { updateCellMetadata },
          WorkspaceEdit,
          workspace: { applyEdit },
          notebooks: {
            createNotebookController: sinon.stub().returns(controller),
          },
          window: {
            withProgress: progress,
            showErrorMessage: sinon.stub(),
            showWarningMessage: sinon.stub(),
          },
        },
        "../../connection": { getSession: () => session },
        "../logViewer": {
          "@noCallThru": true,
          appendExecutionLogFn: appendExecutionLog,
        },
        "../utils/SASCodeDocument": {
          SASCodeDocument:
            source === undefined ? CodeDocument : SASCodeDocument,
        },
        "../utils/SASCodeDocumentHelper": {
          getCodeDocumentConstructionParameters: () =>
            source === undefined
              ? {}
              : {
                  languageId: "python",
                  code: source,
                  selectedCode: "",
                  fileName: "/notebook/cell.py",
                  checkKeyword: async () => false,
                },
        },
        "../utils/settings": {
          getNotebookCleanOutput: cleanOutput,
        },
      });
    const client = sinon.createStubInstance(LanguageClient);
    const provider = new NotebookController(client, onCellLogPersisted);
    const executeHandler = controller.executeHandler;
    controller.executeHandler = sinon
      .stub()
      .callsFake((cells: Array<{ document: { languageId: string } }>) => {
        const mappedCells = cells.map((cell, index) => ({
          index,
          metadata: {},
          ...cell,
        }));
        const notebook = {
          uri: "notebook",
          isClosed: false,
          cellAt: cellAt ?? ((index: number) => mappedCells[index]),
          getCells: () => mappedCells,
        };
        mappedCells.forEach((cell) => {
          Object.assign(cell, { notebook });
        });
        return executeHandler(mappedCells);
      });
    return {
      provider,
      controller,
      execution,
      session,
      prepare,
      cleanOutput,
      progress,
      client,
      appendExecutionLog,
      applyEdit,
      updateCellMetadata,
    };
  }

  it("does not prepare code or start a session during construction", () => {
    const { prepare, session } = createController();
    assert.strictEqual(prepare.callCount, 0);
    assert.strictEqual(session.setup.callCount, 0);
    assert.strictEqual(session.run.callCount, 0);
  });

  it("awaits prepared code and passes the existing language client", async () => {
    const { controller, execution, session, prepare, client } =
      createController();
    let complete!: (code: string) => void;
    prepare.returns(
      new Promise<string>((resolve) => {
        complete = resolve;
      }),
    );
    const pending = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(session.run.callCount, 0);
    complete("prepared notebook code");
    await pending;
    assert.strictEqual(prepare.firstCall.args[0], client);
    assert.deepStrictEqual(session.run.firstCall.args, [
      "prepared notebook code",
      { baseDirectory: "/notebook" },
    ]);
    assert.strictEqual(execution.end.firstCall.args[0], true);
  });

  it("does not submit a cell interrupted during detection", async () => {
    const { controller, execution, session, prepare, progress } =
      createController();
    let complete!: (code: string) => void;
    prepare.returns(
      new Promise<string>((resolve) => {
        complete = resolve;
      }),
    );
    const pending = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    controller.interruptHandler();
    complete("prepared notebook code");
    await pending;
    await progress.firstCall.returnValue;
    assert.strictEqual(session.cancel.callCount, 0);
    assert.strictEqual(session.run.callCount, 0);
    assert.strictEqual(execution.end.callCount, 1);
  });

  it("serializes overlapping preparation and preserves output ownership", async () => {
    const { controller, session, prepare, execution } = createController();
    let complete!: (code: string) => void;
    let started!: () => void;
    const preparationStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    prepare.onFirstCall().callsFake(() => {
      started();
      return new Promise<string>((resolve) => {
        complete = resolve;
      });
    });
    const first = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    const second = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    await preparationStarted;
    assert.strictEqual(prepare.callCount, 1);
    assert.strictEqual(session.run.callCount, 0);
    assert.strictEqual(session.onExecutionLogFn, undefined);
    session.run.callsFake(async () => {
      assert.ok(session.onExecutionLogFn);

      session.onExecutionLogFn([
        { type: "normal", line: ">>> " },
        { type: "normal", line: `cell ${session.run.callCount}` },
        { type: "normal", line: ">>> " },
      ]);

      return {};
    });
    complete("first code");
    await Promise.all([first, second]);
    assert.strictEqual(prepare.callCount, 2);
    assert.strictEqual(session.run.firstCall.args[0], "first code");
    assert.strictEqual(
      session.run.secondCall.args[0],
      "prepared notebook code",
    );
    const outputs = execution.replaceOutput
      .getCalls()
      .map((call) => new TextDecoder().decode(call.args[0][0].items[0].data));
    assert.ok(outputs[0].includes("cell 1"));
    assert.ok(!outputs[0].includes("cell 2"));
    assert.ok(outputs[1].includes("cell 2"));
    assert.strictEqual(execution.end.callCount, 2);
  });

  it("interrupts the active run, drops old queued work, and allows a fresh batch", async () => {
    const { controller, session, execution } = createController();
    let complete!: (result: object) => void;
    let started!: () => void;
    const runStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    session.run.onFirstCall().callsFake(() => {
      started();
      return new Promise((resolve) => {
        complete = resolve;
      });
    });
    const first = controller.executeHandler([
      { document: { languageId: "sas" } },
    ]);
    const queued = controller.executeHandler([
      { document: { languageId: "sas" } },
    ]);
    await runStarted;
    controller.interruptHandler();
    const fresh = controller.executeHandler([
      { document: { languageId: "sas" } },
    ]);
    assert.strictEqual(session.cancel.callCount, 1);
    complete({});
    await Promise.all([first, queued, fresh]);
    assert.strictEqual(session.run.callCount, 2);
    assert.strictEqual(execution.end.firstCall.args[0], undefined);
    assert.strictEqual(execution.end.secondCall.args[0], true);
  });

  it("cancels preparation and discards queued work on disposal", async () => {
    const { provider, controller, session, prepare, execution } =
      createController();
    let started!: () => void;
    const preparationStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    prepare.callsFake((_client, token: vscode.CancellationToken) => {
      started();
      return new Promise<string>((resolve) => {
        token.onCancellationRequested(() => resolve("cancelled preparation"));
      });
    });
    const first = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    const queued = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    await preparationStarted;
    provider.dispose();
    await Promise.all([first, queued]);
    assert.strictEqual(session.run.callCount, 0);
    assert.strictEqual(execution.end.callCount, 1);
    assert.strictEqual(controller.dispose.callCount, 1);
  });

  it("executes rapid multi-cell batches in submission order", async () => {
    const { controller, session, execution } = createController();
    await Promise.all(
      Array.from({ length: 10 }, () =>
        controller.executeHandler([
          { document: { languageId: "sas" } },
          { document: { languageId: "python" } },
        ]),
      ),
    );
    assert.strictEqual(session.run.callCount, 20);
    assert.strictEqual(execution.end.callCount, 20);
    assert.strictEqual(session.setup.callCount, 10);
  });

  it("isolates a synchronous cell-log refresh callback failure", async () => {
    const refresh = sinon.stub().throws(new Error("refresh failed"));
    const { controller, session, execution } = createController(
      undefined,
      refresh,
    );
    await controller.executeHandler([
      { document: { languageId: "sas" } },
      { document: { languageId: "python" } },
    ]);
    assert.strictEqual(session.run.callCount, 2);
    assert.strictEqual(execution.end.callCount, 2);
    assert.strictEqual(refresh.callCount, 2);
  });

  it("preserves execution when a cell-validity check throws", async () => {
    const refresh = sinon.spy();
    const { controller, session, execution } = createController(
      undefined,
      refresh,
      () => {
        throw new Error("invalid cell lookup");
      },
    );
    await controller.executeHandler([
      { document: { languageId: "sas" } },
      { document: { languageId: "python" } },
    ]);
    assert.strictEqual(session.run.callCount, 2);
    assert.strictEqual(execution.end.callCount, 2);
    assert.strictEqual(refresh.callCount, 0);
  });

  it("works without a log-refresh callback", async () => {
    const { controller, session, execution } = createController();
    await controller.executeHandler([
      { document: { languageId: "sas" } },
      { document: { languageId: "python" } },
    ]);
    assert.strictEqual(session.run.callCount, 2);
    assert.strictEqual(execution.end.callCount, 2);
  });

  for (const clean of [true, false]) {
    it(`uses ${clean ? "clean" : "raw"} mode to control Python autodisplay`, async () => {
      const source = "print('stdout')\n42";
      const { controller, client, cleanOutput, session } =
        createController(source);
      cleanOutput.returns(clean);
      client.isRunning.returns(true);
      client.sendRequest.resolves({
        isExpression: true,
        expressionText: "42",
        startOffset: source.lastIndexOf("42"),
        endOffset: source.length,
      });
      const original = new SASCodeDocument({
        languageId: "python",
        code: source,
        selectedCode: "",
        fileName: "/notebook/cell.py",
        checkKeyword: async () => false,
      }).getWrappedCode();
      const prepareSpy = sinon.spy(
        SASCodeDocument.prototype,
        "getWrappedNotebookCode",
      );
      try {
        await controller.executeHandler([
          { document: { languageId: "python" } },
        ]);
        // const clean = visibilityMode === "clean";
        assert.strictEqual(prepareSpy.callCount, clean ? 1 : 0);
        assert.strictEqual(client.sendRequest.callCount, clean ? 1 : 0);
        const code = session.run.firstCall.args[0];
        if (clean) {
          assert.strictEqual(
            client.sendRequest.firstCall.args[0],
            "sas/pythonFinalExpression",
          );
          assert.deepStrictEqual(client.sendRequest.firstCall.args[1], {
            code: source,
          });
          const token = client.sendRequest.firstCall.args[2];
          assert.ok(token);
          assert.strictEqual(token.isCancellationRequested, false);
          assert.ok(code.includes("print('stdout')\n__sas_"));
          assert.ok(code.includes(" = ((42))"));
          assert.match(code, /__SAS_AUTODISPLAY_[a-f0-9]{32}_BEGIN__/);
          assert.strictEqual(code, await prepareSpy.firstCall.returnValue);
        } else {
          assert.strictEqual(client.isRunning.callCount, 0);
          assert.strictEqual(code, original);
          assert.ok(!code.includes("__SAS_AUTODISPLAY_"));
        }
        assert.deepStrictEqual(session.run.firstCall.args[1], {
          baseDirectory: "/notebook",
        });
      } finally {
        prepareSpy.restore();
      }
    });

    it(`renders Python output through the ${clean ? "clean" : "raw"} pipeline`, async () => {
      const source = "42";
      const {
        controller,
        client,
        cleanOutput,
        session,
        execution,
        updateCellMetadata,
      } = createController(source);
      cleanOutput.returns(clean);
      client.isRunning.returns(true);
      client.sendRequest.resolves({
        isExpression: true,
        expressionText: source,
        startOffset: 0,
        endOffset: source.length,
      });
      const logs: LogLine[] = [
        { type: "note", line: "SAS boilerplate" },
        { type: "normal", line: ">>> " },
      ];
      session.run.callsFake(async (code: string) => {
        if (clean) {
          const id = /__SAS_AUTODISPLAY_([a-f0-9]{32})_BEGIN__/.exec(code)?.[1];
          assert.ok(id);
          logs.push({
            type: "normal",
            line: `__SAS_AUTODISPLAY_${id}_BEGIN__"42"__SAS_AUTODISPLAY_${id}_END__`,
          });
        } else {
          assert.ok(!code.includes("__SAS_AUTODISPLAY_"));
          logs.push({ type: "normal", line: "42" });
        }
        logs.push({ type: "normal", line: ">>> " });
        assert.ok(session.onExecutionLogFn);
        session.onExecutionLogFn(logs);
        return {};
      });
      await controller.executeHandler([{ document: { languageId: "python" } }]);
      const outputs = execution.replaceOutput.firstCall.args[0];
      if (clean) {
        const item = outputs[0].items[0];
        assert.strictEqual(item.mime, "application/vnd.sas.compute.log.lines");
        assert.deepStrictEqual(
          JSON.parse(new TextDecoder().decode(item.data)),
          [{ type: "normal", line: "42" }],
        );
      } else {
        assert.deepStrictEqual(outputs, []);
      }
      assert.deepStrictEqual(
        updateCellMetadata.lastCall.args[1].sasExecutionLog,
        logs,
      );
      assert.strictEqual(execution.end.firstCall.args[0], true);
    });

    it(`retains and shares a generic error when Python execution throws in ${clean ? "clean" : "raw"} mode`, async () => {
      const {
        controller,
        session,
        prepare,
        cleanOutput,
        execution,
        updateCellMetadata,
        appendExecutionLog,
      } = createController();
      cleanOutput.returns(clean);
      session.setup.resolves();
      prepare.resolves("prepared notebook code");
      const error = new Error("Simulated execution failure");
      session.run.rejects(error);

      await controller.executeHandler([{ document: { languageId: "python" } }]);

      assert.strictEqual(session.setup.callCount, 1);
      assert.strictEqual(prepare.callCount, clean ? 1 : 0);
      assert.strictEqual(session.run.callCount, 1);
      assert.deepStrictEqual(session.run.firstCall.args, [
        clean ? "prepared notebook code" : "original notebook code",
        { baseDirectory: "/notebook" },
      ]);
      assert.strictEqual(execution.end.callCount, 1);
      assert.strictEqual(execution.end.firstCall.args[0], false);
      assert.strictEqual(execution.replaceOutput.callCount, 1);
      const outputs: vscode.NotebookCellOutput[] =
        execution.replaceOutput.firstCall.args[0];
      assert.strictEqual(outputs.length, 1);
      assert.deepStrictEqual(outputs[0].items, [
        vscode.NotebookCellOutputItem.error(error),
      ]);

      const retainedLogs: LogLine[] =
        updateCellMetadata.lastCall.args[1].sasExecutionLog;
      const sharedLogs: LogLine[] = appendExecutionLog
        .getCalls()
        .flatMap((call) => call.args[0]);
      const stack = error.stack;
      assert.ok(stack);
      for (const logs of [retainedLogs, sharedLogs]) {
        const text = logs.map(({ line }) => line).join("\n");
        assert.ok(!text.includes(error.message));
        assert.ok(!text.includes(stack));
        assert.deepStrictEqual(logs, [
          { type: "error", line: "Execution failed." },
        ]);
      }
    });
  }

  for (const clean of [true, false]) {
    for (const languageId of ["python", "sas", "sql", "r"]) {
      it(`preserves output rendering for ${languageId} when cleanOutput is ${clean}`, async () => {
        const { controller, prepare, session, cleanOutput, execution } =
          createController();
        cleanOutput.returns(clean);
        const logs: LogLine[] = [
          { type: "note", line: "SAS boilerplate" },
          { type: "normal", line: ">>> " },
          { type: "normal", line: "stdout" },
          { type: "normal", line: "__SAS_AUTODISPLAY__hello" },
          { type: "normal", line: ">>> " },
        ];
        session.run.callsFake(async () => {
          assert.ok(session.onExecutionLogFn);
          session.onExecutionLogFn(logs);
          return { html5: "<p>ODS output</p>" };
        });
        await controller.executeHandler([{ document: { languageId } }]);
        assert.strictEqual(
          prepare.callCount,
          languageId === "python" && clean ? 1 : 0,
        );
        const items = execution.replaceOutput.firstCall.args[0][0].items;
        assert.strictEqual(items[0].mime, "application/vnd.sas.ods.html5");
        assert.strictEqual(
          new TextDecoder().decode(items[0].data),
          "<p>ODS output</p>",
        );
        if (languageId === "python" && clean) {
          assert.strictEqual(items.length, 2);
          assert.strictEqual(
            items[1].mime,
            "application/vnd.sas.compute.log.lines",
          );
          assert.deepStrictEqual(
            JSON.parse(new TextDecoder().decode(items[1].data)),
            logs.slice(2, 4),
          );
        } else {
          assert.strictEqual(items.length, 1);
        }
        assert.strictEqual(execution.end.firstCall.args[0], true);
      });
    }
  }

  for (const errorType of ["python", "sas", "execution"]) {
    it(`preserves ${errorType} errors in clean mode`, async () => {
      const {
        controller,
        session,
        cleanOutput,
        execution,
        updateCellMetadata,
      } = createController();
      cleanOutput.returns(true);
      const logs: LogLine[] =
        errorType === "python"
          ? [
              { type: "error", line: "ERROR: Unhandled Python exception." },
              { type: "normal", line: ">>> " },
              {
                type: "normal",
                line: "NameError: name 'missing' is not defined",
              },
              { type: "normal", line: ">>> " },
            ]
          : [
              { type: "error", line: "ERROR: Python is not configured." },
              { type: "warning", line: "WARNING: setup failed." },
            ];
      session.run.callsFake(async () => {
        if (errorType === "execution") {
          throw new Error("session execution failed");
        }
        assert.ok(session.onExecutionLogFn);
        session.onExecutionLogFn(logs);
        return { html5: "<p>ODS output</p>" };
      });
      await controller.executeHandler([{ document: { languageId: "python" } }]);
      const items = execution.replaceOutput.firstCall.args[0][0].items;
      const item = items[items.length - 1];
      const output = JSON.parse(new TextDecoder().decode(item.data));
      if (errorType === "sas") {
        assert.strictEqual(item.mime, "application/vnd.sas.compute.log.lines");
        assert.deepStrictEqual(output, logs);
      } else {
        assert.strictEqual(item.mime, "application/vnd.code.notebook.error");
        assert.strictEqual(
          output.name,
          errorType === "python" ? "NameError" : "Error",
        );
        assert.strictEqual(
          output.message,
          errorType === "python"
            ? "name 'missing' is not defined"
            : "session execution failed",
        );
        assert.ok(output.stack.includes(output.name));
      }
      if (errorType !== "execution") {
        assert.strictEqual(items[0].mime, "application/vnd.sas.ods.html5");
        assert.strictEqual(
          new TextDecoder().decode(items[0].data),
          "<p>ODS output</p>",
        );
        assert.deepStrictEqual(
          updateCellMetadata.lastCall.args[1].sasExecutionLog,
          logs,
        );
      }
      assert.strictEqual(execution.end.firstCall.args[0], false);
    });
  }

  for (const [severity, logs, expected, success] of [
    [
      "warning",
      [{ type: "normal", line: "WARNING: test" }],
      "⚠ Execution completed with warnings. See the cell status bar or cell menu for details.",
      true,
    ],
    [
      "error",
      [
        { type: "warning", line: "WARNING: test" },
        { type: "error", line: "ERROR: SAS failed" },
      ],
      "⚠ Execution completed with errors. See the cell status bar or cell menu for details.",
      false,
    ],
    [
      "ValueError",
      [
        { type: "error", line: "ERROR: Unhandled Python exception." },
        { type: "normal", line: "Traceback (most recent call last):" },
        { type: "normal", line: "ValueError: test" },
      ],
      "⚠ Execution completed with errors. See the cell status bar or cell menu for details.",
      false,
    ],
    [
      "ZeroDivisionError",
      [
        { type: "error", line: "ERROR: Unhandled Python exception." },
        { type: "normal", line: "Traceback (most recent call last):" },
        { type: "normal", line: "ZeroDivisionError: division by zero" },
      ],
      "⚠ Execution completed with errors. See the cell status bar or cell menu for details.",
      false,
    ],
  ] as const) {
    it(`retains raw Python ${severity} and shows a separate log notification`, async () => {
      const {
        controller,
        cleanOutput,
        session,
        execution,
        updateCellMetadata,
      } = createController();
      cleanOutput.returns(false);
      session.run.callsFake(async () => {
        session.onExecutionLogFn([...logs]);
        return { html5: "<p>ODS</p>" };
      });

      await controller.executeHandler([{ document: { languageId: "python" } }]);

      const outputs: vscode.NotebookCellOutput[] =
        execution.replaceOutput.firstCall.args[0];
      assert.deepStrictEqual(
        outputs.map((output) => output.items.map((item) => item.mime)),
        [["text/plain"], ["application/vnd.sas.ods.html5"]],
      );
      assert.strictEqual(
        new TextDecoder().decode(outputs[0].items[0].data),
        expected,
      );
      assert.strictEqual(
        new TextDecoder().decode(outputs[1].items[0].data),
        "<p>ODS</p>",
      );
      assert.deepStrictEqual(
        updateCellMetadata.lastCall.args[1].sasExecutionLog,
        logs,
      );
      assert.strictEqual(execution.end.firstCall.args[0], success);
    });
  }

  for (const [description, logs] of [
    ["handled exception", [{ type: "normal", line: "Error handled" }]],
    ["Python warning", [{ type: "normal", line: "UserWarning: Test warning" }]],
    [
      "normal-typed exception marker",
      [{ type: "normal", line: "ERROR: Unhandled Python exception." }],
    ],
  ] as const) {
    it(`keeps raw Python ${description} successful`, async () => {
      const {
        controller,
        cleanOutput,
        session,
        execution,
        updateCellMetadata,
      } = createController();
      cleanOutput.returns(false);
      session.run.callsFake(async () => {
        session.onExecutionLogFn([...logs]);
        return {};
      });

      await controller.executeHandler([{ document: { languageId: "python" } }]);

      assert.deepStrictEqual(execution.replaceOutput.firstCall.args[0], []);
      assert.deepStrictEqual(
        updateCellMetadata.lastCall.args[1].sasExecutionLog,
        logs,
      );
      assert.strictEqual(execution.end.firstCall.args[0], true);
    });
  }

  it("continues to the next cell after a logged raw Python exception", async () => {
    const { controller, cleanOutput, session, execution } = createController();
    cleanOutput.returns(false);
    session.run.onFirstCall().callsFake(async () => {
      session.onExecutionLogFn([
        { type: "error", line: "ERROR: Unhandled Python exception." },
      ]);
      return {};
    });
    session.run.onSecondCall().resolves({});

    await controller.executeHandler([
      { document: { languageId: "python" } },
      { document: { languageId: "python" } },
    ]);

    assert.strictEqual(session.run.callCount, 2);
    assert.strictEqual(execution.end.firstCall.args[0], false);
    assert.strictEqual(execution.end.secondCall.args[0], true);
  });

  it("stops the batch after a thrown raw Python session error", async () => {
    const { controller, cleanOutput, session, execution } = createController();
    cleanOutput.returns(false);
    session.run.rejects(new Error("session execution failed"));

    await controller.executeHandler([
      { document: { languageId: "python" } },
      { document: { languageId: "python" } },
    ]);

    assert.strictEqual(session.run.callCount, 1);
    assert.strictEqual(execution.end.firstCall.args[0], false);
  });

  it("clears an old Python log before retaining the new log", async () => {
    const { controller, session, updateCellMetadata } = createController();
    const logs: LogLine[] = [{ type: "normal", line: "new output" }];
    session.run.callsFake(async () => {
      session.onExecutionLogFn(logs);
      return {};
    });
    await controller.executeHandler([
      {
        document: { languageId: "python" },
        metadata: { sasExecutionLog: [{ type: "normal", line: "old" }] },
      },
    ]);
    assert.deepStrictEqual(
      updateCellMetadata.firstCall.args[1].sasExecutionLog,
      [],
    );
    assert.deepStrictEqual(
      updateCellMetadata.lastCall.args[1].sasExecutionLog,
      logs,
    );
  });

  it("does not execute Python when its old log cannot be cleared", async () => {
    const { controller, session, execution, applyEdit } = createController();
    applyEdit.resolves(false);
    await controller.executeHandler([
      {
        document: { languageId: "python" },
        metadata: { sasExecutionLog: [{ type: "normal", line: "old" }] },
      },
    ]);
    assert.strictEqual(session.run.callCount, 0);
    assert.strictEqual(execution.end.firstCall.args[0], undefined);
  });

  it("preserves Python logs in the SAS Log when metadata retention fails", async () => {
    const { controller, session, applyEdit, appendExecutionLog } =
      createController();
    const logs: LogLine[] = [{ type: "normal", line: "Python output" }];
    applyEdit.resolves(false);
    session.run.callsFake(async () => {
      session.onExecutionLogFn(logs);
      return {};
    });
    await controller.executeHandler([{ document: { languageId: "python" } }]);
    assert.deepStrictEqual(appendExecutionLog.firstCall.args[0], logs);
    assert.strictEqual(
      appendExecutionLog.secondCall.args[0][0].type,
      "warning",
    );
  });

  it("retains separate logs for multiple Python cells", async () => {
    const { controller, session, updateCellMetadata } = createController();
    session.run.callsFake(async () => {
      session.onExecutionLogFn([
        { type: "normal", line: `cell ${session.run.callCount}` },
      ]);
      return {};
    });
    await controller.executeHandler([
      { document: { languageId: "python" } },
      { document: { languageId: "python" } },
    ]);
    assert.strictEqual(updateCellMetadata.firstCall.args[0], 0);
    assert.deepStrictEqual(
      updateCellMetadata.firstCall.args[1].sasExecutionLog,
      [{ type: "normal", line: "cell 1" }],
    );
    assert.strictEqual(updateCellMetadata.secondCall.args[0], 1);
    assert.deepStrictEqual(
      updateCellMetadata.secondCall.args[1].sasExecutionLog,
      [{ type: "normal", line: "cell 2" }],
    );
  });

  it("retains a partial Python log and ends interrupted execution without success", async () => {
    const { controller, session, execution, updateCellMetadata, progress } =
      createController();
    let finishRun!: (result: object) => void;
    let runStarted!: () => void;
    const started = new Promise<void>((resolve) => (runStarted = resolve));
    session.run.callsFake(() => {
      session.onExecutionLogFn([{ type: "normal", line: "partial" }]);
      runStarted();
      return new Promise((resolve) => (finishRun = resolve));
    });
    const pending = controller.executeHandler([
      { document: { languageId: "python" } },
    ]);
    await started;
    controller.interruptHandler();
    finishRun({});
    await pending;
    await progress.firstCall.returnValue;
    assert.deepStrictEqual(
      updateCellMetadata.lastCall.args[1].sasExecutionLog,
      [{ type: "normal", line: "partial" }],
    );
    assert.strictEqual(execution.end.firstCall.args[0], undefined);
  });

  for (const languageId of ["sas", "sql", "r"]) {
    for (const severity of ["error", "warning", "both"] as const) {
      for (const html5 of ["", "<p>ODS</p>"]) {
        it(`renders ${languageId} ${severity} separately with HTML: ${!!html5}`, async () => {
          const {
            controller,
            session,
            execution,
            appendExecutionLog,
            updateCellMetadata,
          } = createController();
          const logs: LogLine[] = [
            ...(severity !== "error"
              ? [{ type: "warning" as const, line: "WARNING: test" }]
              : []),
            ...(severity !== "warning"
              ? [{ type: "error" as const, line: "ERROR: test" }]
              : []),
          ];
          session.run.callsFake(async () => {
            session.onExecutionLogFn(logs);
            return { html5 };
          });
          await controller.executeHandler([{ document: { languageId } }]);
          const outputs: vscode.NotebookCellOutput[] =
            execution.replaceOutput.firstCall.args[0];
          assert.strictEqual(outputs.length, html5 ? 2 : 1);
          assert.strictEqual(outputs[0].items.length, 1);
          assert.strictEqual(outputs[0].items[0].mime, "text/plain");
          assert.strictEqual(
            new TextDecoder().decode(outputs[0].items[0].data),
            `⚠ Execution completed with ${severity === "warning" ? "warnings" : "errors"}. See the cell status bar or cell menu for details.`,
          );
          if (html5) {
            assert.strictEqual(outputs[1].items.length, 1);
            assert.strictEqual(
              outputs[1].items[0].mime,
              "application/vnd.sas.ods.html5",
            );
            assert.strictEqual(
              new TextDecoder().decode(outputs[1].items[0].data),
              html5,
            );
          }
          assert.deepStrictEqual(appendExecutionLog.firstCall.args, [logs]);
          assert.deepStrictEqual(
            updateCellMetadata.firstCall.args[1].sasExecutionLog,
            logs,
          );
          assert.strictEqual(execution.end.callCount, 1);
          assert.strictEqual(
            execution.end.firstCall.args[0],
            severity === "warning",
          );
        });
      }
    }
  }

  it("recognizes warning text even when the log type is normal", async () => {
    const { controller, session, execution } = createController();
    session.run.callsFake(async () => {
      session.onExecutionLogFn([{ type: "normal", line: "WARNING: test" }]);
      return {};
    });
    await controller.executeHandler([{ document: { languageId: "sas" } }]);
    const item = execution.replaceOutput.firstCall.args[0][0].items[0];
    assert.ok(new TextDecoder().decode(item.data).includes("warnings"));
    assert.strictEqual(execution.end.firstCall.args[0], true);
  });

  it("shows a safe notification and retains context when a SAS run throws", async () => {
    const { controller, session, execution, updateCellMetadata } =
      createController();
    session.run.rejects(new Error("sensitive execution detail"));
    await controller.executeHandler([{ document: { languageId: "sas" } }]);
    const item = execution.replaceOutput.firstCall.args[0][0].items[0];
    assert.strictEqual(item.mime, "text/plain");
    const message = new TextDecoder().decode(item.data);
    assert.ok(message.includes("completed with errors"));
    assert.ok(!message.includes("sensitive execution detail"));
    assert.deepStrictEqual(
      updateCellMetadata.firstCall.args[1].sasExecutionLog,
      [{ type: "error", line: "Execution failed." }],
    );
    assert.strictEqual(execution.end.callCount, 1);
    assert.strictEqual(execution.end.firstCall.args[0], false);
  });

  it("waits for retained logs before ending an interrupted execution", async () => {
    const { controller, session, execution, applyEdit, progress } =
      createController();
    let finishRun!: (result: object) => void;
    let runStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      runStarted = resolve;
    });
    session.run.callsFake(() => {
      session.onExecutionLogFn([{ type: "note", line: "partial log" }]);
      runStarted();
      return new Promise((resolve) => {
        finishRun = resolve;
      });
    });
    let finishEdit!: (value: boolean) => void;
    let editStarted!: () => void;
    const saving = new Promise<void>((resolve) => {
      editStarted = resolve;
    });
    applyEdit.callsFake(() => {
      editStarted();
      return new Promise<boolean>((resolve) => {
        finishEdit = resolve;
      });
    });
    const pending = controller.executeHandler([
      { document: { languageId: "sas" } },
    ]);
    await started;
    controller.interruptHandler();
    finishRun({});
    await saving;
    assert.strictEqual(execution.end.callCount, 0);
    finishEdit(true);
    await pending;
    await progress.firstCall.returnValue;
    assert.strictEqual(execution.end.callCount, 1);
    assert.strictEqual(execution.end.firstCall.args[0], undefined);
  });

  it("does not execute when the previous retained log cannot be cleared", async () => {
    const { controller, session, execution, applyEdit } = createController();
    applyEdit.resolves(false);
    await controller.executeHandler([
      {
        document: { languageId: "sas" },
        metadata: { sasExecutionLog: [{ type: "error", line: "old" }] },
      },
    ]);
    assert.strictEqual(session.run.callCount, 0);
    assert.strictEqual(execution.clearOutput.callCount, 0);
    assert.strictEqual(execution.end.callCount, 1);
    assert.strictEqual(execution.end.firstCall.args[0], undefined);
  });

  it("does not submit a cell interrupted while clearing its prior log", async () => {
    const { controller, session, execution, applyEdit } = createController();
    let finishEdit!: (value: boolean) => void;
    let editStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      editStarted = resolve;
    });
    applyEdit.onFirstCall().callsFake(() => {
      editStarted();
      return new Promise<boolean>((resolve) => {
        finishEdit = resolve;
      });
    });
    const pending = controller.executeHandler([
      {
        document: { languageId: "sas" },
        metadata: { sasExecutionLog: [{ type: "error", line: "old" }] },
      },
    ]);
    await started;
    controller.interruptHandler();
    finishEdit(true);
    await pending;
    assert.strictEqual(session.run.callCount, 0);
    assert.strictEqual(execution.end.callCount, 1);
    assert.strictEqual(execution.end.firstCall.args[0], undefined);
  });

  for (const languageId of ["sas", "r", "sql"]) {
    it(`preserves ${languageId} execution`, async () => {
      const { controller, prepare, session, cleanOutput } = createController();

      cleanOutput.returns(true);

      await controller.executeHandler([{ document: { languageId } }]);

      assert.strictEqual(prepare.callCount, 0);
      assert.strictEqual(
        session.run.firstCall.args[0],
        "original notebook code",
      );
    });
  }
});
