// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import axios, { AxiosHeaders, AxiosResponse } from "axios";
import { expect } from "chai";
import * as sinon from "sinon";
import { StubbedInstance, stubInterface } from "ts-sinon";

import { LibraryItem } from "../../../src/components/LibraryNavigator/types";
import { appendSessionLogFn } from "../../../src/components/logViewer";
import * as connection from "../../../src/connection";
import RestLibraryAdapter from "../../../src/connection/rest/RestLibraryAdapter";
import * as computeApi from "../../../src/connection/rest/api/compute";
import { DataAccessApi } from "../../../src/connection/rest/api/compute";
import * as restCommon from "../../../src/connection/rest/common";

class TestAdapter extends RestLibraryAdapter {
  constructor(api: ReturnType<typeof DataAccessApi>) {
    super();
    this.dataAccessApi = api;
    this.sessionId = "test-session";
  }
}

describe("REST temporary library creation", () => {
  let adapter: TestAdapter;
  let getLibraries: sinon.SinonStub;
  let createLibrary: sinon.SinonStub;

  beforeEach(() => {
    const api = DataAccessApi();
    getLibraries = sinon.stub(api, "getLibraries");
    getLibraries.resolves({ data: { items: [], count: 0 } });
    createLibrary = sinon.stub(api, "createLibrary");
    createLibrary.resolves();
    adapter = new TestAdapter(api);
  });

  afterEach(() => sinon.restore());

  it("creates _TEMP1 when the filtered response is empty", async () => {
    expect((await adapter.acquireTemporaryLibrary("/data")).name).to.equal(
      "_TEMP1",
    );
    expect(createLibrary.firstCall.args[0]).to.deep.equal({
      sessionId: "test-session",
      libraryRequest: {
        name: "_TEMP1",
        engine: "V9",
        path: "/data",
        options: ["ACCESS=READONLY"],
      },
    });
  });

  it("makes one request with the exact server-side filter", async () => {
    await adapter.acquireTemporaryLibrary("/data");
    expect(
      getLibraries.calledOnceWithExactly(
        { sessionId: "test-session", start: 0, limit: 1000 },
        {
          headers: { Accept: "application/vnd.sas.collection+json" },
          params: { filter: "startsWith($primary,name,'_TEMP')" },
        },
      ),
    ).to.equal(true);
  });

  it("creates a fresh assignment for every open, even for the same folder", async () => {
    await adapter.acquireTemporaryLibrary("/data");
    getLibraries.resolves({
      data: { items: [{ id: "_TEMP1" }], count: 1 },
    });
    expect((await adapter.acquireTemporaryLibrary("/data")).name).to.equal(
      "_TEMP2",
    );
    expect(createLibrary.calledTwice).to.equal(true);
  });

  it("creates a fresh assignment for every open, even if number suffix are missing", async () => {
    await adapter.acquireTemporaryLibrary("/data");
    getLibraries.resolves({
      data: {
        items: [
          { id: "_TEMP1" },
          { id: "_TEMP2" },
          { id: "_TEMP7" },
          { id: "_TEMPERATURE" },
        ],
        count: 4,
      },
    });
    expect((await adapter.acquireTemporaryLibrary("/data")).name).to.equal(
      "_TEMP8",
    );
    expect(createLibrary.calledTwice).to.equal(true);
  });

  it("treats a missing library or closed session as already cleaned up", async () => {
    const request = sinon.stub(axios, "request");
    request.rejects({ isAxiosError: true, response: { status: 404 } });
    const library = await adapter.acquireTemporaryLibrary("/data");
    await library.delete();
    expect(request.calledOnce).to.equal(true);
  });

  it("propagates library cleanup failures", async () => {
    const request = sinon.stub(axios, "request");
    request.rejects(new Error("Access denied"));
    const library = await adapter.acquireTemporaryLibrary("/data");
    await library.delete().then(
      () => expect.fail("Expected cleanup failure"),
      (error) => expect(error.message).to.equal("Access denied"),
    );
  });
});

describe("RestLibraryAdapter public workflows", () => {
  const sessionId = "library-session";
  const workflowResponse = <T>(data: T): AxiosResponse<T> => ({
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config: { headers: new AxiosHeaders() },
  });
  const workflowLibrary = (
    id: string,
    extra: Partial<LibraryItem> = {},
  ): LibraryItem => ({
    id,
    uid: id,
    name: id,
    type: "library",
    readOnly: false,
    ...extra,
  });
  const workflowTable = (id: string): LibraryItem => ({
    id,
    uid: `WORK.${id}`,
    name: id,
    type: "table",
    library: "WORK",
    readOnly: false,
  });

  class WorkflowRestLibraryAdapter extends RestLibraryAdapter {
    public constructor(
      api: ReturnType<typeof computeApi.DataAccessApi>,
      formats: ReturnType<typeof computeApi.FormatsApi> = stubInterface(),
      informats: ReturnType<typeof computeApi.InformatsApi> = stubInterface(),
      private readonly reconnect?: () => Promise<void>,
    ) {
      super();
      this.dataAccessApi = api;
      this.FormatsApi = formats;
      this.InformatsApi = informats;
      this.sessionId = sessionId;
    }

    public async connect(): Promise<void> {
      if (this.reconnect) {
        await this.reconnect();
      }
      this.sessionId = "reconnected-session";
    }

    public setConnectionState(
      id: string,
      api: ReturnType<typeof computeApi.DataAccessApi>,
    ) {
      this.sessionId = id;
      this.dataAccessApi = api;
    }
  }

  let api: StubbedInstance<ReturnType<typeof computeApi.DataAccessApi>>;
  let formats: StubbedInstance<ReturnType<typeof computeApi.FormatsApi>>;
  let informats: StubbedInstance<ReturnType<typeof computeApi.InformatsApi>>;

  beforeEach(() => {
    api = stubInterface<ReturnType<typeof computeApi.DataAccessApi>>();
    formats = stubInterface<ReturnType<typeof computeApi.FormatsApi>>();
    informats = stubInterface<ReturnType<typeof computeApi.InformatsApi>>();
  });

  afterEach(() => sinon.restore());

  it("returns table rows, forwards filter and paging inputs, and preserves the server count", async () => {
    const rows = [{ cells: ["1", "Ada"] }, { cells: ["2", "Grace"] }];
    api.getRows.resolves(workflowResponse({ items: rows, count: 250 }));
    const adapter = new WorkflowRestLibraryAdapter(api);
    const query = { filterValue: "age > 20" };
    const result = await adapter.getRows(
      workflowTable("PEOPLE"),
      100,
      25,
      [],
      query,
    );
    expect(api.getRows.calledOnce).to.equal(true);
    expect(api.getRows.firstCall.args[0]).to.deep.equal({
      sessionId,
      libref: "WORK",
      tableName: "PEOPLE",
      includeIndex: true,
      start: 100,
      limit: 25,
      formatMissingValues: true,
      where: query.filterValue,
    });
    expect(api.getRows.firstCall.args[1].headers.Accept).to.equal(
      "application/vnd.sas.collection+json",
    );
    expect(result).to.eql({ rows, count: 250 });
  });

  it("creates a temporary sorted view, reads its rows, and deletes the view", async () => {
    api.createView.resolves(
      workflowResponse({ libref: "WORK", name: "_SORTED_VIEW" }),
    );
    api.getRows.resolves(
      workflowResponse({ items: [{ cells: ["1", "Ada"] }], count: 1 }),
    );
    api.deleteTable.resolves(workflowResponse(undefined));
    const adapter = new WorkflowRestLibraryAdapter(api);
    const result = await adapter.getRows(
      workflowTable("PEOPLE"),
      0,
      20,
      [{ colId: "age", sort: "desc" }],
      undefined,
    );
    expect(api.createView.firstCall.args[0]).to.deep.equal({
      sessionId,
      libref: "WORK",
      tableName: "PEOPLE",
      viewRequest: { sortBy: [{ key: "age", direction: "descending" }] },
    });
    expect(api.getRows.firstCall.args[0].tableName).to.equal("_SORTED_VIEW");
    expect(api.deleteTable.calledOnce).to.equal(true);
    expect(api.deleteTable.firstCall.args[0].tableName).to.equal(
      "_SORTED_VIEW",
    );
    expect(api.createView.calledBefore(api.getRows)).to.equal(true);
    expect(api.getRows.calledBefore(api.deleteTable)).to.equal(true);
    expect(result.count).to.equal(1);
  });

  it("includes CSV headers by requesting one extra row", async () => {
    const csvRows = [{ columns: ["INDEX", "NAME"] }, { cells: ["1", "Ada"] }];
    api.getRowsAsCSV.resolves(
      workflowResponse({ items: csvRows, count: 99 }) as never,
    );
    const adapter = new WorkflowRestLibraryAdapter(api);
    const result = await adapter.getRowsAsCSV(workflowTable("PEOPLE"), 10, 40);
    expect(api.getRowsAsCSV.firstCall.args[0]).to.deep.equal({
      includeColumnNames: true,
      includeIndex: true,
      libref: "WORK",
      limit: 41,
      sessionId,
      start: 10,
      tableName: "PEOPLE",
    });
    expect(result).to.eql({ rows: csvRows, count: 99 });
  });

  it("enriches columns from format metadata and tolerates a failed format lookup", async () => {
    api.getColumns.resolves(
      workflowResponse({
        items: [
          { name: "amount", type: "num", format: "DOLLAR12.2", index: 1 },
          { name: "birthday", type: "num", format: "DATE9.", index: 2 },
          { name: "unknown", type: "num", format: "MYSTERY.", index: 3 },
        ],
        count: 3,
      }),
    );
    formats.getFormat
      .onCall(0)
      .resolves(workflowResponse({ category: "curr" }));
    formats.getFormat
      .onCall(1)
      .resolves(workflowResponse({ category: "date" }));
    formats.getFormat
      .onCall(2)
      .rejects(new Error("Format service unavailable"));
    informats.getInformat.rejects(new Error("Informat service unavailable"));
    const adapter = new WorkflowRestLibraryAdapter(api, formats, informats);
    const result = await adapter.getColumns(workflowTable("PEOPLE"), 0, 50);
    expect(api.getColumns.firstCall.args[0]).to.deep.include({
      sessionId,
      libref: "WORK",
      tableName: "PEOPLE",
      start: 0,
      limit: 50,
    });
    expect(result.items.map((column) => column.formatCategory)).to.eql([
      "curr",
      "date",
      "",
    ]);
    expect(formats.getFormat.callCount).to.equal(3);
    expect(informats.getInformat.notCalled).to.equal(true);
  });

  it("uses an informat category when the format endpoint has no category", async () => {
    api.getColumns.resolves(
      workflowResponse({
        items: [{ name: "event_time", format: "TIME8." }],
        count: 1,
      }),
    );
    formats.getFormat.resolves(workflowResponse({ category: undefined }));
    informats.getInformat.resolves(workflowResponse({ category: "time" }));
    const adapter = new WorkflowRestLibraryAdapter(api, formats, informats);
    const columns = await adapter.getColumns(workflowTable("EVENTS"), 0, 25);
    expect(columns.items[0].formatCategory).to.equal("time");
    expect(informats.getInformat.calledOnce).to.equal(true);
  });

  it("handles an empty column response without making format requests", async () => {
    api.getColumns.resolves(workflowResponse({ items: undefined, count: 0 }));
    const adapter = new WorkflowRestLibraryAdapter(api, formats, informats);
    const columns = await adapter.getColumns(workflowTable("EMPTY"), 0, 25);
    expect(columns.items).to.eql([]);
    expect(formats.getFormat.notCalled).to.equal(true);
    expect(informats.getInformat.notCalled).to.equal(true);
  });

  it("loads libraries with summary read-only flags and returns table collections", async () => {
    api.getLibraries.resolves(
      workflowResponse({
        items: [workflowLibrary("WORK"), workflowLibrary("SASHELP")],
        count: 2,
      }),
    );
    api.getLibrarySummary
      .onFirstCall()
      .resolves(workflowResponse({ readOnly: false } as never));
    api.getLibrarySummary
      .onSecondCall()
      .resolves(workflowResponse({ readOnly: true } as never));
    api.getTables.resolves(
      workflowResponse({ items: [workflowTable("CLASS")], count: 1 }),
    );
    const adapter = new WorkflowRestLibraryAdapter(api);
    const libraries = await adapter.getLibraries(0, 100);
    const tables = await adapter.getTables(
      workflowLibrary("SASHELP", { readOnly: true }),
      0,
      50,
    );
    expect(libraries.items.map(({ id, readOnly }) => [id, readOnly])).to.eql([
      ["WORK", false],
      ["SASHELP", true],
    ]);
    expect(api.getLibrarySummary.callCount).to.equal(2);
    expect(api.getTables.firstCall.args[0]).to.deep.equal({
      sessionId,
      libref: "SASHELP",
      limit: 50,
      start: 0,
    });
    expect(tables).to.eql({ items: [workflowTable("CLASS")], count: 1 });
  });

  it("returns row count and table properties from the table endpoint", async () => {
    api.getTable.resolves(
      workflowResponse({ rowCount: 123, name: "PEOPLE", libref: "WORK" }),
    );
    const adapter = new WorkflowRestLibraryAdapter(api);
    const item = workflowTable("PEOPLE");
    expect(await adapter.getTableRowCount(item)).to.eql({
      rowCount: 123,
      maxNumberOfRowsToRead: 1000,
    });
    expect(await adapter.getTableInfo(item)).to.eql({
      rowCount: 123,
      name: "PEOPLE",
      libref: "WORK",
    });
    expect(api.getTable.callCount).to.equal(2);
  });

  it("retries a 404 with a new session and propagates non-404 request failures", async () => {
    const retryApi =
      stubInterface<ReturnType<typeof computeApi.DataAccessApi>>();
    const retryConnect = sinon.stub().resolves();
    let adapter: WorkflowRestLibraryAdapter;
    const reconnect = async () => {
      await retryConnect();
      adapter.setConnectionState("reconnected-session", retryApi);
    };
    adapter = new WorkflowRestLibraryAdapter(
      api,
      formats,
      informats,
      reconnect,
    );
    api.getRows.rejects(
      Object.assign(new Error("expired session"), {
        response: { status: 404 },
      }),
    );
    retryApi.getRows.resolves(workflowResponse({ items: [], count: 0 }));
    const rows = await adapter.getRows(
      workflowTable("PEOPLE"),
      0,
      10,
      [],
      undefined,
    );
    expect(retryConnect.calledOnce).to.equal(true);
    expect(retryApi.getRows.firstCall.args[0].sessionId).to.equal(
      "reconnected-session",
    );
    expect(rows).to.eql({ rows: [], count: 0 });
    retryApi.getRows.rejects(
      Object.assign(new Error("server unavailable"), {
        response: { status: 503 },
      }),
    );
    let error: unknown;
    try {
      await adapter.getRows(workflowTable("PEOPLE"), 0, 10, [], undefined);
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).to.equal("server unavailable");
    expect(retryConnect.calledOnce).to.equal(true);
  });

  it("normalizes deletion failures to the adapter's user-facing error", async () => {
    api.deleteTable.rejects(new Error("permission denied"));
    const adapter = new WorkflowRestLibraryAdapter(api);
    let error: unknown;
    try {
      await adapter.deleteTable(workflowTable("RESTRICTED"));
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).to.equal("Cannot delete table");
  });

  it("connects the session, creates API clients, and invokes the connection callback once", async () => {
    const session = {
      setup: sinon.stub().resolves(),
      sessionId: sinon.stub().returns(sessionId),
      onSessionLogFn: undefined,
    };
    const getSession = sinon
      .stub(connection, "getSession")
      .returns(session as never);
    const dataAccessFactory = sinon
      .stub(computeApi, "DataAccessApi")
      .returns(api);
    const formatsFactory = sinon
      .stub(computeApi, "FormatsApi")
      .returns(formats);
    const informatsFactory = sinon
      .stub(computeApi, "InformatsApi")
      .returns(informats);
    sinon.stub(restCommon, "getApiConfig").returns({} as never);
    const onConnect = sinon.spy();
    const adapter = new RestLibraryAdapter(onConnect);
    await adapter.setup();
    await adapter.setup();
    expect(getSession.calledOnce).to.equal(true);
    expect(session.setup.calledOnce).to.equal(true);
    expect(session.onSessionLogFn).to.equal(appendSessionLogFn);
    expect(onConnect.calledOnce).to.equal(true);
    expect(dataAccessFactory.calledOnce).to.equal(true);
    expect(formatsFactory.calledOnce).to.equal(true);
    expect(informatsFactory.calledOnce).to.equal(true);
  });

  it("propagates session setup failures without constructing REST API clients", async () => {
    const failure = new Error("Authentication required");
    const session = {
      setup: sinon.stub().rejects(failure),
      sessionId: sinon.stub().returns(undefined),
      onSessionLogFn: undefined,
    };
    const getSession = sinon
      .stub(connection, "getSession")
      .returns(session as never);
    const dataAccessFactory = sinon.stub(computeApi, "DataAccessApi");
    const adapter = new RestLibraryAdapter();
    let caught: unknown;
    try {
      await adapter.setup();
    } catch (error) {
      caught = error;
    }
    expect(getSession.calledOnce).to.equal(true);
    expect(session.setup.calledOnce).to.equal(true);
    expect(caught).to.equal(failure);
    expect(dataAccessFactory.notCalled).to.equal(true);
  });
});
