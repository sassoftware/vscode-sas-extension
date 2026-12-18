import { Uri, commands } from "vscode";

import { expect } from "chai";
import * as sinon from "sinon";

import { profileConfig } from "../../../src/commands/profile";
import LibraryNavigator from "../../../src/components/LibraryNavigator";
import { getTableViewerContextAttributes } from "../../../src/components/LibraryNavigator";
import PaginatedResultSet from "../../../src/components/LibraryNavigator/PaginatedResultSet";
import {
  ConnectionType,
  isDirectRestProfile,
} from "../../../src/components/profile";
import type { RunResult } from "../../../src/connection";
import { Session } from "../../../src/connection/session";
import DataViewer from "../../../src/panels/DataViewer";
import TablePropertiesViewer from "../../../src/panels/TablePropertiesViewer";

interface WebviewMessagePanel {
  webview: {
    postMessage: (message: { command: string }) => boolean;
  };
}

class RefreshTrackingPanel {
  public readonly refreshData = sinon.spy();
  public readonly invalidateColumns = sinon.spy();
  public getPanel() {
    return undefined;
  }
}

class MockSession extends Session {
  protected async establishConnection(): Promise<void> {}

  protected _run(): Promise<RunResult> {
    throw new Error("Method not implemented.");
  }

  protected _close(): Promise<void> | void {}

  public sessionId(): string | undefined {
    return;
  }
}

const createDataViewer = () =>
  new DataViewer(
    Uri.file("C:/temp"),
    "WORK.T_REFRESH",
    new PaginatedResultSet(async () => ({ data: { rows: [], count: 0 } })),
    () => [],
    () => {},
    false,
    async () => ({ modifiedTimeStamp: "2026-11-03T00:00:00" }),
  );

const createTablePropertiesViewer = () =>
  new TablePropertiesViewer(
    Uri.file("C:/temp"),
    "WORK.T_REFRESH",
    {
      name: "T_REFRESH",
      libref: "WORK",
    },
    [
      {
        name: "date",
        type: "num",
        format: "YYMMDD10.",
        index: 2,
        formatCategory: "date",
      },
    ],
    false,
    "",
    async () => ({ name: "T_REFRESH", libref: "WORK" }),
    async () => [
      {
        name: "updatedDate",
        type: "num",
        format: "YYMMDD10.",
        index: 2,
        formatCategory: "date",
      },
    ],
  );

const createNavigatorForSessionChange = (
  panels: Record<string, unknown>,
): LibraryNavigator => {
  const navigator: LibraryNavigator = Object.create(LibraryNavigator.prototype);

  Object.defineProperty(navigator, "libraryDataProvider", {
    value: {
      getSubscriptions: () => [],
    },
  });

  Object.defineProperty(navigator, "webviewManager", {
    value: {
      panels,
    },
  });

  return navigator;
};

const getNavigatorSubscriptions = (navigator: LibraryNavigator) => {
  const registerCommand = sinon
    .stub(commands, "registerCommand")
    .returns({ dispose: () => {} });

  try {
    return navigator.getSubscriptions();
  } finally {
    registerCommand.restore();
  }
};

describe("getFilenameNoExt", () => {
  const navigator: LibraryNavigator = Object.create(LibraryNavigator.prototype);

  const cases = [
    [Uri.parse("sas:/WORK/CLASS"), "CLASS"],
    [Uri.parse("sas:/WORK/CLASS.sas7bdat"), "CLASS"],
    [Uri.from({ scheme: "sas", authority: "server", path: "/CLASS" }), "CLASS"],
    [Uri.from({ scheme: "sas", path: "WORK.CLASS.sas7bdat" }), "CLASS"],
    [Uri.from({ scheme: "sas", authority: "WORK.CLASS.sas7bdat" }), "CLASS"],
  ] as const;

  for (const [uri, expected] of cases) {
    it(`extracts ${expected} from ${uri.toString()}`, () => {
      expect(navigator["getFilenameNoExt"](uri)).to.equal(expected);
    });
  }

  it("rejects an unqualified single path segment", () => {
    const uri = Uri.from({ scheme: "sas", path: "CLASS" });

    expect(() => navigator["getFilenameNoExt"](uri)).to.throw(
      "Invalid SAS table URI",
    );
  });
});

describe("viewExternalTable", () => {
  let getProfileByName: sinon.SinonStub;

  beforeEach(() => {
    sinon.stub(profileConfig, "getActiveProfile").returns("test");
    getProfileByName = sinon.stub(profileConfig, "getProfileByName").returns({
      connectionType: ConnectionType.Rest,
      endpoint: "http://example.test",
    });
  });

  afterEach(() => {
    sinon.restore();
  });

  it("rejects a non-REST active profile before touching libraries", async () => {
    getProfileByName.returns({
      connectionType: ConnectionType.IOM,
      host: "host",
      username: "user",
      port: 8591,
    });
    const navigator: LibraryNavigator = Object.create(
      LibraryNavigator.prototype,
    );
    const getTempLibname = sinon.stub();
    Object.defineProperty(navigator, "libraryDataProvider", {
      value: { getTempLibname },
    });

    let error: Error | undefined;
    try {
      await navigator["viewExternalTable"](
        Uri.parse("sas:/WORK/CLASS?sessionId=0001"),
      );
    } catch (e) {
      error = e;
    }

    expect(error?.message).to.equal(
      "Viewing external tables requires an active SAS Viya connection profile.",
    );
    expect(getTempLibname.called).to.equal(false);
  });

  it("creates and renders table dependencies from a URI", async () => {
    const navigator: LibraryNavigator = Object.create(
      LibraryNavigator.prototype,
    );
    const paginator = new PaginatedResultSet(async () => ({
      data: { rows: [], count: 0 },
    }));
    const getTempLibname = sinon.stub().returns("WORK");
    const getLibraries = sinon.stub().resolves([]);
    const createLibrary = sinon.stub().resolves();
    const getTableResultSet = sinon.stub().returns(paginator);
    const fetchColumns = sinon.stub().resolves([]);
    const render = sinon.spy();

    Object.defineProperties(navigator, {
      extensionUri: { value: Uri.file("C:/temp") },
      libraryDataProvider: {
        value: {
          getTempLibname,
          getLibraries,
          createLibrary,
          getTableResultSet,
          fetchColumns,
        },
      },
      webviewManager: { value: { render } },
    });

    await navigator["viewExternalTable"](
      Uri.parse("sas:/WORK/CLASS?sessionId=0001"),
    );

    const item = {
      uid: "WORK.CLASS",
      id: "CLASS",
      name: "CLASS",
      type: "table",
      library: "WORK",
      readOnly: true,
    };
    expect(
      getLibraries.calledOnceWithExactly({
        sessionId: "0001",
        filter: "WORK",
      }),
    ).to.equal(true);
    expect(
      createLibrary.calledOnceWithExactly({
        sessionId: "0001",
        engine: "V9",
        name: "WORK",
        path: "/WORK",
      }),
    ).to.equal(true);
    expect(getTableResultSet.calledOnceWithExactly(item)).to.equal(true);
    expect(render.calledOnce).to.equal(true);
    expect(render.firstCall.args[0]).to.be.instanceOf(DataViewer);
    expect(render.firstCall.args[1]).to.equal(item.uid);

    const dataViewer = render.firstCall.args[0] as DataViewer;
    Object.defineProperty(dataViewer, "panel", {
      value: { webview: { postMessage: sinon.spy() } },
    });
    await dataViewer.processMessage({
      command: "request:loadColumns",
      key: "columns",
    } as Event & { command: string; key: string });

    expect(fetchColumns.calledOnceWithExactly(item)).to.equal(true);
  });
});

describe("LibraryNavigator refresh flow", async function () {
  it("identifies REST profiles with a server ID as direct connections", () => {
    expect(
      isDirectRestProfile({
        connectionType: ConnectionType.Rest,
        endpoint: "http://example.test",
        serverId: "0001",
      }),
    ).to.equal(true);
  });

  it("does not identify REST profiles without a server ID as direct connections", () => {
    expect(
      isDirectRestProfile({
        connectionType: ConnectionType.Rest,
        endpoint: "http://example.test",
      }),
    ).to.equal(false);
  });

  it("does not request context attributes for direct REST profiles", async () => {
    const contextAttributes = sinon.stub().resolves({ allowDownload: "false" });

    const attributes = await getTableViewerContextAttributes(
      {
        connectionType: ConnectionType.Rest,
        endpoint: "http://example.test",
        serverId: "0001",
      },
      contextAttributes,
    );

    expect(attributes).to.equal(undefined);
    expect(contextAttributes.called).to.equal(false);
  });

  it("DataViewer.refreshData posts panel refresh message", () => {
    const dataViewer = createDataViewer();
    const postMessage = sinon.spy();

    const panel: WebviewMessagePanel = {
      webview: {
        postMessage,
      },
    };

    Object.defineProperty(dataViewer, "panel", {
      value: panel,
    });

    dataViewer.refreshData();

    expect(
      postMessage.calledOnceWithExactly({
        command: "panel:refreshData",
      }),
    ).to.equal(true);
  });

  it("refreshOpenTableViewers refreshes open DataViewer and TablePropertiesViewer panels", () => {
    const navigator: LibraryNavigator = Object.create(
      LibraryNavigator.prototype,
    );

    const tableViewer = createDataViewer();
    const tableViewerRefresh = sinon.stub(tableViewer, "refreshData");
    const tablePropertiesViewer = createTablePropertiesViewer();
    const tablePropertiesViewerRefresh = sinon.stub(
      tablePropertiesViewer,
      "refreshData",
    );
    const nonTablePanel = new RefreshTrackingPanel();
    const webviewManager = {
      panels: {
        table: tableViewer,
        tableProperties: tablePropertiesViewer,
        other: nonTablePanel,
      },
    };

    Object.defineProperty(navigator, "webviewManager", {
      value: webviewManager,
    });

    navigator.refreshOpenTableViewers();

    expect(tableViewerRefresh.calledOnce).to.equal(true);
    expect(tablePropertiesViewerRefresh.calledOnce).to.equal(true);
    expect(nonTablePanel.refreshData.called).to.equal(false);
  });

  it("invalidates an open DataViewer when the session changes", () => {
    const tableViewer = createDataViewer();
    const invalidateColumns = sinon.stub(tableViewer, "invalidateColumns");

    const navigator = createNavigatorForSessionChange({
      table: tableViewer,
    });

    const subscriptions = getNavigatorSubscriptions(navigator);

    const session = new MockSession();

    session.close();

    expect(invalidateColumns.calledOnce).to.equal(true);

    subscriptions.forEach((subscription) => subscription.dispose());
  });

  it("does not invalidate non-DataViewer panels when the session changes", () => {
    const tableViewer = createDataViewer();
    const invalidateColumns = sinon.stub(tableViewer, "invalidateColumns");

    const nonDataViewer = new RefreshTrackingPanel();

    const navigator = createNavigatorForSessionChange({
      table: tableViewer,
      other: nonDataViewer,
    });

    const subscriptions = getNavigatorSubscriptions(navigator);

    const session = new MockSession();

    session.close();

    expect(invalidateColumns.calledOnce).to.equal(true);
    expect(nonDataViewer.invalidateColumns.called).to.equal(false);

    subscriptions.forEach((subscription) => subscription.dispose());
  });
});
