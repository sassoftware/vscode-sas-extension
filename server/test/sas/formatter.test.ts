import { TextDocument } from "vscode-languageserver-textdocument";

import { assert } from "chai";

import { LanguageServiceProvider } from "../../src/sas/LanguageServiceProvider";

async function format(code: string) {
  const document = TextDocument.create(
    "file:///formatter-test.sas",
    "sas",
    1,
    code,
  );
  const service = new LanguageServiceProvider(document);
  const edits = await service.formatter.format({ tabWidth: 2, useTabs: false });
  return edits[0].newText;
}

describe("SAS formatter CARDS data", () => {
  const records = ["1 95 18", "2 88 19", "3 76 20"];

  for (const [name, dataLines] of [
    ["a semicolon on the next line", [...records, ";"]],
    [
      "a semicolon immediately after the final record",
      [...records.slice(0, -1), `${records[records.length - 1]};`],
    ],
    [
      "blank lines and whitespace before the semicolon",
      [...records, "", "", " \t;"],
    ],
  ]) {
    it(`preserves records and separates the terminator after ${name}`, async () => {
      const source = [
        "data testdata;",
        "input id score age;",
        "cards;",
        ...dataLines,
        "run;",
        "",
      ].join("\n");

      const formatted = await format(source);
      const lines = formatted.split(/\r?\n/);
      const lastRecord = lines.indexOf(records[records.length - 1]);

      assert.isAtLeast(lastRecord, 0);
      assert.deepEqual(lines.slice(lastRecord - 2, lastRecord + 1), records);
      assert.match(formatted, /3 76 20\n\s*;\n/);
      assert.equal(await format(formatted), formatted);
    });
  }
});
