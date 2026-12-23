// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import { assert } from "chai";
import { readFileSync } from "fs";
import * as sinon from "sinon";

import { exportToHTML } from "../../../src/components/notebook/exporters/toHTML";

const logSetting = "notebook.export.includeLog";

const createNotebook = async (
  cells: Array<{
    kind: vscode.NotebookCellKind;
    languageId: string;
    text: string;
    outputs?: Array<{ items: Array<{ mime: string; data: Uint8Array }> }>;
  }>,
) => {
  const resolvedCells = await Promise.all(
    cells.map(async (cell) => ({
      kind: cell.kind,
      document: await vscode.workspace.openTextDocument({
        language: cell.languageId,
        content: cell.text,
      }),
      outputs: cell.outputs ?? [],
    })),
  );
  return {
    getCells: () => resolvedCells,
  } as unknown as vscode.NotebookDocument;
};

const createClient = (semanticTokens: number[] = []) => {
  const sendRequest = sinon.stub().resolves({ data: semanticTokens });
  const client = {
    sendRequest,
    initializeResult: {
      capabilities: {
        semanticTokensProvider: {
          legend: { tokenTypes: ["keyword", "sec-keyword", "comment"] },
        },
      },
    },
  } as unknown as LanguageClient;
  return { client, sendRequest };
};

describe("exportToHTML user-visible output", () => {
  let fileReadStub: sinon.SinonStub;
  let themeStub: sinon.SinonStub;
  let configurationStub: sinon.SinonStub;

  beforeEach(() => {
    const originalReadFileSync = readFileSync;
    themeStub = sinon
      .stub(vscode.window, "activeColorTheme")
      .value({ kind: vscode.ColorThemeKind.Light });
    configurationStub = sinon
      .stub(vscode.workspace, "getConfiguration")
      .callsFake((section?: string) => {
        if (section === "SAS") {
          return {
            get: (key: string) => (key === logSetting ? false : undefined),
          } as unknown as vscode.WorkspaceConfiguration;
        }
        return undefined as unknown as vscode.WorkspaceConfiguration;
      });
    fileReadStub = sinon
      .stub(require("fs"), "readFileSync")
      .callsFake((file, ...options) => {
        const path = String(file);
        if (path.endsWith("default.html")) {
          return Buffer.from(
            "<html><style>${katex}</style><style>${theme}</style><main>${content}</main></html>",
          );
        }
        if (path.endsWith("light.css")) return Buffer.from("LIGHT_THEME");
        if (path.endsWith("dark.css")) return Buffer.from("DARK_THEME");
        if (path.endsWith("katex.css")) return Buffer.from("KATEX_STYLE");
        return Reflect.apply(originalReadFileSync, undefined, [
          file,
          ...options,
        ]);
      });
  });

  afterEach(() => sinon.restore());

  it("renders Markdown, display math, and an empty notebook into a themed page", async () => {
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Markup,
        languageId: "markdown",
        text: "# Analysis\n\nValue: $$ x^2 $$",
      },
    ]);
    const { client, sendRequest } = createClient();

    const html = await exportToHTML(notebook, client);

    assert.include(html, "LIGHT_THEME");
    assert.include(html, "KATEX_STYLE");
    assert.include(html, '<div class="markdown-cell">');
    assert.include(html, "<h1>Analysis</h1>");
    assert.include(html, "katex-display");
    assert.notInclude(html, "${content}");
    assert.isTrue(sendRequest.notCalled);

    const emptyNotebook = await createNotebook([]);
    const emptyHtml = await exportToHTML(emptyNotebook, client);
    assert.include(emptyHtml, "<main></main>");
  });

  it("renders Python, R, and SQL cells with language highlighting", async () => {
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "python",
        text: "value = 1",
      },
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "r",
        text: "value <- 1",
      },
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "sql",
        text: "select * from table1",
      },
    ]);
    const { client, sendRequest } = createClient();

    const html = await exportToHTML(notebook, client);

    assert.include(html, '<div class="languageId">python</div>');
    assert.include(html, '<div class="languageId">r</div>');
    assert.include(html, '<div class="languageId">sql</div>');
    assert.include(html, "hljs-keyword");
    assert.include(html, "select");
    assert.isTrue(sendRequest.notCalled);
  });

  it("renders SAS semantic-token styling and sends the source document URI", async () => {
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "sas",
        text: "data a;\nrun;",
      },
    ]);
    const tokens = [0, 0, 4, 0, 0, 1, 0, 3, 1, 0];
    const { client, sendRequest } = createClient(tokens);

    const html = await exportToHTML(notebook, client);

    assert.include(html, '<span class="sas-syntax-keyword">data</span>');
    assert.include(html, '<span class="sas-syntax-sec-keyword">run</span>');
    assert.isTrue(sendRequest.calledOnce);
    assert.strictEqual(
      sendRequest.firstCall.args[1].textDocument.uri,
      notebook.getCells()[0].document.uri.toString(),
    );
  });

  it("renders Buffer-backed ODS markup and compute logs when enabled", async () => {
    configurationStub.callsFake((section?: string) => {
      if (section === "SAS") {
        return {
          get: (key: string) => key === logSetting,
        } as unknown as vscode.WorkspaceConfiguration;
      }
      return undefined;
    });
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "python",
        text: "print('results')",
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.ods.html5",
                data: Buffer.from(
                  '<html><style>.result{color:red}</style><body class="ods"><table>rows</table></body></html>',
                ),
              },
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: Buffer.from(
                  JSON.stringify([
                    { line: "NOTE: completed", type: "note" },
                    { line: "WARNING: check output", type: "warning" },
                  ]),
                ),
              },
            ],
          },
        ],
      },
    ]);
    const { client } = createClient();

    const html = await exportToHTML(notebook, client);

    assert.include(html, ".result{color:red}");
    assert.include(html, '<div class="ods"><table>rows</table></div>');
    assert.include(html, 'class="log-line sas-log-note"');
    assert.include(html, "NOTE: completed");
    assert.include(html, 'class="log-line sas-log-warning"');
    assert.include(html, "WARNING: check output");
  });

  it("omits Buffer-backed logs when disabled but keeps ODS output, and rejects malformed log data", async () => {
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "python",
        text: "print(1)",
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.ods.html5",
                data: Buffer.from(
                  '<html><style></style><body class="table">result</body></html>',
                ),
              },
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: Buffer.from(
                  JSON.stringify([{ line: "NOTE: hidden", type: "note" }]),
                ),
              },
            ],
          },
        ],
      },
    ]);
    const { client } = createClient();
    const withoutLogs = await exportToHTML(notebook, client);
    assert.include(withoutLogs, "result");
    assert.notInclude(withoutLogs, "NOTE: hidden");

    const malformed = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "python",
        text: "print(1)",
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: Buffer.from("not-json"),
              },
            ],
          },
        ],
      },
    ]);
    configurationStub.callsFake((section?: string) => {
      if (section === "SAS") {
        return {
          get: (key: string) => key === logSetting,
        } as unknown as vscode.WorkspaceConfiguration;
      }
      return undefined;
    });
    let exportError: unknown;
    try {
      await exportToHTML(malformed, client);
    } catch (error) {
      exportError = error;
    }
    assert.instanceOf(exportError, SyntaxError);
  });

  it("does not render plain Uint8Array ODS data as HTML markup", async () => {
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "python",
        text: "print(1)",
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.ods.html5",
                data: new TextEncoder().encode(
                  '<html><style></style><body class="table">result</body></html>',
                ),
              },
            ],
          },
        ],
      },
    ]);
    const { client } = createClient();

    const html = await exportToHTML(notebook, client);

    assert.notInclude(html, '<div class="table">result</div>');
  });

  it("rejects valid log JSON in a plain Uint8Array when logs are enabled", async () => {
    configurationStub.callsFake((section?: string) => {
      if (section === "SAS") {
        return {
          get: (key: string) => key === logSetting,
        } as unknown as vscode.WorkspaceConfiguration;
      }
      return undefined;
    });
    const notebook = await createNotebook([
      {
        kind: vscode.NotebookCellKind.Code,
        languageId: "python",
        text: "print(1)",
        outputs: [
          {
            items: [
              {
                mime: "application/vnd.sas.compute.log.lines",
                data: new TextEncoder().encode(
                  JSON.stringify([{ line: "NOTE: completed", type: "note" }]),
                ),
              },
            ],
          },
        ],
      },
    ]);
    const { client } = createClient();
    let exportError: unknown;

    try {
      await exportToHTML(notebook, client);
    } catch (error) {
      exportError = error;
    }

    assert.instanceOf(exportError, SyntaxError);
  });

  it("uses dark theme assets for a dark VS Code theme", async () => {
    themeStub.value({ kind: vscode.ColorThemeKind.HighContrast });
    const notebook = await createNotebook([]);
    const { client } = createClient();

    const html = await exportToHTML(notebook, client);
    assert.include(html, "DARK_THEME");
    assert.notInclude(html, "LIGHT_THEME");
  });
});
