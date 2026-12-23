// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { FileType, Uri, commands } from "vscode";

import { AxiosHeaders, AxiosResponse } from "axios";
import { expect } from "chai";
import * as sinon from "sinon";
import { StubbedInstance, stubInterface } from "ts-sinon";

import {
  Messages,
  SERVER_FOLDER_ID,
} from "../../../src/components/ContentNavigator/const";
import { ContentItem } from "../../../src/components/ContentNavigator/types";
import * as connection from "../../../src/connection";
import RestServerAdapter from "../../../src/connection/rest/RestServerAdapter";
import * as computeApi from "../../../src/connection/rest/api/compute";
import * as restCommon from "../../../src/connection/rest/common";

const sessionId = "session-123";
const serverFileUri = `/compute/sessions/${sessionId}/files/~fs~work~fs~report.sas`;
const serverDirectoryUri = `/compute/sessions/${sessionId}/files/~fs~work`;

const linksFor = (uri: string, directory = false) => [
  { method: "GET", rel: "self", href: uri, uri, type: "application/json" },
  ...(directory
    ? [
        {
          method: "GET",
          rel: "getDirectoryMembers",
          href: `${uri}/members`,
          uri: `${uri}/members`,
          type: "application/json",
        },
      ]
    : []),
  {
    method: "POST",
    rel: "createFile",
    href: `${uri}/files`,
    uri: `${uri}/files`,
    type: "application/json",
  },
  {
    method: "POST",
    rel: "makeDirectory",
    href: `${uri}/directories`,
    uri: `${uri}/directories`,
    type: "application/json",
  },
];

const fileProperties = (
  path: string,
  name: string,
  overrides: Record<string, unknown> = {},
) => ({
  links: linksFor(path, overrides.isDirectory === true),
  name,
  type: overrides.type ?? "file",
  modifiedTimeStamp: "2025-03-04T05:06:07Z",
  readOnly: false,
  isDirectory: false,
  ...overrides,
});

const response = <T>(data: T, etag = '"v1"'): AxiosResponse<T> => ({
  data,
  status: 200,
  statusText: "OK",
  headers: { etag },
  config: { headers: new AxiosHeaders() },
});

class TestableRestServerAdapter extends RestServerAdapter {
  setApi(api: ReturnType<typeof computeApi.FileSystemApi>) {
    this.fileSystemApi = api;
  }
  setSessionId(id: string) {
    this.sessionId = id;
  }
}

describe("RestServerAdapter user workflows", () => {
  let adapter: TestableRestServerAdapter;
  let api: StubbedInstance<ReturnType<typeof computeApi.FileSystemApi>>;

  const buildAdapter = (
    options: {
      root?: "CUSTOM" | "SYSTEM" | "USER";
      customPath?: string;
      showHiddenItems?: boolean;
      globals?: Record<string, string>;
    } = {},
  ) => {
    adapter = new TestableRestServerAdapter(
      options.customPath,
      options.root ?? "USER",
      options.globals ?? {},
      { showHiddenItems: options.showHiddenItems },
    );
    api = stubInterface<ReturnType<typeof computeApi.FileSystemApi>>();
    adapter.setApi(api);
    adapter.setSessionId(sessionId);
    return adapter;
  };

  const parentItem = (uri = serverDirectoryUri): ContentItem => ({
    id: uri,
    uid: "home-uid",
    name: "Home",
    type: "folder",
    uri,
    parentFolderUri: "",
    creationTimeStamp: 0,
    modifiedTimeStamp: 0,
    permission: { write: true, delete: true, addMember: true },
    links: linksFor(uri, true),
  });

  afterEach(() => sinon.restore());

  it("creates stable root items, and derives the root menu from navigation mode", async () => {
    buildAdapter({ root: "USER" });
    const roots = await adapter.getRootItems();
    const rootKeys = Object.keys(roots);

    expect(rootKeys).to.include("@sasServerRoot");
    expect(rootKeys).to.include("@myShortcuts");
    expect(roots["@sasServerRoot"].id).to.equal(SERVER_FOLDER_ID);
    expect(roots["@sasServerRoot"].permission).to.eql({
      write: false,
      delete: false,
      addMember: false,
    });
    expect((await adapter.getRootItems())["@sasServerRoot"]).to.equal(
      roots["@sasServerRoot"],
    );
    expect(api.getDirectoryMembers.notCalled).to.equal(true);

    buildAdapter({ root: "CUSTOM", customPath: "C:/Shared/Reports" });
    const customRoots = await adapter.getRootItems();
    expect(customRoots).not.to.have.property("@myShortcuts");
  });

  it("lists the configured custom root as Home and converts server paths to content items", async () => {
    buildAdapter({ root: "CUSTOM", customPath: "C:/Shared/Reports" });
    const root = (await adapter.getRootItems())["@sasServerRoot"];

    const homeItems = await adapter.getChildItems(root);
    expect(homeItems).to.have.length(1);
    expect(homeItems[0].name).to.equal("Reports");
    expect(homeItems[0].permission.write).to.equal(false);
    expect(homeItems[0].fileStat.type).to.equal(FileType.Directory);

    const parent = parentItem();
    api.getDirectoryMembers.resolves(
      response({
        count: 3,
        items: [
          fileProperties(`${parent.uri}/z.sas`, "z.sas"),
          fileProperties(`${parent.uri}/folder`, "folder", {
            isDirectory: true,
            type: "folder",
          }),
          fileProperties(`${parent.uri}/a.sas`, "a.sas", { readOnly: true }),
        ],
      }),
    );
    const children = await adapter.getChildItems(parent);

    expect(api.getDirectoryMembers.calledOnce).to.equal(true);
    expect(api.getDirectoryMembers.firstCall.args[0]).to.deep.include({
      sessionId,
      directoryPath: "~fs~work",
      limit: 100,
      start: 0,
      showAll: false,
    });
    expect(children.map((child) => child.name)).to.eql([
      "folder",
      "a.sas",
      "z.sas",
    ]);
    expect(children[0].fileStat.type).to.equal(FileType.Directory);
    expect(children[1].permission.write).to.equal(false);
    expect(children[2].permission.write).to.equal(true);
    expect(children[1].vscUri.scheme).to.equal("sasServer");
    expect(children[1].uid).to.equal("home-uid/2");
  });

  it("fetches all pages of directory members and preserves stable child identities", async () => {
    buildAdapter({ showHiddenItems: true });
    const parent = parentItem();
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      fileProperties(
        `${parent.uri}/file-${String(index).padStart(3, "0")}.sas`,
        `file-${String(index).padStart(3, "0")}.sas`,
      ),
    );
    const secondPage = [
      fileProperties(`${parent.uri}/file-100.sas`, "file-100.sas"),
    ];
    api.getDirectoryMembers
      .onFirstCall()
      .resolves(response({ count: 101, items: firstPage }));
    api.getDirectoryMembers
      .onSecondCall()
      .resolves(response({ count: 101, items: secondPage }));

    const children = await adapter.getChildItems(parent);

    expect(api.getDirectoryMembers.callCount).to.equal(2);
    expect(api.getDirectoryMembers.secondCall.args[0]).to.deep.include({
      start: 100,
      limit: 100,
      showAll: true,
    });
    expect(children).to.have.length(101);
    expect(
      children.find((child) => child.name === "file-100.sas").uid,
    ).to.equal("home-uid/100");
  });

  it("translates custom navigation 404s into admin- or user-facing guidance", async () => {
    buildAdapter({ root: "CUSTOM", customPath: "C:/Shared/Reports" });
    const customHome = { ...parentItem(), uri: "SAS_SERVER_HOME_DIRECTORY" };
    const notFound = Object.assign(new Error("Not found"), { status: 404 });
    api.getDirectoryMembers.rejects(notFound);

    let error: unknown;
    try {
      await adapter.getChildItems(customHome);
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).to.equal(
      Messages.FileNavigationRootUserError,
    );

    const session = {
      setup: sinon.stub().resolves(),
      sessionId: sinon.stub().returns(sessionId),
      onSessionLogFn: undefined,
      contextAttributes: sinon.stub().resolves({
        fileNavigationRoot: "CUSTOM",
        fileNavigationCustomRootPath: "C:/AdminRoot",
      }),
    };
    sinon.stub(connection, "getSession").returns(session as never);
    sinon.stub(computeApi, "FileSystemApi").returns(api);
    sinon.stub(restCommon, "getApiConfig").returns({} as never);
    api.getDirectoryMembers.onFirstCall().rejects(notFound);
    api.getDirectoryMembers.onSecondCall().rejects(notFound);
    const connect = adapter.connect();
    await connect;
    error = undefined;
    try {
      await adapter.getChildItems(customHome);
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).to.equal(
      Messages.FileNavigationRootAdminError,
    );
  });

  it("loads item properties and content through server URIs", async () => {
    buildAdapter();
    const properties = fileProperties("work~fs~report.sas", "report.sas");
    api.getFileorDirectoryProperties.resolves(response(properties));
    const item = await adapter.getItemOfUri(
      Uri.parse("sasServer:/report.sas?id=work%7Efs%7Ereport.sas"),
    );
    expect(api.getFileorDirectoryProperties.calledOnce).to.equal(true);
    expect(api.getFileorDirectoryProperties.firstCall.args[0]).to.deep.equal({
      sessionId,
      fileOrDirectoryPath: "work~fs~report.sas",
    });
    expect(item.name).to.equal("report.sas");
    expect(item.fileStat.type).to.equal(FileType.File);
    expect(item.permission.write).to.equal(true);

    const bytes = Buffer.from("proc print data=work.test; run;");
    api.getFileContentFromSystem.resolves(response(bytes, '"etag-2"') as never);
    const loadedBytes = await adapter.getContentOfItem(item);
    expect(Buffer.from(loadedBytes)).to.deep.equal(bytes);
    expect(api.getFileContentFromSystem.firstCall.args[0]).to.deep.equal({
      sessionId,
      filePath: "work~fs~report.sas",
    });
    expect(api.getFileContentFromSystem.firstCall.args[1]).to.deep.equal({
      responseType: "arraybuffer",
    });
  });

  it("uses fetched ETags for edits and refreshes the metadata when content changes", async () => {
    buildAdapter();
    api.getFileorDirectoryProperties.resolves(
      response(
        fileProperties("work~fs~report.sas", "report.sas"),
        '"etag-old"',
      ),
    );
    api.updateFileContentOnSystem.resolves(response(undefined, '"etag-new"'));
    const uri = Uri.parse("sasServer:/report.sas?id=work~fs~report.sas");
    const content = Buffer.from("new contents");

    await adapter.updateContentOfItem(uri, content);

    expect(api.updateFileContentOnSystem.calledOnce).to.equal(true);
    expect(api.updateFileContentOnSystem.firstCall.args[0]).to.deep.equal({
      sessionId,
      filePath: "work~fs~report.sas",
      body: content,
      ifMatch: '"etag-old"',
    });

    api.updateFileContentOnSystem.resolves(response(undefined));
    await adapter.updateContentOfItem(uri, Buffer.from("next contents"));
    expect(api.getFileorDirectoryProperties.calledOnce).to.equal(true);
    expect(api.updateFileContentOnSystem.secondCall.args[0].ifMatch).to.equal(
      '"etag-new"',
    );
  });

  it("returns false for delete failures and undefined for create/rename failures", async () => {
    buildAdapter();
    const item = {
      creationTimeStamp: 0,
      modifiedTimeStamp: 0,
      id: "work~fs~report.sas",
      uri: "work~fs~report.sas",
      name: "report.sas",
      links: linksFor("work~fs~report.sas"),
      fileStat: { type: FileType.File, ctime: 0, mtime: 0, size: 0 },
      permission: { write: true, delete: true, addMember: false },
    } as ContentItem;
    api.deleteFileOrDirectoryFromSystem.rejects(new Error("Forbidden"));
    expect(await adapter.deleteItem(item)).to.equal(false);

    api.createFileOrDirectory.rejects(new Error("Create failed"));
    expect(await adapter.createNewFolder(parentItem(), "new-folder")).to.equal(
      undefined,
    );

    api.updateFileOrDirectoryOnSystem.rejects(new Error("Rename failed"));
    expect(await adapter.renameItem(item, "renamed.sas")).to.equal(undefined);
  });

  it("reconnects after an unauthorized request and retries with the new session id", async () => {
    const sessionOne = {
      setup: sinon.stub().resolves(),
      sessionId: sinon.stub().returns("session-old"),
      onSessionLogFn: undefined,
      contextAttributes: sinon.stub().resolves({ allowDownload: "true" }),
    };
    const sessionTwo = {
      setup: sinon.stub().resolves(),
      sessionId: sinon.stub().returns("session-new"),
      onSessionLogFn: undefined,
      contextAttributes: sinon.stub().resolves({ allowDownload: "false" }),
    };
    const getSession = sinon
      .stub(connection, "getSession")
      .onFirstCall()
      .returns(sessionOne as never)
      .onSecondCall()
      .returns(sessionTwo as never);
    const setContext = sinon.stub(commands, "executeCommand").resolves();
    const fsApi = stubInterface<ReturnType<typeof computeApi.FileSystemApi>>();
    const requestedSessionIds: string[] = [];
    fsApi.getDirectoryMembers.callsFake(async (params) => {
      requestedSessionIds.push(params.sessionId);
      if (requestedSessionIds.length === 1) {
        throw Object.assign(new Error("Unauthorized"), { status: 401 });
      }
      return response({ count: 0, items: [] }) as never;
    });
    sinon.stub(computeApi, "FileSystemApi").returns(fsApi);
    sinon.stub(restCommon, "getApiConfig").returns({} as never);
    const reconnectingAdapter = new RestServerAdapter(undefined, "USER", {});

    await reconnectingAdapter.setup();
    const parent = parentItem();
    await reconnectingAdapter.getChildItems(parent);

    expect(getSession.callCount).to.equal(2);
    expect(sessionOne.setup.calledOnceWithExactly(true)).to.equal(true);
    expect(sessionTwo.setup.calledOnceWithExactly(true)).to.equal(true);
    expect(requestedSessionIds).to.eql(["session-old", "session-new"]);
    expect(
      setContext.calledWith("setContext", "SAS.allowDownload", true),
    ).to.equal(true);
    expect(
      setContext.calledWith("setContext", "SAS.allowDownload", false),
    ).to.equal(true);
  });
});
