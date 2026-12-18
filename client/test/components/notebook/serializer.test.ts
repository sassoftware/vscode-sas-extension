import * as vscode from "vscode";

import * as assert from "assert";

import { NotebookSerializer } from "../../../src/components/notebook/Serializer";

const testCell = new vscode.NotebookCellData(
  vscode.NotebookCellKind.Code,
  "test",
  "sas",
);
testCell.outputs = [
  new vscode.NotebookCellOutput([
    vscode.NotebookCellOutputItem.text("test", "application/test"),
    vscode.NotebookCellOutputItem.text("test1", "application/test1"),
  ]),
];
const testData = new vscode.NotebookData([
  new vscode.NotebookCellData(
    vscode.NotebookCellKind.Markup,
    "test",
    "markdown",
  ),
  testCell,
]);
const decoder = new TextDecoder();

describe("notebook serializer", () => {
  it("serialize/deserialize the data correctly", async () => {
    const serializer = new NotebookSerializer();
    const serializedData = await serializer.serializeNotebook(testData);
    const newData = await serializer.serializeNotebook(
      await serializer.deserializeNotebook(serializedData),
    );
    assert.equal(
      decoder.decode(newData),
      decoder.decode(serializedData),
      "The data don't match after serialize/deserialize",
    );
  });

  it("round-trips retained logs and separate outputs", async () => {
    const serializer = new NotebookSerializer();
    const cell = new vscode.NotebookCellData(
      vscode.NotebookCellKind.Code,
      "run;",
      "sas",
    );
    const logs = [{ type: "error", line: "ERROR: test" }];
    cell.metadata = { sasExecutionLog: logs };
    cell.outputs = [
      new vscode.NotebookCellOutput([
        vscode.NotebookCellOutputItem.text("Error"),
      ]),
      new vscode.NotebookCellOutput([
        vscode.NotebookCellOutputItem.text(
          "<p>ODS</p>",
          "application/vnd.sas.ods.html5",
        ),
      ]),
    ];
    const restored = await serializer.deserializeNotebook(
      await serializer.serializeNotebook(new vscode.NotebookData([cell])),
    );
    assert.deepStrictEqual(restored.cells[0].metadata.sasExecutionLog, logs);
    assert.deepStrictEqual(
      restored.cells[0].outputs.map((output) => output.items[0].mime),
      ["text/plain", "application/vnd.sas.ods.html5"],
    );
  });

  it("round-trips Python logs and preserves older Python output", async () => {
    const serializer = new NotebookSerializer();
    const cell = new vscode.NotebookCellData(
      vscode.NotebookCellKind.Code,
      "print('hello')",
      "python",
    );
    const logs = [{ type: "normal", line: "hello" }];
    cell.metadata = { sasExecutionLog: logs };
    cell.outputs = [
      new vscode.NotebookCellOutput([
        vscode.NotebookCellOutputItem.text("hello", "text/plain"),
      ]),
    ];
    const oldCell = new vscode.NotebookCellData(
      vscode.NotebookCellKind.Code,
      "print('old')",
      "python",
    );
    oldCell.outputs = cell.outputs;
    const restored = await serializer.deserializeNotebook(
      await serializer.serializeNotebook(
        new vscode.NotebookData([cell, oldCell]),
      ),
    );
    assert.deepStrictEqual(restored.cells[0].metadata.sasExecutionLog, logs);
    assert.strictEqual(
      decoder.decode(restored.cells[0].outputs[0].items[0].data),
      "hello",
    );
    assert.strictEqual(restored.cells[1].metadata?.sasExecutionLog, undefined);
    assert.strictEqual(
      decoder.decode(restored.cells[1].outputs[0].items[0].data),
      "hello",
    );
  });
});
