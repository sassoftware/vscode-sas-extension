// Copyright © 2024, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { ProgressLocation, l10n, window } from "vscode";

import type { SortModelItem } from "ag-grid-community";
import axios from "axios";
import { Writable } from "stream";

import { stringArrayToCsvString } from "../utils/csv";
import PaginatedResultSet from "./PaginatedResultSet";
import {
  ClinicalRepositoryInternalItems,
  DefaultRecordLimit,
  Messages,
} from "./const";
import {
  CreateLibraryRequest,
  GetLibrariesRequest,
  LibraryAdapter,
  LibraryItem,
  LibraryItemType,
  TableColumn,
  TableData,
  TableQuery,
  TableRow,
} from "./types";

const sortById = (a: LibraryItem, b: LibraryItem) => a.id.localeCompare(b.id);

class LibraryModel {
  public constructor(protected libraryAdapter: LibraryAdapter | undefined) {}
  public temporaryLibraries = new Map<string, string>();
  public dataViewInfo = new Map<
    string,
    {
      itemId: string;
      fileVersion?: string;
      library?: string;
    }
  >();
  public useAdapter(adapter: LibraryAdapter | undefined): void {
    this.libraryAdapter = adapter;
  }

  public getTableResultSet(
    item: LibraryItem,
  ): PaginatedResultSet<{ data: TableData; error?: Error }> {
    const adapter = this.getLibraryAdapter();
    return new PaginatedResultSet<{ data: TableData; error?: Error }>(
      async (
        start: number,
        end: number,
        sortModel: SortModelItem[],
        query: TableQuery | undefined,
      ) => {
        await adapter.setup();
        const limit = end - start + 1;
        try {
          return {
            data: await adapter.getRows(item, start, limit, sortModel, query),
          };
        } catch (e) {
          const data: { data: TableData; error: Error } = {
            error: e instanceof Error ? e : new Error(String(e)),
            data: { rows: [], count: 0 },
          };
          return data;
        }
      },
    );
  }

  public async writeTableContentsToStream(
    fileStream: Writable,
    item: LibraryItem,
  ) {
    const adapter = this.getLibraryAdapter();
    await adapter.setup();

    let offset = 0;
    const { rowCount: totalItemCount, maxNumberOfRowsToRead: limit } =
      await adapter.getTableRowCount(item);
    let hasWrittenHeader: boolean = false;

    await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: l10n.t("Saving {itemName}.", {
          itemName: `${item.library}.${item.name}`,
        }),
        cancellable: true,
      },
      async (_progress, cancellationToken) => {
        cancellationToken.onCancellationRequested(() => {
          fileStream.destroy();
          return;
        });
        do {
          const data = await adapter.getRowsAsCSV(item, offset, limit);

          const headers = data.rows.shift();
          if (!headers?.columns) {
            throw new Error(Messages.MissingColumnHeaders);
          }

          if (!hasWrittenHeader) {
            fileStream.write(stringArrayToCsvString(headers.columns));
            hasWrittenHeader = true;
          }

          data.rows.forEach((row: TableRow) => {
            if (!row.cells) {
              throw new Error(Messages.RowMissingCells);
            }

            fileStream.write("\n" + stringArrayToCsvString(row.cells));
          });

          offset += limit;
        } while (offset < totalItemCount);

        fileStream.end();
      },
    );
  }

  public async fetchColumns(item: LibraryItem) {
    const adapter = this.getLibraryAdapter();
    await adapter.setup();
    let offset = 0;
    let items: TableColumn[] = [];
    let totalItemCount = Infinity;
    try {
      do {
        const data = await this.libraryAdapter.getColumns(
          item,
          offset,
          DefaultRecordLimit,
        );

        items = [...items, ...data.items];
        totalItemCount = data.count;
        offset += DefaultRecordLimit;
      } while (offset < totalItemCount && totalItemCount !== -1);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      throw new Error(
        l10n.t(Messages.ColumnFetchError, { tableName: item.uid }) +
          ` ${reason}`,
      );
    }

    return items;
  }

  public async deleteTables(items: LibraryItem[]) {
    const adapter = this.getLibraryAdapter();
    const failures: string[] = [];

    for (const item of items) {
      try {
        await adapter.deleteTable(item);
      } catch {
        failures.push(item.uid);
      }
    }

    if (failures.length > 0) {
      throw new Error(
        l10n.t(Messages.TableDeletionError, { tableName: failures.join(", ") }),
      );
    }
  }

  public async getTableInfo(item: LibraryItem) {
    const adapter = this.getLibraryAdapter();
    if (adapter.getTableInfo) {
      await adapter.setup();
      return await adapter.getTableInfo(item);
    }
    throw new Error("Table properties not supported for this connection type");
  }

  public async getChildren(item?: LibraryItem): Promise<LibraryItem[]> {
    if (!this.libraryAdapter) {
      return [];
    }
    if (!item) {
      return await this.getLibraries();
    }

    return await this.getTables(item);
  }

  public async getLibraries(
    request?: GetLibrariesRequest,
  ): Promise<LibraryItem[]> {
    const adapter = this.getLibraryAdapter();
    await adapter.setup();

    let offset = 0;
    let items: LibraryItem[] = [];
    let totalItemCount = Infinity;
    do {
      const data = await adapter.getLibraries(
        offset,
        DefaultRecordLimit,
        request?.sessionId,
      );

      items = [...items, ...data.items];
      totalItemCount = data.count;
      offset += DefaultRecordLimit;
    } while (offset < totalItemCount && totalItemCount !== -1);

    if (request?.filter) {
      items = items.filter(
        (item: LibraryItem) =>
          item.id === request.filter || item.name === request.filter,
      );
    }

    items.sort(sortById);

    return this.processItems(items, "library", undefined);
  }

  public async createLibrary(request: CreateLibraryRequest): Promise<void> {
    const adapter = this.getLibraryAdapter();
    if (!adapter.createLibrary) {
      throw new Error(Messages.CreatingLibrariesNotSupported);
    }

    await adapter.setup();
    await adapter.createLibrary(request);
  }

  public async getTables(item: LibraryItem): Promise<LibraryItem[]> {
    const adapter = this.getLibraryAdapter();
    await adapter.setup();

    let offset = 0;
    let items: LibraryItem[] = [];
    let totalItemCount = Infinity;
    do {
      const data = await adapter.getTables(item, offset, DefaultRecordLimit);
      items = [...items, ...data.items];
      totalItemCount = data.count;
      offset += DefaultRecordLimit;
    } while (offset < totalItemCount && totalItemCount !== -1);

    return this.processItems(items, "table", item);
  }

  public getTempLibname(path: string): string {
    // Check if the path already exists in our map
    if (this.temporaryLibraries.has(path)) {
      return this.temporaryLibraries.get(path)!;
    }

    // Get the next available tempLibSuffix
    const lastLibname = [...this.temporaryLibraries.values()].pop();
    const tempLibSuffix = lastLibname
      ? Number.parseInt(lastLibname.slice(5), 10) + 1
      : 1;

    // Create a new libname and update our map
    const newLibname = `_TEMP${tempLibSuffix}`;
    this.temporaryLibraries.set(path, newLibname);

    return newLibname;
  }

  public getDataViewInfo(uri: string) {
    return this.dataViewInfo.get(uri);
  }

  public setDataViewInfo(
    uri: string,
    info: { itemId: string; fileVersion?: string; library?: string },
  ): void {
    this.dataViewInfo.set(uri, info);
  }

  public async invalidateStaleClinicalVersionLibraries(
    sessionId: string,
    itemId: string,
    currentTabUri: string,
    currentLibrary: string,
  ) {
    const adapter = this.libraryAdapter;
    // The Clinical server can only copy one file version at a time,
    // so multiple tabs of the same file at different versions are unsupported.
    // Invalidate and delete old tab of old file version.
    const staleEntries = [...this.dataViewInfo.entries()].filter(
      ([tabUri, info]) => {
        return info.itemId === itemId && tabUri !== currentTabUri;
      },
    );

    for (const [staleTabUri, info] of staleEntries) {
      if (
        info.library &&
        info.library !== currentLibrary &&
        adapter?.deleteLibrary
      ) {
        await adapter.deleteLibrary({
          sessionId,
          library: info.library,
        });
      }
      this.dataViewInfo.delete(staleTabUri);
      this.temporaryLibraries.delete(staleTabUri);
    }
  }

  public cleanupClinicalRepositoryDataView = async (uri: string) => {
    const openedClinicalDataView = this.dataViewInfo.get(uri);
    if (openedClinicalDataView) {
      this.dataViewInfo.delete(uri);
      const itemId = openedClinicalDataView.itemId;
      const sessionId = uri.split("/").filter(Boolean)[3];
      const url = `${ClinicalRepositoryInternalItems}/${itemId}/dataView`;
      return axios.delete(url, { params: { sessionId } }).then(() => undefined);
    }
  };

  private getLibraryAdapter(): LibraryAdapter {
    if (!this.libraryAdapter) {
      throw new Error(Messages.NoActiveConnectionProfile);
    }

    return this.libraryAdapter;
  }

  private processItems(
    items: LibraryItem[],
    type: LibraryItemType,
    library: LibraryItem | undefined,
  ): LibraryItem[] {
    return items
      .map((libraryItem: LibraryItem): LibraryItem => ({
        ...libraryItem,
        uid: `${library?.id || ""}.${libraryItem.id}`,
        library: library?.id,
        readOnly:
          libraryItem.readOnly !== undefined
            ? libraryItem.readOnly
            : library?.readOnly || false,
        type,
      }))
      .sort(sortById);
  }
}

export default LibraryModel;
