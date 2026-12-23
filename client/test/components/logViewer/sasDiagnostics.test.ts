// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  ConfigurationTarget,
  Diagnostic,
  DiagnosticSeverity,
  Uri,
  commands,
  languages,
  workspace,
} from "vscode";

import { expect } from "chai";

import { sasDiagnostic } from "../../../src/components/logViewer/sasDiagnostics";
import {
  SASCodeDocument,
  SASCodeDocumentParameters,
} from "../../../src/components/utils/SASCodeDocument";
import type { LogLine } from "../../../src/connection";
import { useRunStore } from "../../../src/store";

const LOG_START = "/** LOG_START_INDICATOR **/";
const problemsEnabledSetting = "problems.log.enabled";

const getDiagnostics = (uri: Uri): Diagnostic[] =>
  (
    languages as unknown as { getDiagnostics: (uri: Uri) => Diagnostic[] }
  ).getDiagnostics(uri) ?? [];

const createCodeDocument = (
  uri: Uri,
  code = "data work.sample;\n  x = 1;\nrun;",
) => {
  const lines = code.split("\n");
  const parameters: SASCodeDocumentParameters = {
    languageId: "sas",
    code,
    selectedCode: "",
    uri: uri.toString(),
    fileName: uri.fsPath,
    selections: [
      {
        start: { line: 0, character: 0 },
        end: {
          line: lines.length - 1,
          character: lines[lines.length - 1].length,
        },
      },
    ],
    checkKeyword: async () => false,
  };
  return new SASCodeDocument(parameters);
};

const sourceLogsFor = (codeDoc: SASCodeDocument): LogLine[] =>
  codeDoc
    .getWrappedCode()
    .split("\n")
    .map((line, index) => ({
      line: `${index + 1}    ${line}`,
      type: "source",
      version: 1,
    }));

const flushDiagnostics = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("SAS log diagnostics lifecycle", () => {
  let originalEnabled: boolean | undefined;
  const subscriptions = sasDiagnostic.getSubscriptions();

  beforeEach(async () => {
    originalEnabled = workspace
      .getConfiguration("SAS")
      .get<boolean>(problemsEnabledSetting);
    await workspace
      .getConfiguration("SAS")
      .update(problemsEnabledSetting, true, ConfigurationTarget.Global);
    useRunStore.setState({ isExecutingCode: false, isUserExecuting: false });
  });

  afterEach(async () => {
    useRunStore.setState({ isExecutingCode: false, isUserExecuting: false });
    await workspace
      .getConfiguration("SAS")
      .update(
        problemsEnabledSetting,
        originalEnabled,
        ConfigurationTarget.Global,
      );
  });

  after(() => subscriptions.forEach((subscription) => subscription.dispose()));

  it("publishes error and warning diagnostics after execution completes", async () => {
    const uri = Uri.file("C:/tmp/diagnostics-publish.sas");
    const codeDoc = createCodeDocument(uri);
    const logs: LogLine[] = [
      ...sourceLogsFor(codeDoc),
      {
        line: "ERROR: Invalid statement in DATA step.",
        type: "error",
        version: 1,
      },
      {
        line: "WARNING: Variable AGE was not initialized.",
        type: "warning",
        version: 1,
      },
    ];
    const originalLog = [] as LogLine[];
    const logHandler = sasDiagnostic.generateLogFn(codeDoc, (batch) =>
      originalLog.push(...batch),
    );

    useRunStore.getState().setIsExecutingCode(true);
    logHandler(logs);
    await flushDiagnostics();
    expect(getDiagnostics(uri)).to.have.length(0);

    useRunStore.getState().setIsExecutingCode(false);
    await flushDiagnostics();

    const diagnostics = getDiagnostics(uri);
    expect(originalLog).to.deep.equal(logs);
    expect(diagnostics).to.have.length(2);
    expect(diagnostics.map((diagnostic) => diagnostic.severity)).to.deep.equal([
      DiagnosticSeverity.Error,
      DiagnosticSeverity.Warning,
    ]);
    expect(diagnostics.map((diagnostic) => diagnostic.source)).to.deep.equal([
      "sas log",
      "sas log",
    ]);
    expect(diagnostics[0].message).to.equal(
      "ERROR: Invalid statement in DATA step.",
    );
    expect(diagnostics[1].message).to.equal(
      "WARNING: Variable AGE was not initialized.",
    );
  });

  it("clears existing diagnostics when log problems are disabled", async () => {
    const uri = Uri.file("C:/tmp/diagnostics-disabled.sas");
    const codeDoc = createCodeDocument(uri);
    const logs = [
      ...sourceLogsFor(codeDoc),
      { line: "ERROR: First problem.", type: "error", version: 1 },
    ] as LogLine[];
    const publish = sasDiagnostic.generateLogFn(codeDoc);
    useRunStore.getState().setIsExecutingCode(true);
    publish(logs);
    useRunStore.getState().setIsExecutingCode(false);
    await flushDiagnostics();
    expect(getDiagnostics(uri)).to.have.length(1);

    await workspace
      .getConfiguration("SAS")
      .update(problemsEnabledSetting, false, ConfigurationTarget.Global);
    const secondRun = sasDiagnostic.generateLogFn(codeDoc);
    useRunStore.getState().setIsExecutingCode(true);
    secondRun(logs);
    useRunStore.getState().setIsExecutingCode(false);
    await flushDiagnostics();

    expect(getDiagnostics(uri)).to.have.length(0);
  });

  it("supports ignore-by-severity and ignore-all commands used by the Problems view", async () => {
    const uri = Uri.file("C:/tmp/diagnostics-ignore.sas");
    const codeDoc = createCodeDocument(uri);
    const logHandler = sasDiagnostic.generateLogFn(codeDoc);
    useRunStore.getState().setIsExecutingCode(true);
    logHandler([
      ...sourceLogsFor(codeDoc),
      { line: "ERROR: Invalid statement.", type: "error", version: 1 },
      { line: "WARNING: Missing value.", type: "warning", version: 1 },
    ] as LogLine[]);
    useRunStore.getState().setIsExecutingCode(false);
    await flushDiagnostics();
    expect(getDiagnostics(uri)).to.have.length(2);

    await vscodeCommand(
      sasDiagnostic.DiagnosticCommands.IgnoreAllWarningCommand,
      uri,
      DiagnosticSeverity.Warning,
    );
    expect(
      getDiagnostics(uri).map((diagnostic) => diagnostic.severity),
    ).to.deep.equal([DiagnosticSeverity.Error]);

    await vscodeCommand(sasDiagnostic.DiagnosticCommands.IgnoreAllCommand, uri);
    expect(getDiagnostics(uri)).to.have.length(0);
  });

  it("moves diagnostics when a source URI changes and clears deleted-document entries", async () => {
    const oldUri = Uri.file("C:/tmp/diagnostics-old.sas");
    const newUri = Uri.file("C:/tmp/diagnostics-renamed.sas");
    const codeDoc = createCodeDocument(oldUri);
    const logHandler = sasDiagnostic.generateLogFn(codeDoc);
    useRunStore.getState().setIsExecutingCode(true);
    logHandler([
      ...sourceLogsFor(codeDoc),
      { line: "ERROR: Invalid statement.", type: "error", version: 1 },
    ] as LogLine[]);
    useRunStore.getState().setIsExecutingCode(false);
    await flushDiagnostics();
    expect(getDiagnostics(oldUri)).to.have.length(1);

    sasDiagnostic.updateDiagnosticUri(oldUri, newUri);
    expect(getDiagnostics(oldUri)).to.have.length(0);
    expect(getDiagnostics(newUri)).to.have.length(1);

    sasDiagnostic.ignoreAll(newUri);
    expect(getDiagnostics(newUri)).to.have.length(0);
  });

  it("does not publish diagnostics for a log with no valid matching source location", async () => {
    const uri = Uri.file("C:/tmp/diagnostics-invalid-location.sas");
    const codeDoc = createCodeDocument(uri, "data work.valid; run;");
    const logs: LogLine[] = [
      { line: LOG_START, type: "source", version: 1 },
      {
        line: "999    completely different source",
        type: "source",
        version: 1,
      },
      { line: "ERROR: Problem from stale source.", type: "error", version: 1 },
    ];
    const logHandler = sasDiagnostic.generateLogFn(codeDoc);

    useRunStore.getState().setIsExecutingCode(true);
    logHandler(logs);
    useRunStore.getState().setIsExecutingCode(false);
    await flushDiagnostics();

    expect(getDiagnostics(uri)).to.have.length(0);
  });
});

const vscodeCommand = (command: string, ...args: unknown[]) =>
  commands.executeCommand(command, ...args);
