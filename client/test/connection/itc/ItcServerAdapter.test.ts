// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { FileType, Uri } from "vscode";

import { expect } from "chai";
import proxyquire from "proxyquire";
import sinon from "sinon";

import {
  Messages,
  SERVER_FOLDER_ID,
} from "../../../src/components/ContentNavigator/const";
import {
  ContentItem,
  ContentSourceType,
} from "../../../src/components/ContentNavigator/types";

const customRootPath = "C:\\SAS Files";
const itemAtPath = (
  uri: string,
  name: string,
  category: number,
  extra = {},
) => ({
  category,
  creationTimeStamp: "2025-01-02T03:04:05Z",
  modifiedTimeStamp: "2025-02-03T04:05:06Z",
  name,
  parentFolderUri: "C:\\SAS Files",
  size: 23,
  uri,
  ...extra,
});

describe("ItcServerAdapter public workflows", () => {
  let executeRawCode: sinon.SinonStub;
  let onRunError: sinon.SinonStub;
  let ItcServerAdapter: new (
    rootPath: string | undefined,
    root: "CUSTOM" | "SYSTEM" | "USER" | undefined,
  ) => import("../../../src/components/ContentNavigator/types").ContentAdapter;

  const createAdapter = (
    root: "CUSTOM" | "SYSTEM" | "USER" | undefined = "USER",
  ) => new ItcServerAdapter(customRootPath, root);

  beforeEach(() => {
    executeRawCode = sinon
      .stub()
      .resolves(JSON.stringify({ success: true, data: [] }));
    onRunError = sinon.stub();
    const codeRunner = proxyquire.noCallThru()(
      "../../../src/connection/itc/ItcServerAdapter",
      {
        "./CodeRunner": { executeRawCode },
        "../../commands/run": { onRunError },
      },
    );
    ItcServerAdapter = codeRunner.default;
  });

  afterEach(() => sinon.restore());

  it("provides stable root folders and reports the local adapter as connected", async () => {
    const adapter = createAdapter();

    const first = await adapter.getRootItems();
    const second = await adapter.getRootItems();

    expect(Object.keys(first)).to.eql(["@sasServerRoot"]);
    expect(first).to.equal(second);
    expect(first["@sasServerRoot"].id).to.equal(SERVER_FOLDER_ID);
    expect(first["@sasServerRoot"].permission).to.eql({
      write: false,
      delete: false,
      addMember: false,
    });
    expect(adapter.connected()).to.equal(true);
    await adapter.connect("https://unused.example.test");
    expect(executeRawCode.notCalled).to.equal(true);
  });

  it("maps the server root response to a navigable home folder", async () => {
    const rootPath = "C:/SAS Files";
    executeRawCode.resolves(
      JSON.stringify({
        success: true,
        data: [
          itemAtPath(rootPath, "SAS Files", 0, { parentFolderUri: rootPath }),
        ],
      }),
    );
    const adapter = new ItcServerAdapter(rootPath, "CUSTOM");
    const root = (await adapter.getRootItems())["@sasServerRoot"];

    const children = await adapter.getChildItems(root);

    expect(executeRawCode.calledOnce).to.equal(true);
    expect(executeRawCode.firstCall.args[0]).to.contain(
      "$runner.GetChildItems($processed_path, $processed_fileNavigationCustomRootPath, $processed_fileNavigationRoot)",
    );
    expect(executeRawCode.firstCall.args[0]).to.contain("$processed_path");
    expect(executeRawCode.firstCall.args[0]).to.contain(rootPath);
    expect(children).to.have.length(1);
    expect(children[0].name).to.equal("SAS Files");
    expect(children[0].typeName).to.equal("folder");
    expect(children[0].fileStat.type).to.equal(FileType.Directory);
    expect(children[0].permission).to.eql({
      write: false,
      delete: false,
      addMember: true,
    });
  });

  it("surfaces an actionable error when a configured custom root cannot be read", async () => {
    executeRawCode.resolves(JSON.stringify({ success: false, data: [] }));
    const adapter = createAdapter("CUSTOM");
    const root = (await adapter.getRootItems())["@sasServerRoot"];

    let error: unknown;
    try {
      await adapter.getChildItems(root);
    } catch (caught) {
      error = caught;
    }

    expect(error).to.be.instanceOf(Error);
    expect((error as Error).message).to.equal(
      Messages.FileNavigationRootUserError,
    );
  });

  it("returns an empty root for a failed non-custom root lookup", async () => {
    executeRawCode.resolves(JSON.stringify({ success: false, data: [] }));
    const adapter = createAdapter("USER");
    const root = (await adapter.getRootItems())["@sasServerRoot"];

    expect(await adapter.getChildItems(root)).to.eql([]);
  });

  it("maps and sorts child folders before files while preserving server paths", async () => {
    executeRawCode.resolves(
      JSON.stringify({
        success: true,
        data: [
          itemAtPath("C:\\SAS Files\\zeta.sas", "zeta.sas", 1),
          itemAtPath("C:\\SAS Files\\Zulu", "Zulu", 0),
          itemAtPath("C:\\SAS Files\\Alpha", "Alpha", 0),
          itemAtPath("C:\\SAS Files\\alpha.sas", "alpha.sas", 2),
        ],
      }),
    );
    const adapter = createAdapter("CUSTOM");
    const parent: ContentItem = {
      id: "parent",
      uri: "C:\\SAS Files",
      name: "SAS Files",
      parentFolderUri: "C:\\",
      creationTimeStamp: 0,
      modifiedTimeStamp: 0,
      links: [
        {
          method: "GET",
          rel: "getDirectoryMembers",
          href: "C:\\SAS Files",
          uri: "C:\\SAS Files",
          type: "GET",
        },
      ],
      permission: { write: false, delete: false, addMember: true },
    };

    const children = await adapter.getChildItems(parent);

    expect(executeRawCode.firstCall.args[0]).to.contain("C:\\SAS Files");
    expect(children.map((child) => child.name)).to.eql([
      "Alpha",
      "Zulu",
      "alpha.sas",
      "zeta.sas",
    ]);
    expect(children[0].fileStat.type).to.equal(FileType.Directory);
    expect(children[0].permission.addMember).to.equal(true);
    expect(children[2].fileStat.type).to.equal(FileType.File);
    expect(children[2].permission.addMember).to.equal(false);
    expect(children[2].vscUri.scheme).to.equal(ContentSourceType.SASServer);
    expect(children[2].vscUri.query).to.contain("C:\\SAS Files\\alpha.sas");
  });

  it("returns no child entries when a directory request fails", async () => {
    executeRawCode.resolves(JSON.stringify({ success: false, data: [] }));
    const adapter = createAdapter();
    const parent = {
      id: "folder",
      uri: "C:\\SAS Files",
      name: "SAS Files",
      links: [
        {
          method: "GET",
          rel: "getDirectoryMembers",
          href: "C:\\SAS Files",
          uri: "C:\\SAS Files",
          type: "GET",
        },
      ],
    } as ContentItem;

    expect(await adapter.getChildItems(parent)).to.eql([]);
  });

  it("creates a file with base64 content and maps the returned item", async () => {
    executeRawCode.resolves(
      JSON.stringify({
        success: true,
        data: itemAtPath("C:\\SAS Files\\report.sas", "report.sas", 1),
      }),
    );
    const adapter = createAdapter();
    const parent = { uri: "C:\\SAS Files" } as ContentItem;
    const content = Buffer.from("data _null_; run;");

    const created = await adapter.createNewItem(parent, "report.sas", content);

    expect(executeRawCode.firstCall.args[0]).to.contain(
      "$runner.CreateFile($processed_folderPath, $processed_fileName, $processed_content)",
    );
    expect(executeRawCode.firstCall.args[0]).to.contain(
      content.toString("base64"),
    );
    expect(created.name).to.equal("report.sas");
    expect(created.fileStat.type).to.equal(FileType.File);
    expect(created.permission.write).to.equal(true);
  });

  it("returns no created item when the server rejects a create request", async () => {
    executeRawCode.resolves(
      JSON.stringify({ success: false, data: undefined }),
    );
    const adapter = createAdapter();

    expect(
      await adapter.createNewFolder(
        { uri: "C:\\SAS Files" } as ContentItem,
        "new folder",
      ),
    ).to.equal(undefined);
  });

  it("deletes files based on the server result and reports request failures", async () => {
    const adapter = createAdapter();
    const item = { uri: "C:\\SAS Files\\report.sas" } as ContentItem;
    executeRawCode.resolves(JSON.stringify({ success: true }));
    expect(await adapter.deleteItem(item)).to.equal(true);
    expect(executeRawCode.lastCall.args[0]).to.contain(
      "$runner.DeleteFile($processed_filePath)",
    );

    executeRawCode.onSecondCall().resolves(JSON.stringify({ success: false }));
    expect(await adapter.deleteItem(item)).to.equal(false);

    executeRawCode
      .onThirdCall()
      .rejects(new Error("PowerShell process failed"));
    expect(await adapter.deleteItem(item)).to.equal(undefined);
    expect(onRunError.calledOnce).to.equal(true);
  });

  it("renames and moves resources to the URIs returned by ITC", async () => {
    executeRawCode.resolves(
      JSON.stringify({
        success: true,
        data: itemAtPath("D:\\Shared\\renamed.sas", "renamed.sas", 1),
      }),
    );
    const adapter = createAdapter();
    const item = {
      uri: "C:\\SAS Files\\old.sas",
      name: "old.sas",
      parentFolderUri: "C:\\SAS Files",
    } as ContentItem;

    const renamed = await adapter.renameItem(item, "renamed.sas");
    expect(renamed.name).to.equal("renamed.sas");
    expect(executeRawCode.firstCall.args[0]).to.contain(
      "$runner.RenameFile($processed_oldPath,$processed_newPath,$processed_newName)",
    );
    expect(executeRawCode.firstCall.args[0]).to.contain("C:\\SAS Files");

    const movedUri = Uri.parse(
      "sasServer:/renamed.sas?id=D%3A%5CShared%5Crenamed.sas",
    );
    const moveResponse = itemAtPath(
      "D:\\Shared\\renamed.sas",
      "renamed.sas",
      1,
    );
    executeRawCode.resolves(
      JSON.stringify({ success: true, data: moveResponse }),
    );
    const moved = await adapter.moveItem(item, "D:\\Shared");
    expect(moved?.scheme).to.equal(movedUri.scheme);
    expect(executeRawCode.lastCall.args[0]).to.contain("D:\\Shared");
  });

  it("returns undefined when a rename or move is rejected", async () => {
    executeRawCode.resolves(JSON.stringify({ success: false }));
    const adapter = createAdapter();
    const item = {
      uri: "C:\\SAS Files\\old.sas",
      name: "old.sas",
      parentFolderUri: "C:\\SAS Files",
    } as ContentItem;

    expect(await adapter.renameItem(item, "renamed.sas")).to.equal(undefined);
    expect(await adapter.moveItem(item, "D:\\Shared")).to.equal(undefined);
  });

  it("passes updated bytes to the server", async () => {
    const adapter = createAdapter();
    const bytes = Buffer.from("updated contents");
    executeRawCode.onFirstCall().resolves(
      JSON.stringify({
        data: [itemAtPath("C:\\SAS Files\\report.sas", "report.sas", 1)],
      }),
    );
    executeRawCode.onSecondCall().resolves(JSON.stringify({ success: true }));

    await adapter.updateContentOfItem(
      Uri.parse("sasServer:/report.sas?id=C%3A%5CSAS%20Files%5Creport.sas"),
      bytes,
    );

    expect(executeRawCode.secondCall.args[0]).to.contain(
      "$runner.UpdateFile($processed_filePath, $processed_content)",
    );
    expect(executeRawCode.secondCall.args[0]).to.contain(
      bytes.toString("base64"),
    );
  });
});
