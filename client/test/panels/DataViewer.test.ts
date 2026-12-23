// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { Uri, Webview, WebviewPanel, window } from "vscode";

import type { SortModelItem } from "ag-grid-community";
import { expect } from "chai";
import { SinonSandbox, SinonStub, createSandbox } from "sinon";
import { StubbedInstance, stubInterface } from "ts-sinon";

import PaginatedResultSet from "../../src/components/LibraryNavigator/PaginatedResultSet";
import type {
  TableData,
  TableQuery,
} from "../../src/components/LibraryNavigator/types";
import DataViewer from "../../src/panels/DataViewer";

class TestDataViewer extends DataViewer {
  public attachPanel(panel: WebviewPanel): void {
    this.panel = panel;
  }
}

class DataViewerMessageEvent extends Event {
  public constructor(
    public readonly command: string,
    public readonly key: string = "request-key",
    public readonly data?: {
      start?: number;
      end?: number;
      sortModel?: SortModelItem[];
      columnName?: string;
      query: TableQuery | undefined;
    },
  ) {
    super("message");
  }
}

describe("DataViewer panel", () => {
  const initialTimestamp = "2026-11-03T00:00:00";
  const updatedTimestamp = "2026-11-04T00:00:00";

  let sandbox: SinonSandbox;
  let webview: StubbedInstance<Webview>;
  let fetchColumns: SinonStub;
  let loadColumnProperties: SinonStub;
  let getTableInfo: SinonStub;
  let showErrorMessage: SinonStub;
  let queryForData: SinonStub;
  let viewer: TestDataViewer;

  beforeEach(() => {
    sandbox = createSandbox();

    webview = stubInterface<Webview>();
    const panel = stubInterface<WebviewPanel>();

    fetchColumns = sandbox.stub();
    loadColumnProperties = sandbox.stub();
    getTableInfo = sandbox.stub().resolves({
      modifiedTimeStamp: initialTimestamp,
    });
    showErrorMessage = sandbox.stub(window, "showErrorMessage");

    Object.defineProperty(panel, "webview", {
      configurable: true,
      value: webview,
    });

    queryForData = sandbox.stub().resolves({
      data: { rows: [], count: 0 },
    });
    const paginator = new PaginatedResultSet<{
      data: TableData;
      error?: Error;
    }>(queryForData);

    viewer = new TestDataViewer(
      Uri.file("/extension"),
      "TEST.TABLE",
      paginator,
      fetchColumns,
      loadColumnProperties,
      false,
      getTableInfo,
    );

    viewer.attachPanel(panel);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("invalidates columns in the webview", () => {
    viewer.invalidateColumns();

    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:invalidateColumns",
    });
  });

  it("refreshes data in the webview", async () => {
    await viewer.refreshData();

    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
    });
  });

  it("initializes the timestamp and reports no change when unchanged", async () => {
    await viewer.initializeModifiedTimeStamp();

    expect(getTableInfo.calledOnce).to.equal(true);

    await viewer.processMessage(
      new DataViewerMessageEvent("request:refreshData"),
    );

    expect(getTableInfo.calledTwice).to.equal(true);
    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
      data: {
        hasChanged: false,
        modifiedTimeStamp: initialTimestamp,
      },
    });
  });

  it("detects timestamp changes and synchronizes the new timestamp", async () => {
    await viewer.initializeModifiedTimeStamp();

    getTableInfo.resolves({
      modifiedTimeStamp: updatedTimestamp,
    });

    await viewer.processMessage(
      new DataViewerMessageEvent("request:refreshData"),
    );

    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
      data: {
        hasChanged: true,
        modifiedTimeStamp: updatedTimestamp,
      },
    });

    webview.postMessage.resetHistory();

    await viewer.refreshData(true);

    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
      data: {
        hasChanged: false,
        modifiedTimeStamp: updatedTimestamp,
      },
    });
  });

  it("forces refresh after session invalidation", async () => {
    await viewer.initializeModifiedTimeStamp();

    viewer.invalidateSession();

    await viewer.refreshData(true);

    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
      data: {
        hasChanged: true,
        modifiedTimeStamp: initialTimestamp,
      },
    });

    webview.postMessage.resetHistory();

    await viewer.refreshData(true);

    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
      data: {
        hasChanged: false,
        modifiedTimeStamp: initialTimestamp,
      },
    });
  });

  it("ignores overlapping manual refresh requests", async () => {
    let resolveMetadata!: (value: { modifiedTimeStamp?: string }) => void;

    const pendingMetadata = new Promise<{
      modifiedTimeStamp?: string;
    }>((resolve) => {
      resolveMetadata = resolve;
    });

    getTableInfo.returns(pendingMetadata);

    const firstRefresh = viewer.refreshData(true);
    const secondRefresh = viewer.refreshData(true);

    expect(getTableInfo.calledOnce).to.equal(true);
    expect(webview.postMessage.called).to.equal(false);

    resolveMetadata({
      modifiedTimeStamp: updatedTimestamp,
    });

    await Promise.all([firstRefresh, secondRefresh]);

    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      command: "panel:refreshData",
      data: {
        hasChanged: true,
        modifiedTimeStamp: updatedTimestamp,
      },
    });
  });

  it("returns columns when loading columns succeeds", async () => {
    const columns = [
      {
        name: "NAME",
        type: "CHAR",
      },
      {
        name: "AGE",
        type: "NUM",
      },
    ];

    fetchColumns.returns(columns);

    await viewer.processMessage(
      new DataViewerMessageEvent("request:loadColumns"),
    );

    expect(fetchColumns.calledOnce).to.equal(true);

    expect(webview.postMessage.calledOnce).to.equal(true);
    expect(webview.postMessage.firstCall.args[0]).to.deep.equal({
      key: "request-key",
      command: "response:loadColumns",
      data: {
        columns,
      },
    });

    expect(showErrorMessage.called).to.equal(false);
    expect(queryForData.called).to.equal(false);
  });

  it("loads properties for the requested column", async () => {
    await viewer.processMessage(
      new DataViewerMessageEvent(
        "request:loadColumnProperties",
        "request-key",
        {
          columnName: "NAME",
          query: undefined,
        },
      ),
    );

    expect(loadColumnProperties.calledOnce).to.equal(true);
    expect(loadColumnProperties.calledWithExactly("NAME")).to.equal(true);
    expect(webview.postMessage.called).to.equal(false);
  });

  it("passes page, sort, and filter state to the row provider and returns the keyed page", async () => {
    const page: TableData = {
      rows: [
        { cells: ["101", "Ada", "36"] },
        { cells: ["102", "Grace", "85"] },
      ],
      count: 250,
    };
    queryForData.resolves({ data: page });
    const sortModel: SortModelItem[] = [{ colId: "age", sort: "desc" }];
    const query = { filterValue: "age >= 36" };
    await viewer.processMessage(
      new DataViewerMessageEvent("request:loadData", "page-2", {
        start: 100,
        end: 200,
        sortModel,
        query,
      }),
    );
    expect(
      queryForData.calledOnceWithExactly(100, 200, sortModel, query),
    ).to.equal(true);
    expect(
      webview.postMessage.calledOnceWithExactly({
        command: "response:loadData",
        key: "page-2",
        data: page,
      }),
    ).to.equal(true);
    expect(showErrorMessage.called).to.equal(false);
  });

  it("ignores empty column names without sending a grid response", async () => {
    await viewer.processMessage(
      new DataViewerMessageEvent(
        "request:loadColumnProperties",
        "properties-empty",
        { columnName: "", query: undefined },
      ),
    );
    expect(loadColumnProperties.called).to.equal(false);
    expect(webview.postMessage.called).to.equal(false);
    expect(queryForData.called).to.equal(false);
  });

  it("returns available page data and shows the provider error", async () => {
    const page: TableData = { rows: [{ cells: ["1", "Ada"] }], count: 1 };
    const failure = new Error("The table request failed");
    queryForData.resolves({ data: page, error: failure });
    showErrorMessage.resolves();
    await viewer.processMessage(
      new DataViewerMessageEvent("request:loadData", "failed-page", {
        start: 0,
        end: 100,
        sortModel: [],
        query: undefined,
      }),
    );
    expect(
      webview.postMessage.calledOnceWithExactly({
        command: "response:loadData",
        key: "failed-page",
        data: page,
      }),
    ).to.equal(true);
    expect(showErrorMessage.calledOnceWithExactly(failure.message)).to.equal(
      true,
    );
  });

  it("ignores unsupported messages", async () => {
    await viewer.processMessage(
      new DataViewerMessageEvent("request:unknown", "unknown-1"),
    );
    expect(webview.postMessage.called).to.equal(false);
    expect(fetchColumns.called).to.equal(false);
    expect(queryForData.called).to.equal(false);
    expect(loadColumnProperties.called).to.equal(false);
  });
});
