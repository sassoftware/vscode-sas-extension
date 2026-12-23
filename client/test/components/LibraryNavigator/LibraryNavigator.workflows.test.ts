// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  Disposable,
  FileType,
  Uri,
  commands,
  languages,
  window,
  workspace,
} from "vscode";

import { expect } from "chai";
import * as sinon from "sinon";

import { profileConfig } from "../../../src/commands/profile";
import LibraryNavigator from "../../../src/components/LibraryNavigator";
import LibraryAdapterFactory from "../../../src/components/LibraryNavigator/LibraryAdapterFactory";
import LibraryDataProvider from "../../../src/components/LibraryNavigator/LibraryDataProvider";
import PaginatedResultSet from "../../../src/components/LibraryNavigator/PaginatedResultSet";
import {
  LibraryAdapter,
  LibraryItem,
  LibraryType,
  TableType,
} from "../../../src/components/LibraryNavigator/types";
import { ConnectionType, ViyaProfile } from "../../../src/components/profile";
import * as connection from "../../../src/connection";
import { WebViewManager } from "../../../src/panels/WebviewManager";

const createLibrary = (
  id: string,
  extra: Partial<LibraryItem> = {},
): LibraryItem => ({
  id,
  uid: id,
  name: id,
  type: LibraryType,
  readOnly: false,
  ...extra,
});

const createTable = (
  id: string,
  library: string,
  extra: Partial<LibraryItem> = {},
): LibraryItem => ({
  id,
  uid: `${library}.${id}`,
  name: id,
  type: TableType,
  library,
  readOnly: false,
  ...extra,
});

type CommandHandler = (...args: unknown[]) => unknown;

describe("LibraryNavigator user workflows", () => {
  let handlers: Map<string, CommandHandler>;
  let subscriptions: Disposable[];
  let treeProvider: LibraryDataProvider;
  let treeChange: sinon.SinonSpy;
  let adapterFactory: sinon.SinonStub;
  let adapters: Array<LibraryAdapter>;
  let render: sinon.SinonStub;
  let deleteTables: sinon.SinonStub;
  let activeProfile: sinon.SinonStub;
  let profileByName: sinon.SinonStub;
  let configurationListener:
    | ((event: { affectsConfiguration(section: string): boolean }) => void)
    | undefined;

  const createAdapter = (
    libraries: LibraryItem[],
    tablesByLibrary: Record<string, LibraryItem[]> = {},
  ) => ({
    connect: sinon.stub().resolves(),
    setup: sinon.stub().resolves(),
    getLibraries: sinon.stub().resolves({ items: libraries, count: -1 }),
    getTables: sinon.stub().callsFake(async (library: LibraryItem) => ({
      items: tablesByLibrary[library.id] ?? [],
      count: -1,
    })),
    deleteTable: sinon.stub().resolves(),
    getColumns: sinon.stub().resolves({ items: [], count: -1 }),
    getRows: sinon.stub().resolves({ rows: [], count: 0 }),
    getRowsAsCSV: sinon.stub().resolves({ rows: [], count: 0 }),
    getTableRowCount: sinon.stub().resolves({
      rowCount: 0,
      maxNumberOfRowsToRead: 100,
    }),
  });

  const createHarness = (initialAdapters: LibraryAdapter[]) => {
    adapters = initialAdapters;
    handlers = new Map();
    configurationListener = undefined;
    treeChange = sinon.spy();

    const treeView = {
      selection: [] as LibraryItem[],
      onDidChangeVisibility: sinon
        .stub()
        .returns(new Disposable(() => undefined)),
    };
    const registerCommand = sinon
      .stub(commands, "registerCommand")
      .callsFake((id, callback) => {
        handlers.set(id, callback as CommandHandler);
        return new Disposable(() => handlers.delete(id));
      });
    void registerCommand;

    sinon.stub(window, "createTreeView").callsFake((_id, options) => {
      treeProvider = options.treeDataProvider as LibraryDataProvider;
      treeProvider.onDidChangeTreeData(treeChange);
      return treeView as never;
    });
    sinon
      .stub(languages, "registerDocumentDropEditProvider")
      .returns(new Disposable(() => undefined));
    sinon.stub(workspace, "onDidChangeConfiguration").callsFake((listener) => {
      configurationListener = listener as typeof configurationListener;
      return new Disposable(() => undefined);
    });
    sinon.stub(LibraryDataProvider.prototype, "getSubscriptions").returns([]);
    deleteTables = sinon
      .stub(LibraryDataProvider.prototype, "deleteTables")
      .callsFake(async () => treeChange());
    adapterFactory = sinon
      .stub(LibraryAdapterFactory.prototype, "create")
      .callsFake(() => adapters.shift());
    render = sinon.stub(WebViewManager.prototype, "render");
    activeProfile = sinon
      .stub(profileConfig, "getActiveProfile")
      .returns("default");
    profileByName = sinon.stub(profileConfig, "getProfileByName").returns({
      connectionType: ConnectionType.Rest,
      endpoint: "https://sas.example.test",
    } as never);

    const navigator = new LibraryNavigator({
      extensionUri: Uri.file("C:/extension"),
    } as never);
    subscriptions = navigator.getSubscriptions();

    return { navigator, treeView };
  };

  afterEach(() => {
    subscriptions?.forEach((subscription) => subscription.dispose());
    sinon.restore();
  });

  it("loads and sorts libraries, then loads and sorts tables when a library expands", async () => {
    const adapter = createAdapter(
      [
        createLibrary("WORK"),
        createLibrary("SASHELP"),
        createLibrary("SASUSER"),
      ],
      {
        WORK: [createTable("ZEBRA", "WORK"), createTable("ALPHA", "WORK")],
      },
    );
    createHarness([adapter as unknown as LibraryAdapter]);

    const libraries = await treeProvider.getChildren();
    const work = libraries.find((library) => library.id === "WORK")!;
    const tables = await treeProvider.getChildren(work);

    expect(libraries.map((library) => library.id)).to.eql([
      "SASHELP",
      "SASUSER",
      "WORK",
    ]);
    expect(libraries.every((library) => library.type === LibraryType)).to.equal(
      true,
    );
    expect(tables.map((table) => table.id)).to.eql(["ALPHA", "ZEBRA"]);
    expect(tables.every((table) => table.library === "WORK")).to.equal(true);
    expect(adapter.setup.callCount).to.equal(2);
    expect(adapter.getLibraries.calledOnce).to.equal(true);
    expect(
      adapter.getTables.calledOnceWithExactly(work, 0, sinon.match.number),
    ).to.equal(true);
  });

  it("creates tree items that expand libraries and route table activation to viewTable", async () => {
    const adapter = createAdapter([createLibrary("WORK")]);
    createHarness([adapter]);
    const library = createLibrary("WORK");
    const table = createTable("SALES", "WORK");

    const libraryTreeItem = treeProvider.getTreeItem(library) as {
      collapsibleState: number;
      contextValue: string;
    };
    const tableTreeItem = treeProvider.getTreeItem(table) as {
      collapsibleState: number;
      command: { command: string; arguments: unknown[] };
      contextValue: string;
    };

    expect(libraryTreeItem.collapsibleState).to.equal(1);
    expect(libraryTreeItem.contextValue).to.equal("library-actionable");
    expect(tableTreeItem.collapsibleState).to.equal(0);
    expect(tableTreeItem.contextValue).to.equal("table-actionable");
    expect(tableTreeItem.command.command).to.equal("SAS.viewTable");
    expect(tableTreeItem.command.arguments[0]).to.equal(table);
  });

  it("replaces the library adapter and fires tree change when refresh is requested", async () => {
    const firstAdapter = createAdapter([createLibrary("WORK")]);
    const replacementAdapter = createAdapter([createLibrary("SASHELP")]);
    createHarness([firstAdapter, replacementAdapter]);

    await handlers.get("SAS.refreshLibraries")!();

    expect(adapterFactory.calledTwice).to.equal(true);
    expect(treeChange.calledOnce).to.equal(true);
    expect(
      (await treeProvider.getChildren()).map((library) => library.id),
    ).to.eql(["SASHELP"]);
  });

  it("refreshes the adapter after connection-profile settings change", async () => {
    const firstAdapter = createAdapter([]);
    const replacementAdapter = createAdapter([createLibrary("WORK")]);
    const snapshot = sinon.stub(profileConfig, "getActiveProfileSnapshot");
    const initialProfile: ViyaProfile = {
      connectionType: ConnectionType.Rest,
      endpoint: "https://sas.example.test",
    };
    snapshot.returns({ name: "default", profile: initialProfile });
    createHarness([firstAdapter, replacementAdapter]);

    snapshot.returns({
      name: "default",
      profile: { ...initialProfile, endpoint: "https://other.example.test" },
    });
    await configurationListener!({
      affectsConfiguration: (section) => section === "SAS.connectionProfiles",
    });
    await configurationListener!({ affectsConfiguration: () => false });

    expect(adapterFactory.calledTwice).to.equal(true);
    expect(treeChange.calledOnce).to.equal(true);
  });

  it("opens a table viewer with the item and paging callbacks supplied by the registered command", async () => {
    const adapter = createAdapter([]);
    createHarness([adapter]);
    const table = createTable("SALES", "WORK");
    const contextAttributes = sinon.stub().resolves({ allowDownload: "true" });
    const getSession = sinon
      .stub(connection, "getSession")
      .returns({ contextAttributes } as never);
    const queryForData = sinon.stub().resolves({
      data: { rows: [], count: 0 },
    });
    const paginator = new PaginatedResultSet(queryForData);
    const fetchColumns = sinon.stub().returns([]);

    await handlers.get("SAS.viewTable")!(table, paginator, fetchColumns);

    expect(render.calledOnce).to.equal(true);
    expect(getSession.calledOnce).to.equal(true);
    expect(contextAttributes.calledOnce).to.equal(true);
    expect(render.firstCall.args[0]).to.have.property("refreshData");
    expect(render.firstCall.args[1]).to.equal(table.uid);
  });

  it("requires delete confirmation before deleting the currently selected tables", async () => {
    const adapter = createAdapter([]);
    const { treeView } = createHarness([adapter]);
    const selected = [createTable("A", "WORK"), createTable("B", "WORK")];
    treeView.selection.push(...selected);
    const showWarning = sinon
      .stub(window, "showWarningMessage")
      .resolves("Delete" as never);

    await handlers.get("SAS.deleteTable")!(selected[0]);

    expect(showWarning.calledOnce).to.equal(true);
    expect(deleteTables.calledOnceWithExactly(selected)).to.equal(true);
    expect(treeChange.calledOnce).to.equal(true);
  });

  it("does not delete tables when the user cancels the confirmation", async () => {
    const adapter = createAdapter([]);
    const { treeView } = createHarness([adapter]);
    const selected = [createTable("A", "WORK")];
    treeView.selection.push(...selected);
    const showWarning = sinon
      .stub(window, "showWarningMessage")
      .resolves(undefined);

    await handlers.get("SAS.deleteTable")!(selected[0]);

    expect(showWarning.calledOnce).to.equal(true);
    expect(deleteTables.notCalled).to.equal(true);
  });

  it("surfaces provider errors from table deletion to the user", async () => {
    const adapter = createAdapter([]);
    const { treeView } = createHarness([adapter]);
    const selected = [createTable("A", "WORK")];
    treeView.selection.push(...selected);
    sinon.stub(window, "showWarningMessage").resolves("Delete" as never);
    deleteTables.rejects(new Error("Delete failed"));
    const showError = sinon.stub(window, "showErrorMessage").resolves();

    await handlers.get("SAS.deleteTable")!(selected[0]);

    expect(showError.calledOnce).to.equal(true);
    expect(showError.firstCall.args[0]).to.equal("Delete failed");
  });

  it("reports table property lookup failures without rendering a broken panel", async () => {
    const adapter = createAdapter([]);
    createHarness([adapter]);
    sinon
      .stub(LibraryDataProvider.prototype, "getTableInfo")
      .rejects(new Error("Properties unavailable"));
    const showError = sinon.stub(window, "showErrorMessage").resolves();

    await handlers.get("SAS.showTableProperties")!(
      createTable("SALES", "WORK"),
    );

    expect(showError.calledOnce).to.equal(true);
    expect(showError.firstCall.args[0]).to.equal(
      "Failed to load table properties: Properties unavailable",
    );
    expect(render.notCalled).to.equal(true);
  });
});
