// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  ConfigurationChangeEvent,
  Disposable,
  ExtensionContext,
  TabInputCustom,
  Uri,
  commands,
  env,
  l10n,
  window,
  workspace,
} from "vscode";

import { createWriteStream } from "fs";
import * as path from "path";

import { profileConfig } from "../../commands/profile";
import { getSession } from "../../connection";
import {
  SessionContextAttributes,
  onDidChangeSession,
} from "../../connection/session";
import DataViewer from "../../panels/DataViewer";
import TablePropertiesViewer from "../../panels/TablePropertiesViewer";
import { WebViewManager } from "../../panels/WebviewManager";
import { SubscriptionProvider } from "../SubscriptionProvider";
import {
  type ActiveProfileSnapshot,
  ConnectionType,
  Profile,
  hasActiveProfileChanged,
  isDirectRestProfile,
} from "../profile";
import { treeViewSelections } from "../utils/treeViewSelections";
import LibraryAdapterFactory from "./LibraryAdapterFactory";
import LibraryDataProvider from "./LibraryDataProvider";
import LibraryModel from "./LibraryModel";
import PaginatedResultSet from "./PaginatedResultSet";
import { Messages, SASClinicalRepository } from "./const";
import {
  LibraryAdapter,
  LibraryItem,
  TableColumn,
  TableData,
  TableType,
} from "./types";

export const getTableViewerContextAttributes = async (
  profile: Profile | undefined,
  contextAttributes: () => Promise<SessionContextAttributes>,
): Promise<SessionContextAttributes> =>
  isDirectRestProfile(profile) ? undefined : await contextAttributes();

class LibraryNavigator implements SubscriptionProvider {
  private libraryDataProvider: LibraryDataProvider;
  private extensionUri: Uri;
  private webviewManager: WebViewManager;
  private previousActiveProfile: ActiveProfileSnapshot;

  constructor(context: ExtensionContext) {
    this.extensionUri = context.extensionUri;
    this.libraryDataProvider = new LibraryDataProvider(
      new LibraryModel(this.libraryAdapterForConnectionType()),
      context.extensionUri,
    );
    this.webviewManager = new WebViewManager();
    this.previousActiveProfile = profileConfig.getActiveProfileSnapshot();
  }

  public getSubscriptions(): Disposable[] {
    return [
      ...this.libraryDataProvider.getSubscriptions(),
      onDidChangeSession(() => {
        Object.values(this.webviewManager.panels).forEach((viewer) => {
          if (viewer.getPanel()?.title.toLowerCase().endsWith(".sas7bdat")) {
            viewer.dispose();
          } else if (viewer instanceof DataViewer) {
            viewer.invalidateColumns();
            viewer.invalidateSession();
          }
        });
      }),
      window.tabGroups.onDidChangeTabs(async ({ closed }) => {
        await Promise.all(
          closed.map((tab) => this.clearTemporaryDataViewData(tab.input)),
        );
      }),
      commands.registerCommand(
        "SAS.viewTable",
        async (
          item: LibraryItem,
          paginator: PaginatedResultSet<{ data: TableData; error?: Error }>,
          fetchColumns: () => TableColumn[],
          options?: { fileName?: string; onClose?: () => Promise<void> },
        ) => {
          const activeProfile = profileConfig.getProfileByName(
            profileConfig.getActiveProfile(),
          );
          const attributes = await getTableViewerContextAttributes(
            activeProfile,
            () => getSession().contextAttributes?.(),
          );
          const allowDownload =
            attributes?.allowDownload?.toLowerCase() !== "false";
          const existing = this.webviewManager.panels[item.uid];
          const viewer = new DataViewer(
            this.extensionUri,
            item.uid,
            paginator,
            fetchColumns,
            (columnName: string) => {
              this.displayTableProperties(item, true, columnName);
            },
            allowDownload,
            () => this.libraryDataProvider.getTableInfo(item),
          );

          try {
            await viewer.initializeModifiedTimeStamp();
          } catch {
            // Allow the Table Viewer to open if metadata retrieval fails.
          }

          this.webviewManager.render(viewer, item.uid);
          // if we are opening a .sas7bdat file, we want the tab label
          // to match the file name that was just opened, not our
          // temp table that we create on the fly
          if (options?.fileName) {
            this.webviewManager.panels[item.uid].getPanel().title =
              options.fileName;
          }
          if (
            !existing &&
            options?.onClose &&
            options.fileName?.toLowerCase().endsWith(".sas7bdat")
          ) {
            const panel = this.webviewManager.panels[item.uid].getPanel();
            panel.onDidDispose(async () => {
              try {
                await options.onClose();
              } catch (error) {
                void window.showErrorMessage(
                  l10n.t(
                    "Unable to delete temporary dataset library: {message}",
                    {
                      message:
                        error instanceof Error ? error.message : String(error),
                    },
                  ),
                );
              }
            });
          }
        },
      ),
      commands.registerCommand("SAS.revealTable", (uid: string): boolean => {
        const viewer = this.webviewManager.panels[uid];
        if (!viewer) {
          return false;
        }
        viewer.display();
        return true;
      }),
      commands.registerCommand("SAS.viewExternalTable", (uri: Uri) =>
        this.viewExternalTable(uri),
      ),
      commands.registerCommand("SAS.refreshLibraries", () => this.refresh()),
      commands.registerCommand("SAS.closeTable", (uid: string): boolean => {
        const viewer = this.webviewManager.panels[uid];
        if (!viewer) {
          return false;
        }
        viewer.getPanel().dispose();
        return true;
      }),
      commands.registerCommand("SAS.deleteTable", async (item: LibraryItem) => {
        const selectedItems = treeViewSelections(
          this.libraryDataProvider.treeView,
          item,
        ).filter((item) => item.type === TableType && !item.readOnly);

        if (selectedItems.length === 0) {
          return;
        }

        const result = await window.showWarningMessage(
          l10n.t(
            selectedItems.length > 1
              ? Messages.TablesDeletionWarning
              : Messages.TableDeletionWarning,
          ),
          { modal: true },
          "Delete",
        );

        if (result !== "Delete") {
          return;
        }

        this.closeTableViewers(selectedItems);

        try {
          await this.libraryDataProvider.deleteTables(selectedItems);
        } catch (error) {
          window.showErrorMessage(error.message);
        }
      }),
      commands.registerCommand(
        "SAS.downloadTable",
        async (item: LibraryItem) => {
          let dataFilePath: string = "";
          if (
            env.remoteName !== undefined &&
            workspace.workspaceFolders &&
            workspace.workspaceFolders.length > 0
          ) {
            // start from 'rootPath' workspace folder
            dataFilePath = workspace.workspaceFolders[0].uri.fsPath;
          }
          dataFilePath = path.join(
            dataFilePath,
            `${item.library}.${item.name}.csv`.toLocaleLowerCase(),
          );

          // display save file dialog
          const uri = await window.showSaveDialog({
            defaultUri: Uri.file(dataFilePath),
          });

          if (!uri) {
            return;
          }

          const stream = createWriteStream(uri.fsPath);
          await this.libraryDataProvider.writeTableContentsToStream(
            stream,
            item,
          );
        },
      ),
      commands.registerCommand(
        "SAS.showTableProperties",
        async (item: LibraryItem) => {
          await this.displayTableProperties(item);
        },
      ),
      commands.registerCommand("SAS.collapseAllLibraries", () => {
        commands.executeCommand(
          "workbench.actions.treeView.librarydataprovider.collapseAll",
        );
      }),
      workspace.onDidChangeConfiguration((event: ConfigurationChangeEvent) => {
        if (!event.affectsConfiguration("SAS.connectionProfiles")) {
          return;
        }

        const currentActiveProfile = profileConfig.getActiveProfileSnapshot();

        const activeProfileChanged = hasActiveProfileChanged(
          this.previousActiveProfile,
          currentActiveProfile,
        );

        this.previousActiveProfile = currentActiveProfile;

        if (activeProfileChanged) {
          this.refresh();
        }
      }),
    ];
  }

  public async refresh(): Promise<void> {
    this.libraryDataProvider.useAdapter(this.libraryAdapterForConnectionType());
  }

  public refreshOpenTableViewers(): void {
    Object.values(this.webviewManager.panels).forEach((panel) => {
      if (
        panel instanceof DataViewer ||
        panel instanceof TablePropertiesViewer
      ) {
        panel.refreshData();
      }
    });
  }

  private closeTableViewers(items: LibraryItem[]): void {
    for (const item of items) {
      [item.uid, `properties-${item.uid}`].forEach((key) =>
        this.webviewManager.panels[key]?.dispose(),
      );
    }
  }

  private async viewExternalTable(uri: Uri): Promise<void> {
    const profile = profileConfig.getProfileByName(
      profileConfig.getActiveProfile(),
    );
    if (profile?.connectionType !== ConnectionType.Rest) {
      throw new Error(
        l10n.t(
          "Viewing external tables requires an active SAS Viya connection profile.",
        ),
      );
    }

    const library = this.libraryDataProvider.getTempLibname(uri.path);
    const path = uri.path.slice(0, uri.path.lastIndexOf("/"));

    const name = this.getFilenameNoExt(uri);
    const item: LibraryItem = {
      uid: `${library}.${name}`,
      id: name,
      name,
      type: "table",
      library,
      readOnly: true,
    };

    let sessionId = undefined;
    if (uri.scheme === SASClinicalRepository) {
      sessionId = uri.path.split("/").filter(Boolean)[3];

      const info = this.libraryDataProvider.getDataViewInfo(uri);
      if (info) {
        this.libraryDataProvider.setDataViewInfo(uri, { ...info, library });
        await this.libraryDataProvider.invalidateStaleClinicalVersionLibraries(
          info.itemId,
          uri,
          library,
        );
      }
    } else {
      sessionId = new URLSearchParams(uri.query).get("sessionId");
    }

    if (!sessionId) {
      throw new Error(
        l10n.t(Messages.InvalidSASTable, { uri: uri.toString() }),
      );
    }

    const libraries = await this.libraryDataProvider.getLibraries({
      sessionId,
      filter: library,
    });
    if (libraries.length === 0) {
      await this.libraryDataProvider.createLibrary({
        sessionId,
        engine: "V9",
        name: library,
        path: path,
      });
    }

    // Set up the table for display.
    const paginator = this.libraryDataProvider.getTableResultSet(item);
    const fetchColumns = () => this.libraryDataProvider.fetchColumns(item);

    this.webviewManager.render(
      new DataViewer(
        this.extensionUri,
        item.uid,
        paginator,
        fetchColumns,
        (columnName: string) => {
          void this.displayTableProperties(item, true, columnName);
        },
        true,
        () => this.libraryDataProvider.getTableInfo(item),
      ),
      item.uid,
    );
  }

  private getFilenameNoExt(uri: Uri): string {
    const pathParts = uri.path.split("/").filter(Boolean);
    const pathName = pathParts.at(-1);
    const name =
      pathParts.length >= 2 || (uri.authority && pathName)
        ? pathName
        : (pathName || uri.authority).split(".").slice(1).join(".");

    if (!name) {
      throw new Error(
        l10n.t(Messages.InvalidSASTable, { uri: uri.toString() }),
      );
    }

    const extensionIndex = name.lastIndexOf(".");
    return extensionIndex >= 0 ? name.slice(0, extensionIndex) : name;
  }

  private async displayTableProperties(
    item: LibraryItem,
    showPropertiesTab: boolean = false,
    focusedColumn?: string,
  ) {
    try {
      const tableInfo = await this.libraryDataProvider.getTableInfo(item);
      const columns = await this.libraryDataProvider.fetchColumns(item);

      this.webviewManager.render(
        new TablePropertiesViewer(
          this.extensionUri,
          item.uid,
          tableInfo,
          columns,
          showPropertiesTab,
          focusedColumn,
          () => this.libraryDataProvider.getTableInfo(item),
          () => this.libraryDataProvider.fetchColumns(item),
        ),
        `properties-${item.uid}`,
        true,
      );
    } catch (error) {
      window.showErrorMessage(
        `Failed to load table properties: ${error.message}`,
      );
    }
  }

  private clearTemporaryDataViewData(
    input: unknown,
  ): Promise<void> | undefined {
    const uri =
      input instanceof Uri
        ? input
        : input instanceof TabInputCustom
          ? input.uri
          : undefined;
    if (!uri) {
      return;
    }

    const uriLower = uri.toString().toLocaleLowerCase();
    if (uriLower.startsWith(SASClinicalRepository)) {
      this.libraryDataProvider.cleanupClinicalRepositoryDataView(uriLower);
    }
  }

  private libraryAdapterForConnectionType(): LibraryAdapter | undefined {
    const activeProfile = profileConfig.getProfileByName(
      profileConfig.getActiveProfile(),
    );

    if (!activeProfile) {
      return;
    }

    return new LibraryAdapterFactory().create(
      activeProfile.connectionType,
      () => this.libraryDataProvider.refresh(),
    );
  }
}

export default LibraryNavigator;
