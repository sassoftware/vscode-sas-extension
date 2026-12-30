// Copyright © 2022, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { TextDocument } from "vscode-languageserver-textdocument";

import { assert } from "chai";
import { describe, it } from "mocha";

import { LanguageServiceProvider } from "../../src/sas/LanguageServiceProvider";

describe("Selected option completions", () => {
  const statementCases = [
    {
      name: "hides standalone options before a partial option",
      text: "proc sort data=sashelp.class NoDupKey nod|",
      hidden: ["DATA=", "NODUPKEY"],
    },
    {
      name: "hides assignments after the cursor",
      text: "proc sort |data=sashelp.class out=work.a;",
      hidden: ["DATA=", "OUT="],
    },
    {
      name: "hides standalone options after the cursor across lines",
      text: "proc sort |data=sashelp.class\n nodupkey;",
      hidden: ["DATA=", "NODUPKEY"],
    },
    {
      name: "does not hide options from neighboring statements",
      text: "proc sort nodupkey;\nproc sort |;\nproc sort data=a out=b;",
      hidden: [],
    },
    {
      name: "does not treat option values or quoted text as standalone options",
      text: 'proc sort data=nodupkey label="out=work.a; nodupkey" |;',
      hidden: ["DATA="],
    },
    {
      name: "does not treat comments as standalone options",
      text: "proc sort /* nodupkey; out=work.a */ |;",
      hidden: [],
    },
    {
      name: "keeps an assignment option available while typing its name",
      text: "proc sort data|;",
      hidden: [],
    },
    {
      name: "keeps the standalone option being edited available",
      text: "proc sort nod|upkey;",
      hidden: [],
    },
    {
      name: "keeps the assignment option being edited available",
      text: "proc sort da|ta=names;",
      hidden: [],
    },
    {
      name: "still hides a separate occurrence of the standalone option being edited",
      text: "proc sort nodupkey nod|upkey;",
      hidden: ["NODUPKEY"],
    },
    {
      name: "still hides a separate occurrence of the assignment option being edited",
      text: "proc sort data=old da|ta=new;",
      hidden: ["DATA="],
    },
    {
      name: "keeps standalone options available after quoted and grouped values",
      text: 'proc sort label="value" nodupkey other=(value) |;',
      hidden: ["NODUPKEY", "OTHER="],
    },
  ];

  for (const testCase of statementCases) {
    it(testCase.name, async () => {
      const offset = testCase.text.indexOf("|");
      const document = TextDocument.create(
        "selected_statement_options.sas",
        "sas",
        1,
        testCase.text.replace("|", ""),
      );
      const languageServer = new LanguageServiceProvider(document);
      const options = ["DATA=", "OUT=", "NODUPKEY", "OTHER="];
      languageServer.syntaxProvider.lexer.syntaxDb.getProcedureOptions = (
        _procName,
        callback,
      ) => {
        callback(options);
        return undefined;
      };

      const completion =
        await languageServer.completionProvider.getCompleteItems({
          textDocument: { uri: document.uri },
          position: document.positionAt(offset),
        });
      assert.isDefined(completion);
      const labels = (completion?.items || []).map((item) =>
        String(item.label).toUpperCase(),
      );
      assert.sameMembers(
        labels,
        options.filter((option) => !testCase.hidden.includes(option)),
      );
    });
  }

  it("does not treat TABLES variables as standalone options", async () => {
    const text = "proc freq;\ntables missing / |;";
    const document = TextDocument.create(
      "tables_variable_options.sas",
      "sas",
      1,
      text.replace("|", ""),
    );
    const languageServer = new LanguageServiceProvider(document);
    languageServer.syntaxProvider.lexer.syntaxDb.getProcedureStatementOptions =
      (
        _procName: string,
        _stmtName: string,
        callback: (data: string[]) => void,
      ) => {
        callback(["MISSING", "CHISQ"]);
        return undefined;
      };

    const completion = await languageServer.completionProvider.getCompleteItems(
      {
        textDocument: { uri: document.uri },
        position: document.positionAt(text.indexOf("|")),
      },
    );

    const labels = (completion?.items || []).map((item) =>
      String(item.label).toUpperCase(),
    );
    assert.include(labels, "MISSING");
    assert.include(labels, "CHISQ");
  });

  it("keeps repeatable DESCENDING available in a BY statement", async () => {
    const text = "proc means;\nby descending height notsorted |;";
    const document = TextDocument.create(
      "repeatable_by_option.sas",
      "sas",
      1,
      text.replace("|", ""),
    );
    const languageServer = new LanguageServiceProvider(document);
    languageServer.syntaxProvider.lexer.syntaxDb.getProcedureStatementOptions =
      (
        _procName: string,
        _stmtName: string,
        callback: (data: string[]) => void,
      ) => {
        callback(["DESCENDING", "NOTSORTED"]);
        return undefined;
      };

    const completion = await languageServer.completionProvider.getCompleteItems(
      {
        textDocument: { uri: document.uri },
        position: document.positionAt(text.indexOf("|")),
      },
    );

    const labels = (completion?.items || []).map((item) =>
      String(item.label).toUpperCase(),
    );
    assert.include(labels, "DESCENDING");
    assert.notInclude(labels, "NOTSORTED");
  });

  const groupCases = [
    {
      name: "hides assignments after the cursor in the current group",
      statement: "datalabelattrs=(|color=red) markerattrs=(size=10);",
      available: ["SIZE="],
      hidden: ["COLOR="],
    },
    {
      name: "hides standalone options after the cursor only in the current group",
      statement: "datalabelattrs=(|filled) markerattrs=(color=red);",
      available: ["COLOR="],
      hidden: ["FILLED"],
    },
    {
      name: "hides parent assignments after the cursor without leaking child options",
      statement: "|markerattrs=(color=red) datalabelattrs=(size=10);",
      available: ["COLOR=", "SIZE="],
      hidden: ["MARKERATTRS=", "DATALABELATTRS="],
    },
    {
      name: "keeps COLOR available in a sibling option group",
      statement: "markerattrs=(color=red) datalabelattrs=( ",
      available: ["COLOR="],
      hidden: [],
    },
    {
      name: "hides COLOR already assigned in the current group",
      statement: "datalabelattrs=(CoLoR=red ",
      available: ["SIZE="],
      hidden: ["COLOR="],
    },
    {
      name: "keeps parent options available in a deeper group",
      statement: "datalabelattrs=(color=red nested=( ",
      available: ["COLOR="],
      hidden: [],
    },
    {
      name: "restores parent assignments after leaving a deeper group",
      statement: "datalabelattrs=(color=red nested=(size=10) ",
      available: ["SIZE="],
      hidden: ["COLOR="],
    },
    {
      name: "does not leak child assignments into the top-level statement",
      statement: "markerattrs=(color=red) ",
      available: ["COLOR=", "DATALABELATTRS="],
      hidden: ["MARKERATTRS="],
    },
    {
      name: "ignores parentheses and assignments inside escaped quoted text",
      statement:
        'markerattrs=(color=red) datalabelattrs=(label="a ""quoted"" )( size=10;" ',
      available: ["COLOR=", "SIZE="],
      hidden: ["LABEL="],
    },
    {
      name: "ignores parentheses and assignments inside comments",
      statement: "datalabelattrs=(color=red /* )( size=10; */ ",
      available: ["SIZE="],
      hidden: ["COLOR="],
    },
  ];

  for (const testCase of groupCases) {
    it(testCase.name, async () => {
      const text = `proc sgplot;\nscatter x=x y=y / ${testCase.statement}`;
      const document = TextDocument.create(
        "selected_group_options.sas",
        "sas",
        1,
        text.replace("|", ""),
      );
      const languageServer = new LanguageServiceProvider(document);
      const options = [
        "COLOR=",
        "SIZE=",
        "LABEL=",
        "MARKERATTRS=",
        "DATALABELATTRS=",
        "FILLED",
      ];
      const syntaxDb = languageServer.syntaxProvider.lexer.syntaxDb;
      syntaxDb.getProcedureStatementSubOptions = (
        _procName,
        _stmtName,
        _optName,
        callback,
      ) => {
        callback(options);
        return undefined;
      };
      syntaxDb.getProcedureStatementOptions = (
        _procName,
        _stmtName,
        callback,
      ) => {
        callback(options);
        return undefined;
      };

      const completion =
        await languageServer.completionProvider.getCompleteItems({
          textDocument: { uri: document.uri },
          position: document.positionAt(
            text.includes("|") ? text.indexOf("|") : text.length,
          ),
        });
      assert.isDefined(completion);
      const labels = (completion?.items || []).map((item) =>
        String(item.label).toUpperCase(),
      );
      assert.includeMembers(labels, testCase.available);
      for (const hidden of testCase.hidden) {
        assert.notInclude(labels, hidden);
      }
    });
  }

  it("does not suggest options already assigned in the current PROC statement", async () => {
    const text = "proc scoreaccel sessref=mysess sess";
    const document = TextDocument.create(
      "selected_options.sas",
      "sas",
      1,
      text,
    );
    const languageServer = new LanguageServiceProvider(document);
    languageServer.syntaxProvider.lexer.syntaxDb.getProcedureOptions = (
      _procName: string,
      callback: (data?: string[]) => void,
    ) => {
      callback(["SESSREF=", "OTHER="]);
      return undefined;
    };

    const completion = await languageServer.completionProvider.getCompleteItems(
      {
        textDocument: { uri: document.uri },
        position: document.positionAt(text.length),
      },
    );

    const labels = (completion?.items || []).map((item) =>
      String(item.label).toUpperCase(),
    );
    assert.notInclude(labels, "SESSREF=");
    assert.include(labels, "OTHER=");
  });

  it("does not treat a name-literal suffix as a standalone option", async () => {
    const text = "proc means data='my data'n |;";
    const document = TextDocument.create(
      "name_literal_options.sas",
      "sas",
      1,
      text.replace("|", ""),
    );
    const languageServer = new LanguageServiceProvider(document);
    languageServer.syntaxProvider.lexer.syntaxDb.getProcedureOptions = (
      _procName: string,
      callback: (data?: string[]) => void,
    ) => {
      callback(["DATA=", "N"]);
      return undefined;
    };

    const completion = await languageServer.completionProvider.getCompleteItems(
      {
        textDocument: { uri: document.uri },
        position: document.positionAt(text.indexOf("|")),
      },
    );

    const labels = (completion?.items || []).map((item) =>
      String(item.label).toUpperCase(),
    );
    assert.notInclude(labels, "DATA=");
    assert.include(labels, "N");
  });

  it("ignores quotes in card data and embedded code before the current PROC", async () => {
    const text = [
      "proc python;",
      "submit;",
      `print("O'Brien")`,
      "endsubmit;",
      "run;",
      "data _null_;",
      "input name $;",
      "datalines;",
      "O'Brien",
      ";",
      "proc sort |nodupkey;",
    ].join("\n");
    const document = TextDocument.create(
      "non_code_option_scan.sas",
      "sas",
      1,
      text.replace("|", ""),
    );
    const languageServer = new LanguageServiceProvider(document);
    const styles = Array.from({ length: document.lineCount }, (_, line) =>
      languageServer.syntaxProvider.getSyntax(line).map((token) => token.style),
    ).flat();
    assert.include(styles, "embedded-code");
    assert.include(styles, "cards-data");
    languageServer.syntaxProvider.lexer.syntaxDb.getProcedureOptions = (
      _procName: string,
      callback: (data?: string[]) => void,
    ) => {
      callback(["NODUPKEY", "OTHER="]);
      return undefined;
    };

    const completion = await languageServer.completionProvider.getCompleteItems(
      {
        textDocument: { uri: document.uri },
        position: document.positionAt(text.indexOf("|")),
      },
    );

    const labels = (completion?.items || []).map((item) =>
      String(item.label).toUpperCase(),
    );
    assert.notInclude(labels, "NODUPKEY");
    assert.include(labels, "OTHER=");
  });
});
