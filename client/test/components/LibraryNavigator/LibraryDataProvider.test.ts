import { TreeItemCollapsibleState, Uri, commands, l10n } from "vscode";

import { AxiosResponse } from "axios";
import { expect } from "chai";
import * as sinon from "sinon";

import LibraryDataProvider from "../../../src/components/LibraryNavigator/LibraryDataProvider";
import LibraryModel from "../../../src/components/LibraryNavigator/LibraryModel";
import {
  DefaultRecordLimit,
  Icons,
  Messages,
} from "../../../src/components/LibraryNavigator/const";
import { LibraryItem } from "../../../src/components/LibraryNavigator/types";
import RestLibraryAdapter from "../../../src/connection/rest/RestLibraryAdapter";
import { DataAccessApi } from "../../../src/connection/rest/api/compute";
import { getApiConfig } from "../../../src/connection/rest/common";

class MockRestLibraryAdapter extends RestLibraryAdapter {
  constructor(api: ReturnType<typeof DataAccessApi>) {
    super();
    this.dataAccessApi = api;
    this.sessionId = "1234";
  }
}

class MockLibraryModel extends LibraryModel {
  constructor(api: ReturnType<typeof DataAccessApi>) {
    super(new MockRestLibraryAdapter(api));
  }
}

const dataAccessApi = () => {
  const apiConfig = getApiConfig();
  apiConfig.baseOptions.baseURL = "https://test.local";
  return DataAccessApi(apiConfig);
};

const libraryDataProvider = (
  api: ReturnType<typeof DataAccessApi> = dataAccessApi(),
) =>
  new LibraryDataProvider(
    new MockLibraryModel(api),
    Uri.from({ scheme: "file" }),
  );

describe("LibraryDataProvider", async function () {
  it("getSubscriptions - registers a command that returns the session ID", async () => {
    const provider = libraryDataProvider();
    const getSessionIdStub = sinon
      .stub(provider, "getSessionId")
      .returns("1234");
    const registerCommand = sinon
      .stub(commands, "registerCommand")
      .returns({ dispose: () => {} });
    let subscriptions: ReturnType<typeof provider.getSubscriptions>;
    try {
      subscriptions = provider.getSubscriptions();
    } finally {
      registerCommand.restore();
    }

    const getSessionIdRegistration = registerCommand
      .getCalls()
      .find((call) => call.args[0] === "SAS.getSessionId");
    expect(getSessionIdRegistration).to.not.equal(undefined);

    const sessionId = getSessionIdRegistration.args[1]();

    expect(sessionId).to.equal("1234");
    expect(getSessionIdStub.calledOnce).to.equal(true);
    subscriptions.forEach((subscription) => subscription.dispose());
  });

  it("getChildren - returns an empty array when no adapter is specified", async () => {
    const libraryDataProvider = new LibraryDataProvider(
      new LibraryModel(undefined),
      Uri.from({ scheme: "file" }),
    );
    const children = await libraryDataProvider.getChildren();

    expect(children.length).to.equal(0);
  });

  it("getChildren - returns tables with a content item", async () => {
    const library: LibraryItem = {
      uid: "lib",
      id: "lib",
      name: "lib",
      type: "library",
      readOnly: false,
    };

    const api = dataAccessApi();
    const getTablesStub = sinon.stub(api, "getTables");
    getTablesStub
      .withArgs({
        sessionId: "1234",
        libref: library.id,
        limit: DefaultRecordLimit,
        start: 0,
      })
      .resolves({
        data: {
          items: [
            {
              id: "table",
              name: "table",
            },
          ],
          count: 0,
        },
      } as AxiosResponse);

    const provider = libraryDataProvider(api);
    const children = await provider.getChildren(library);

    expect(children[0]).to.deep.equal({
      library: library.id,
      uid: `${library.id}.table`,
      id: "table",
      name: "table",
      type: "table",
      readOnly: library.readOnly,
    });
    getTablesStub.restore();
  });

  it("getChildren - returns libraries without content item", async () => {
    const api = dataAccessApi();
    // One call to get libraries
    const getLibrariesStub = sinon.stub(api, "getLibraries").resolves({
      data: {
        items: [
          {
            id: "library",
            name: "library",
          },
        ],
        count: 0,
      },
    } as AxiosResponse);

    // One to get library summary
    const getLibrarySummaryStub = sinon
      .stub(api, "getLibrarySummary")
      .resolves({
        data: {
          readOnly: true,
        },
      } as AxiosResponse);

    const provider = libraryDataProvider(api);
    const children = await provider.getChildren();

    expect(children[0]).to.deep.equal({
      library: undefined,
      uid: `.library`,
      id: "library",
      name: "library",
      type: "library",
      readOnly: true,
    });

    getLibrariesStub.restore();
    getLibrarySummaryStub.restore();
  });

  it("getLibraries - uses the requested session and filters by library", async () => {
    const api = dataAccessApi();
    const getLibrariesStub = sinon.stub(api, "getLibraries").resolves({
      data: {
        items: [
          { id: "_TEMP1", name: "_TEMP1" },
          { id: "OTHER", name: "OTHER" },
        ],
        count: 0,
      },
    } as AxiosResponse);
    const getLibrarySummaryStub = sinon
      .stub(api, "getLibrarySummary")
      .resolves({ data: { readOnly: false } } as AxiosResponse);
    const provider = libraryDataProvider(api);

    const libraries = await provider.getLibraries({
      sessionId: "external-session",
      filter: "_TEMP1",
    });

    expect(libraries).to.have.length(1);
    expect(libraries[0].id).to.equal("_TEMP1");
    expect(getLibrariesStub.calledOnce).to.equal(true);
    expect(getLibrariesStub.firstCall.args[0]).to.include({
      sessionId: "external-session",
    });
    expect(
      getLibrarySummaryStub
        .getCalls()
        .every((call) => call.args[0].sessionId === "external-session"),
    ).to.equal(true);
  });

  it("createLibrary - delegates the request using the requested session", async () => {
    const api = dataAccessApi();
    const createLibraryStub = sinon.stub(api, "createLibrary").resolves();
    const provider = libraryDataProvider(api);

    await provider.createLibrary({
      sessionId: "external-session",
      engine: "V9",
      name: "_TEMP1",
      path: "/clinical/table.sas7bdat",
    });

    expect(
      createLibraryStub.calledOnceWithExactly({
        sessionId: "external-session",
        libraryRequest: {
          engine: "V9",
          name: "_TEMP1",
          path: "/clinical/table.sas7bdat",
        },
      }),
    ).to.equal(true);
  });

  it("getTreeItem - returns table tree item", async () => {
    const item: LibraryItem = {
      uid: "test",
      id: "test",
      name: "test",
      type: "table",
      readOnly: false,
    };

    const provider = libraryDataProvider();
    const treeItem = await provider.getTreeItem(item);
    expect(treeItem.id).to.equal(item.id);
    expect(Object.values(treeItem.iconPath)[0].path).to.contain(
      Icons.DataSet.light,
    );
    expect(treeItem.contextValue).to.contain("table-actionable");
    expect(treeItem.collapsibleState).to.equal(TreeItemCollapsibleState.None);
    expect(treeItem.command).to.contain({ command: "SAS.viewTable" });
  });

  it("getTreeItem - returns read only library", async () => {
    const item: LibraryItem = {
      uid: "test",
      id: "test",
      name: "test",
      type: "library",
      readOnly: true,
    };

    const provider = libraryDataProvider();
    const treeItem = await provider.getTreeItem(item);
    expect(treeItem.id).to.equal(item.id);
    expect(Object.values(treeItem.iconPath)[0].path).to.contain(
      Icons.ReadOnlyLibrary.light,
    );
    expect(treeItem.contextValue).to.contain("library-readonly");
    expect(treeItem.collapsibleState).to.equal(
      TreeItemCollapsibleState.Collapsed,
    );
    expect(treeItem.command === undefined).to.equal(true);
  });

  it("getTreeItem - returns regular library", async () => {
    const item: LibraryItem = {
      uid: "test",
      id: "test",
      name: "test",
      type: "library",
      readOnly: false,
    };

    const provider = libraryDataProvider();
    const treeItem = await provider.getTreeItem(item);
    expect(treeItem.id).to.equal(item.id);
    expect(Object.values(treeItem.iconPath)[0].path).to.contain(
      Icons.Library.light,
    );
    expect(treeItem.contextValue).to.contain("library-actionable");
    expect(treeItem.collapsibleState).to.equal(
      TreeItemCollapsibleState.Collapsed,
    );
    expect(treeItem.command === undefined).to.equal(true);
  });

  it("getTreeItem - returns work library", async () => {
    const item: LibraryItem = {
      uid: "WORK",
      id: "WORK",
      name: "WORK",
      type: "library",
      readOnly: false,
    };

    const provider = libraryDataProvider();
    const treeItem = await provider.getTreeItem(item);
    expect(treeItem.id).to.equal(item.id);
    expect(Object.values(treeItem.iconPath)[0].path).to.contain(
      Icons.WorkLibrary.light,
    );
    expect(treeItem.contextValue).to.contain("library-actionable");
    expect(treeItem.collapsibleState).to.equal(
      TreeItemCollapsibleState.Collapsed,
    );
    expect(treeItem.command === undefined).to.equal(true);
  });

  it("deleteTables - deletes a single table successfully", async () => {
    const items: LibraryItem[] = [
      {
        uid: "test",
        id: "test",
        name: "test",
        type: "table",
        readOnly: false,
        library: "lib",
      },
    ];

    const api = dataAccessApi();
    const deleteTableStub = sinon.stub(api, "deleteTable");

    const provider = libraryDataProvider(api);
    await provider.deleteTables(items);
    expect(deleteTableStub.calledOnce).to.equal(true);
    deleteTableStub.restore();
  });

  it("deleteTables - fails with error message for single table", async () => {
    const items: LibraryItem[] = [
      {
        uid: "test",
        id: "test",
        name: "test",
        type: "table",
        readOnly: false,
        library: "lib",
      },
    ];

    const api = dataAccessApi();
    const deleteTableStub = sinon.stub(api, "deleteTable");
    deleteTableStub.throwsException(new Error());

    const provider = libraryDataProvider(api);
    try {
      await provider.deleteTables(items);
    } catch (error) {
      expect(error.message).to.equal(
        new Error(l10n.t(Messages.TableDeletionError, { tableName: "test" }))
          .message,
      );
    }

    deleteTableStub.restore();
  });

  it("deleteTables - deletes multiple tables successfully", async () => {
    const items: LibraryItem[] = [
      {
        uid: "lib.table1",
        id: "table1",
        name: "table1",
        type: "table",
        readOnly: false,
        library: "lib",
      },
      {
        uid: "lib.table2",
        id: "table2",
        name: "table2",
        type: "table",
        readOnly: false,
        library: "lib",
      },
    ];

    const api = dataAccessApi();
    const deleteTableStub = sinon.stub(api, "deleteTable");

    const provider = libraryDataProvider(api);
    await provider.deleteTables(items);

    expect(deleteTableStub.callCount).to.equal(2);
    deleteTableStub.restore();
  });

  it("deleteTables - reports failures when some tables fail to delete", async () => {
    const items: LibraryItem[] = [
      {
        uid: "lib.table1",
        id: "table1",
        name: "table1",
        type: "table",
        readOnly: false,
        library: "lib",
      },
      {
        uid: "lib.table2",
        id: "table2",
        name: "table2",
        type: "table",
        readOnly: false,
        library: "lib",
      },
      {
        uid: "lib.table3",
        id: "table3",
        name: "table3",
        type: "table",
        readOnly: false,
        library: "lib",
      },
    ];

    const api = dataAccessApi();
    const deleteTableStub = sinon.stub(api, "deleteTable");

    // First table succeeds
    deleteTableStub.onFirstCall().resolves();
    // Second table fails
    deleteTableStub
      .onSecondCall()
      .throwsException(new Error("Failed to delete"));
    // Third table succeeds
    deleteTableStub.onThirdCall().resolves();

    const provider = libraryDataProvider(api);

    try {
      await provider.deleteTables(items);
      expect.fail("Should have thrown an error");
    } catch (error) {
      expect(error.message).to.contain("lib.table2");
      expect(deleteTableStub.callCount).to.equal(3);
    }

    deleteTableStub.restore();
  });
});
