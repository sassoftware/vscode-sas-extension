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

describe("SAS formatter CARDS edge cases", () => {
  const wrap = (cmd: string, body: string[], end = "run;") =>
    ["data test;", "input id;", `${cmd};`, ...body, end].join("\n");

  async function assertStable(source: string, expected: string) {
    const formatted = await format(source);
    assert.equal(formatted, expected);
    assert.equal(await format(formatted), formatted);
  }

  it("formats an empty CARDS section without adding blank lines", async () => {
    await assertStable(
      wrap("cards", [";"], "run\n"),
      "data test;\n  input id;\n  cards;\n;\n  run\n",
    );
  });

  it("removes the indentation of the terminator line", async () => {
    await assertStable(
      wrap("cards", ["1", "2", "    ;"], "run;\n"),
      "data test;\n  input id;\n  cards;\n1\n2\n;\nrun;\n",
    );
  });

  it("does not treat a whitespace-only line before ; as data", async () => {
    await assertStable(
      wrap("cards", ["   ;"], "run;\n"),
      "data test;\n  input id;\n  cards;\n;\nrun;\n",
    );
  });

  it("formats an empty CARDS4 section without adding blank lines", async () => {
    await assertStable(
      wrap("cards4", [";;;;"], "run;\n"),
      "data test;\n  input id;\n  cards4;\n;;;;\nrun;\n",
    );
  });

  for (const [name, cmd, blanks, end] of [
    ["one", "cards", 1, ";"],
    ["two", "cards", 2, ";"],
    ["two", "cards4", 2, ";;;;"],
  ] as const) {
    it(`preserves ${name} blank record(s) right after ${cmd};`, async () => {
      const gap = Array<string>(blanks).fill("");
      await assertStable(
        wrap(cmd, [...gap, "ab", end], "run;\n"),
        `data test;\n  input id;\n  ${cmd};\n${"\n".repeat(blanks)}ab\n${end}\nrun;\n`,
      );
    });
  }

  it("preserves blank records when they are the only data", async () => {
    await assertStable(
      wrap("cards", ["", "", ";"], "run;\n"),
      "data test;\n  input id;\n  cards;\n\n\n;\nrun;\n",
    );
  });

  it("preserves leading blank records with CRLF line endings", async () => {
    const source = wrap("cards", ["", "", "ab", ";"], "run;\n").replace(
      /\n/g,
      "\r\n",
    );
    const formatted = await format(source);
    const start = formatted.indexOf("cards;") + "cards;".length;
    const data = formatted.slice(start, formatted.indexOf(";", start));
    assert.equal(data.replace(/\r/g, ""), "\n\n\nab\n");
    assert.equal(await format(formatted), formatted);
  });

  it("preserves blank records before the terminator", async () => {
    await assertStable(
      wrap("cards", ["1", "2", "", "", ";"], "run;\n"),
      "data test;\n  input id;\n  cards;\n1\n2\n\n\n;\nrun;\n",
    );
  });

  it("preserves blank records between data lines", async () => {
    await assertStable(
      wrap("cards", ["1", "", "", "2", ";"], "run;\n"),
      "data test;\n  input id;\n  cards;\n1\n\n\n2\n;\nrun;\n",
    );
  });

  it("does not modify the data of the last record", async () => {
    await assertStable(
      wrap("cards", ["1", "2   ;"], "run;\n"),
      "data test;\n  input id;\n  cards;\n1\n2   \n;\nrun;\n",
    );
  });

  it("keeps code after a same-line terminator as a separate statement", async () => {
    await assertStable(
      wrap("cards", ["1", "2; run;"], ""),
      "data test;\n  input id;\n  cards;\n1\n2\n;\nrun;\n",
    );
  });

  it("is stable and keeps data when the terminator is missing", async () => {
    const expected = "data test;\n  input id;\n  cards;\n1\n2\n";
    // with and without a final newline
    await assertStable(wrap("cards", ["1", "2"], ""), expected);
    await assertStable(wrap("cards", ["1", "2"], "").slice(0, -1), expected);
  });

  for (const eol of ["\n", "\r\n"]) {
    const label = eol === "\n" ? "LF" : "CRLF";
    for (const trailing of [true, false]) {
      it(`keeps the terminator on its own line (${label}, ${
        trailing ? "with" : "without"
      } final newline)`, async () => {
        const source =
          ["data test;", "input id;", "cards;", "1", "2;", "run;"].join(eol) +
          (trailing ? eol : "");
        const formatted = await format(source);
        const lines = formatted.split(/\r?\n/);
        const idx = lines.indexOf("2");
        assert.deepEqual(lines.slice(idx - 1, idx + 2), ["1", "2", ";"]);
        assert.equal(await format(formatted), formatted);
      });
    }
  }

  for (const cmd of ["datalines", "lines"]) {
    it(`separates the terminator for ${cmd}`, async () => {
      await assertStable(
        wrap(cmd, ["1", "2;"], "run;\n"),
        `data test;\n  input id;\n  ${cmd};\n1\n2\n;\nrun;\n`,
      );
    });
  }

  for (const cmd of ["cards4", "datalines4"]) {
    it(`keeps the ;;;; terminator for ${cmd}`, async () => {
      await assertStable(
        wrap(cmd, ["1", "2", ";;;;"], "run;\n"),
        `data test;\n  input id;\n  ${cmd};\n1\n2\n;;;;\nrun;\n`,
      );
    });

    it(`preserves a trailing blank record for ${cmd}`, async () => {
      await assertStable(
        wrap(cmd, ["1", "2", "", ";;;;"], "run;\n"),
        `data test;\n  input id;\n  ${cmd};\n1\n2\n\n;;;;\nrun;\n`,
      );
    });
  }

  for (const [name, gap] of [
    ["one", [""]],
    ["two", ["", ""]],
  ] as const) {
    it(`collapses ${name} blank line(s) after the terminator to one, stably`, async () => {
      await assertStable(
        wrap("cards", ["1", ";", ...gap], "run;\n"),
        "data test;\n  input id;\n  cards;\n1\n;\n\nrun;\n",
      );
    });
  }

  it("adds no blank line when none follows the terminator", async () => {
    await assertStable(
      wrap("cards4", ["1", ";;;;"], "run;\n"),
      "data test;\n  input id;\n  cards4;\n1\n;;;;\nrun;\n",
    );
  });

  // Regression for #1892: formatting twice must not add a blank line before
  // the `proc` that follows cards data.
  for (const [name, cmd, end, gap] of [
    ["no blank line", "cards", ";", []],
    ["one blank line", "cards", ";", [""]],
    ["two blank lines", "cards", ";", ["", ""]],
    ["one blank line", "cards4", ";;;;", [""]],
  ] as const) {
    it(`keeps one blank line before proc after ${name} (${cmd})`, async () => {
      const source = [
        "data x;",
        "input a b;",
        `${cmd};`,
        "1 2",
        end,
        ...gap,
        "proc sort data=x;",
        "by a;",
        "run;",
        "",
      ].join("\n");
      const expected = `data x;\n  input a b;\n  ${cmd};\n1 2\n${end}\n\nproc sort data=x;\n  by a;\nrun;\n`;
      const once = await format(source);
      assert.equal(once, expected);
      assert.equal(await format(once), expected);
      assert.equal(await format(await format(once)), expected);
    });
  }

  it("formats multiple CARDS sections", async () => {
    await assertStable(
      "data a;\ninput id;\ncards;\n1\n;\nrun;\ndata b;\ninput x;\ncards;\n2\n3;\nrun;\n",
      "data a;\n  input id;\n  cards;\n1\n;\nrun;\n\ndata b;\n  input x;\n  cards;\n2\n3\n;\nrun;\n",
    );
  });
});
