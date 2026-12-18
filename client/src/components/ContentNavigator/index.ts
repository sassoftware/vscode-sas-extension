// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  ConfigurationChangeEvent,
  Disposable,
  Event,
  ExtensionContext,
  OpenDialogOptions,
  ProgressLocation,
  TabInputCustom,
  Uri,
  commands,
  env,
  l10n,
  window,
  workspace,
} from "vscode";

import { profileConfig } from "../../commands/profile";
import { getGlobalStorageUri } from "../ExtensionContext";
import LibraryAdapterFactory from "../LibraryNavigator/LibraryAdapterFactory";
import LibraryModel from "../LibraryNavigator/LibraryModel";
import { SubscriptionProvider } from "../SubscriptionProvider";
import {
  type ActiveProfileSnapshot,
  ConnectionType,
  ProfileWithFileRootOptions,
  hasActiveProfileChanged,
} from "../profile";
import { treeViewSelections } from "../utils/treeViewSelections";
import ContentAdapterFactory from "./ContentAdapterFactory";
import ContentDataProvider from "./ContentDataProvider";
import { ContentModel } from "./ContentModel";
import { Messages } from "./const";
import { NotebookToFlowConverter } from "./convert";
import {
  ContentAdapter,
  ContentItem,
  ContentNavigatorConfig,
  ContentSourceType,
  FileManipulationEvent,
} from "./types";
import { isContainer as getIsContainer, isItemInRecycleBin } from "./utils";

const fileValidator = (
  value: string,
  sourceType: ContentSourceType = ContentSourceType.SASContent,
): string | null => {
  const invalidChars =
    sourceType === ContentSourceType.SASServer
      ? /[?/\\*"|:<>]/g
      : /[;/\\{}<>]/g;
  return !invalidChars.test(value) && /^([^/<>\\]+)\.\w+$/.test(value)
    ? null
    : Messages.FileValidationError;
};

const flowFileValidator = (
  value: string,
  sourceType: ContentSourceType = ContentSourceType.SASContent,
): string | null => {
  let res = fileValidator(value, sourceType);
  if (!value.endsWith(".flw")) {
    res = Messages.InvalidFlowFileNameError;
  }
  return res;
};

const folderValidator = (
  value: string,
  sourceType: ContentSourceType,
): string | null => {
  const regex =
    sourceType === ContentSourceType.SASServer
      ? new RegExp(/[:/?\\*"|<>]/g)
      : new RegExp(/[/;\\{}<>]/g);

  return value.length <= 100 && !regex.test(value)
    ? null
    : Messages.FolderValidationError;
};

class ContentNavigator implements SubscriptionProvider {
  private contentDataProvider: ContentDataProvider;
  private contentModel: ContentModel;
  private registrationSubscriptions: Disposable[];
  private sourceType: ContentNavigatorConfig["sourceType"];
  private temporaryImageUris = new Map<string, Uri>();
  // Maps a dataset's server path to the uid of its open DataViewer panel.
  private openDatasetViewers = new Map<string, string>();
  private treeIdentifier: ContentNavigatorConfig["treeIdentifier"];
  private previousActiveProfile: ActiveProfileSnapshot;

  constructor(context: ExtensionContext, config: ContentNavigatorConfig) {
    this.sourceType = config.sourceType;
    this.treeIdentifier = config.treeIdentifier;
    this.contentModel = new ContentModel(
      this.contentAdapterForConnectionType(),
    );
    this.contentDataProvider = new ContentDataProvider(
      this.contentModel,
      this.openDatasetViewers,
      context.extensionUri,
      config,
    );
    this.previousActiveProfile = profileConfig.getActiveProfileSnapshot();

    this.registrationSubscriptions = [
      workspace.registerFileSystemProvider(
        config.sourceType,
        this.contentDataProvider,
      ),
      workspace.registerTextDocumentContentProvider(
        `${config.sourceType}ReadOnly`,
        this.contentDataProvider,
      ),
    ];

    // Remove any image preview cache files left behind by a previous session
    // (e.g. VS Code was force-closed or the extension host crashed/timed-out
    // before the dispose cleanup could run).
    void this.purgeImagePreviewCache();
  }

  get onDidManipulateFile(): Event<FileManipulationEvent> {
    return this.contentDataProvider.onDidManipulateFile;
  }

  public getSubscriptions(): Disposable[] {
    const SAS = `SAS.${this.sourceType === ContentSourceType.SASContent ? "content" : "server"}`;
    const imageExtensions = [
      "png",
      "jpg",
      "jpeg",
      "gif",
      "bmp",
      "tiff",
      "webp",
      "svg",
    ];
    return [
      ...this.registrationSubscriptions,
      ...this.contentDataProvider.getSubscriptions(),
      window.tabGroups.onDidChangeTabs(async ({ closed }) => {
        await Promise.all(
          closed.map((tab) => this.deleteTemporaryImageUri(tab.input)),
        );
      }),
      new Disposable(() => {
        void this.purgeImagePreviewCache();
      }),
      commands.registerCommand(
        `${SAS}.openResource`,
        async (resource: ContentItem) => {
          if (!resource) {
            return;
          }
          const extension =
            resource.name?.split(".").pop()?.toLowerCase() || "";
          if (extension === "sas7bdat") {
            await this.openDataset(resource);
            return;
          }
          const isImage = imageExtensions.includes(extension);

          if (!isImage) {
            await this.defaultOpenResource(resource);
            return;
          }

          const imagePreviewCacheUri = this.imagePreviewCacheUri();
          try {
            await workspace.fs.readDirectory(imagePreviewCacheUri);
          } catch {
            await workspace.fs.createDirectory(imagePreviewCacheUri);
          }

          const safeName =
            resource.name?.replace(/[\\/:*?"<>|]/g, "_") || "image.png";
          const localUri = Uri.joinPath(
            imagePreviewCacheUri,
            `${Date.now()}-${safeName}`,
          );

          const bytes = await this.contentModel.getContentByUri(
            resource.vscUri,
          );
          await workspace.fs.writeFile(localUri, bytes);
          this.temporaryImageUris.set(localUri.toString(), localUri);
          try {
            await commands.executeCommand(
              "vscode.openWith",
              localUri,
              "imagePreview.previewEditor",
            );
          } catch {
            await this.deleteTemporaryImageUri(localUri);
          }
        },
      ),
      commands.registerCommand(`${SAS}.openLocalDataset`, (uri: Uri) =>
        this.openLocalDataset(uri),
      ),
      commands.registerCommand(
        `${SAS}.deleteResource`,
        async (item: ContentItem) => {
          const resource = this.getTreeViewSelections(item).filter((resource) =>
            resource.contextValue?.includes("delete"),
          );
          if (!resource.length) {
            return;
          }

          const deleteStates = await Promise.all(
            resource.map(async (resource) => {
              const isContainer = getIsContainer(resource);
              return {
                resource,
                isContainer,
                // skip dirty check for items already in Recycle Bin
                hasUnsavedFiles:
                  isContainer && !isItemInRecycleBin(resource)
                    ? await this.contentDataProvider.checkFolderDirty(resource)
                    : false,
                moveToRecycleBin:
                  this.contentDataProvider.canRecycleResource(resource),
              };
            }),
          );

          if (!(await this.confirmDelete(deleteStates))) {
            return;
          }

          for (const deleteState of deleteStates) {
            const { resource, isContainer, moveToRecycleBin } = deleteState;
            const deleteResult = moveToRecycleBin
              ? await this.contentDataProvider.recycleResource(resource)
              : await this.contentDataProvider.deleteResource(resource);
            if (!deleteResult) {
              window.showErrorMessage(
                isContainer
                  ? Messages.FolderDeletionError
                  : Messages.FileDeletionError,
              );
            }
          }
        },
      ),
      commands.registerCommand(
        `${SAS}.restoreResource`,
        async (item: ContentItem) => {
          this.getTreeViewSelections(item).forEach(
            async (resource: ContentItem) => {
              const isContainer = getIsContainer(resource);
              if (!(await this.contentDataProvider.restoreResource(resource))) {
                window.showErrorMessage(
                  isContainer
                    ? Messages.FolderRestoreError
                    : Messages.FileRestoreError,
                );
              }
            },
          );
        },
      ),
      commands.registerCommand(`${SAS}.emptyRecycleBin`, async () => {
        if (
          !(await window.showWarningMessage(
            Messages.EmptyRecycleBinWarningMessage,
            { modal: true },
            Messages.DeleteButtonLabel,
          ))
        ) {
          return;
        }
        if (!(await this.contentDataProvider.emptyRecycleBin())) {
          window.showErrorMessage(Messages.EmptyRecycleBinError);
        }
      }),
      commands.registerCommand(`${SAS}.refreshContent`, () =>
        this.contentDataProvider.refresh(),
      ),
      commands.registerCommand(
        `${SAS}.addFileResource`,
        async (resource: ContentItem) => {
          const fileName = await window.showInputBox({
            prompt: Messages.NewFilePrompt,
            title: Messages.NewFileTitle,
            validateInput: (fileName) =>
              fileValidator(fileName, this.sourceType),
          });
          if (!fileName) {
            return;
          }

          const newUri = await this.contentDataProvider.createFile(
            resource,
            fileName,
          );
          this.contentDataProvider.handleCreationResponse(
            resource,
            newUri,
            l10n.t(Messages.NewFileCreationError, { name: fileName }),
          );

          if (newUri) {
            await commands.executeCommand("vscode.open", newUri);
          }
        },
      ),
      commands.registerCommand(
        `${SAS}.addFolderResource`,
        async (resource: ContentItem) => {
          const folderName = await window.showInputBox({
            prompt: Messages.NewFolderPrompt,
            title: Messages.NewFolderTitle,
            validateInput: (folderName) =>
              folderValidator(folderName, this.sourceType),
          });
          if (!folderName) {
            return;
          }

          const newUri = await this.contentDataProvider.createFolder(
            resource,
            folderName,
          );
          this.contentDataProvider.handleCreationResponse(
            resource,
            newUri,
            l10n.t(Messages.NewFolderCreationError, { name: folderName }),
          );
        },
      ),
      commands.registerCommand(
        `${SAS}.renameResource`,
        async (resource: ContentItem) => {
          const isContainer = getIsContainer(resource);

          const name = await window.showInputBox({
            prompt: Messages.RenamePrompt,
            title: isContainer
              ? Messages.RenameFolderTitle
              : Messages.RenameFileTitle,
            value: resource.name,
            validateInput: isContainer
              ? (value) => folderValidator(value, this.sourceType)
              : (value) => fileValidator(value, this.sourceType),
          });
          if (!name || name === resource.name) {
            return;
          }

          const newUri = await this.contentDataProvider.renameResource(
            resource,
            name,
          );

          if (!newUri) {
            window.showErrorMessage(
              l10n.t(Messages.RenameError, {
                oldName: resource.name,
                newName: name,
              }),
            );
            return;
          }

          this.contentDataProvider.refresh();
        },
      ),
      commands.registerCommand(
        `${SAS}.addToFavorites`,
        async (item: ContentItem) => {
          this.getTreeViewSelections(item).forEach(
            async (resource: ContentItem) => {
              if (
                !(await this.contentDataProvider.addToMyFavorites(resource))
              ) {
                window.showErrorMessage(Messages.AddToFavoritesError);
              }
            },
          );
        },
      ),
      commands.registerCommand(
        `${SAS}.removeFromFavorites`,
        async (item: ContentItem) => {
          this.getTreeViewSelections(item).forEach(
            async (resource: ContentItem) => {
              if (
                !(await this.contentDataProvider.removeFromMyFavorites(
                  resource,
                ))
              ) {
                window.showErrorMessage(Messages.RemoveFromFavoritesError);
              }
            },
          );
        },
      ),
      commands.registerCommand(
        `${SAS}.collapseAllContent`,
        this.collapseAllContent.bind(this),
      ),
      commands.registerCommand(
        `${SAS}.convertNotebookToFlow`,
        async (resource: ContentItem | Uri) => {
          await this.contentModel.connect(this.viyaEndpoint());
          const notebookToFlowConverter = new NotebookToFlowConverter(
            resource,
            this.contentModel,
            this.viyaEndpoint(),
            this.sourceType,
          );

          const inputName = notebookToFlowConverter.inputName;
          // Open window to chose the name and location of the new .flw file
          const outputName = await window.showInputBox({
            prompt: Messages.ConvertNotebookToFlowPrompt,
            value: inputName.replace(".sasnb", ".flw"),
            validateInput: (value) => flowFileValidator(value, this.sourceType),
          });

          if (!outputName) {
            // User canceled the input box
            return;
          }

          await window.withProgress(
            {
              location: ProgressLocation.Notification,
              title: l10n.t("Converting SAS notebook to flow..."),
            },
            async () => {
              if (!(await notebookToFlowConverter.establishConnection())) {
                window.showErrorMessage(Messages.StudioConnectionError);
                return;
              }

              let parentItem;
              try {
                const response =
                  await notebookToFlowConverter.convert(outputName);
                parentItem = response.parentItem;
                if (!response.folderName) {
                  throw new Error(Messages.NotebookToFlowConversionError);
                }

                window.showInformationMessage(
                  l10n.t(Messages.NotebookToFlowConversionSuccess, {
                    folderName: response.folderName,
                  }),
                );

                this.contentDataProvider.refresh();
              } catch (e) {
                window.showErrorMessage(e.message);
                this.contentDataProvider.reveal(parentItem);
              }
            },
          );
        },
      ),
      commands.registerCommand(
        `${SAS}.downloadResource`,
        async (resource: ContentItem) => {
          const selections = this.getTreeViewSelections(resource);
          const uris = await window.showOpenDialog({
            title: l10n.t("Choose where to save your files."),
            openLabel: l10n.t("Save"),
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
          });
          const uri = uris && uris.length > 0 ? uris[0] : undefined;

          if (!uri) {
            return;
          }

          await window.withProgress(
            {
              location: ProgressLocation.Notification,
              title: l10n.t("Downloading files..."),
            },
            async () => {
              await this.contentDataProvider.downloadContentItems(
                uri,
                selections,
                this.contentDataProvider.treeView.selection,
              );
            },
          );
        },
      ),
      // Below, we have three commands to upload files. Mac is currently the only
      // platform that supports uploading both files and folders. So, for any platform
      // that isn't Mac, we list a distinct upload file(s) or upload folder(s) command.
      // See the `OpenDialogOptions` interface for more information.
      commands.registerCommand(
        `${SAS}.uploadResource`,
        async (resource: ContentItem) => this.uploadResource(resource),
      ),
      commands.registerCommand(
        `${SAS}.uploadFileResource`,
        async (resource: ContentItem) =>
          this.uploadResource(resource, { canSelectFolders: false }),
      ),
      commands.registerCommand(
        `${SAS}.uploadFolderResource`,
        async (resource: ContentItem) =>
          this.uploadResource(resource, { canSelectFiles: false }),
      ),
      commands.registerCommand(
        `${SAS}.copyPath`,
        async (resource: ContentItem) => {
          const path = await this.contentDataProvider.getPathOfItem(resource);
          if (path) {
            await env.clipboard.writeText(path);
          }
        },
      ),
      workspace.onDidChangeConfiguration(
        async (event: ConfigurationChangeEvent) => {
          if (!event.affectsConfiguration("SAS.connectionProfiles")) {
            return;
          }

          const currentActiveProfile = profileConfig.getActiveProfileSnapshot();

          const activeProfileChanged = hasActiveProfileChanged(
            this.previousActiveProfile,
            currentActiveProfile,
          );

          this.previousActiveProfile = currentActiveProfile;

          if (!activeProfileChanged) {
            return;
          }

          const endpoint = this.viyaEndpoint();
          this.collapseAllContent();
          const contentModel = new ContentModel(
            this.contentAdapterForConnectionType(),
          );
          this.contentDataProvider.useModel(contentModel);
          this.contentModel = contentModel;
          if (endpoint) {
            await this.contentDataProvider.connect(endpoint);
          } else {
            await this.contentDataProvider.refresh();
          }
        },
      ),
    ];
  }

  private async defaultOpenResource(item: ContentItem): Promise<void> {
    const itemUri = await this.contentModel.getUri(item, false);
    await commands.executeCommand("vscode.open", itemUri);
  }

  private async openDataset(
    item: ContentItem,
    localPath?: string,
    onClose?: () => Promise<void>,
  ): Promise<void> {
    try {
      const profile = profileConfig.getProfileByName(
        profileConfig.getActiveProfile(),
      );

      if (this.sourceType !== ContentSourceType.SASServer) {
        throw new Error(
          l10n.t("Opening dataset files requires SAS Server navigation"),
        );
      }

      const itemPath = await this.contentDataProvider.getPathOfItem(item);
      const normalizedPath = itemPath?.replace(/\\/g, "/");
      const separator = normalizedPath?.lastIndexOf("/") ?? -1;
      if (separator < 0) {
        throw new Error(l10n.t("Unable to determine the dataset folder."));
      }

      // used specifically for openDatasetViewers
      const openDatasetPath = localPath ?? normalizedPath;
      const openViewerUid = this.openDatasetViewers.get(openDatasetPath);
      if (
        openViewerUid &&
        (await commands.executeCommand<boolean>(
          "SAS.revealTable",
          openViewerUid,
        ))
      ) {
        return;
      }
      this.openDatasetViewers.delete(openDatasetPath);

      const folderPath =
        separator === 0 ? "/" : normalizedPath.slice(0, separator);
      const adapter = new LibraryAdapterFactory().create(
        profile.connectionType,
      );
      const library = await adapter.acquireTemporaryLibrary(folderPath);
      const model = new LibraryModel(adapter);
      const tables = await model.getTables({
        uid: library.name,
        id: library.name,
        name: library.name,
        type: "library",
        readOnly: true,
      });
      const tableName = item.name.slice(0, -".sas7bdat".length);
      const table = tables.find(
        (table) => table.name.toLowerCase() === tableName.toLowerCase(),
      );
      if (!table) {
        throw new Error(
          l10n.t("Dataset {name} was not found in its server folder.", {
            name: item.name,
          }),
        );
      }

      this.openDatasetViewers.set(openDatasetPath, table.uid);
      await commands.executeCommand(
        "SAS.viewTable",
        table,
        model.getTableResultSet(table),
        () => model.fetchColumns(table),
        {
          fileName: item.name,
          onClose: async () => {
            if (this.openDatasetViewers.get(openDatasetPath) === table.uid) {
              this.openDatasetViewers.delete(openDatasetPath);
            }
            await library.delete();
            await onClose?.();
          },
        },
      );
    } catch (error) {
      this.showOpenDatasetError(error);
      // if there are any issues opening the table, we still want to run the
      // onClose callback to do any necessary cleanup
      await onClose?.();
    }
  }

  private async openLocalDataset(uri: Uri): Promise<void> {
    if (!uri) {
      return;
    }
    let uploadedFile: ContentItem | undefined;
    let uploadFolder: ContentItem | undefined;
    const cleanUpUpload = async () => {
      try {
        if (uploadedFile) {
          await this.contentModel.delete(uploadedFile);
        }
      } catch {
        // Ignore cleanup failures for uploaded temporary datasets.
      } finally {
        if (uploadFolder) {
          await this.contentModel.delete(uploadFolder);
        }
      }
    };

    try {
      const localPath = "local:" + uri.path;
      const fileName = uri.path.split("/").pop() || "";
      const tmpFolderName = `local-table-${Date.now()}`;

      const openViewerUid = this.openDatasetViewers.get(localPath);
      if (
        openViewerUid &&
        (await commands.executeCommand<boolean>(
          "SAS.revealTable",
          openViewerUid,
        ))
      ) {
        return;
      }
      this.openDatasetViewers.delete(localPath);

      const item = await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: l10n.t("Uploading {name} to SAS server...", {
            name: fileName,
          }),
        },
        async () => {
          const adapter = this.contentModel.getAdapter();
          if ("setup" in adapter && typeof adapter.setup === "function") {
            await adapter.setup();
          }

          // A unique folder keeps the original file name (and therefore the
          // table name) while avoiding collisions with other files in /tmp.
          const tmpFolder = await this.contentModel.getTemporaryFolder();
          uploadFolder = tmpFolder
            ? await this.contentModel.createFolder(tmpFolder, tmpFolderName)
            : undefined;

          if (!uploadFolder) {
            throw new Error(
              l10n.t("Unable to create a temporary folder in /tmp."),
            );
          }

          const contents = await workspace.fs.readFile(uri);
          uploadedFile = await this.contentModel.createFile(
            uploadFolder,
            fileName,
            contents,
          );
          if (!uploadedFile) {
            throw new Error(
              l10n.t("Unable to upload {name} to SAS server.", {
                name: fileName,
              }),
            );
          }

          return uploadedFile;
        },
      );

      await this.openDataset(item, localPath, cleanUpUpload);
    } catch (error) {
      await cleanUpUpload();
      this.showOpenDatasetError(error);
    }
  }

  private showOpenDatasetError(error: unknown): void {
    void window.showErrorMessage(
      l10n.t("Unable to open dataset: {message}", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  private imagePreviewCacheUri(): Uri {
    return Uri.joinPath(getGlobalStorageUri(), "imagePreviewCache");
  }

  private async deleteTemporaryImageUri(input: unknown): Promise<void> {
    const uri =
      input instanceof Uri
        ? input
        : input instanceof TabInputCustom
          ? input.uri
          : undefined;
    if (!uri) {
      return;
    }

    const key = uri.toString();
    const temporaryUri = this.temporaryImageUris.get(key);
    if (!temporaryUri) {
      return;
    }

    this.temporaryImageUris.delete(key);
    try {
      await workspace.fs.delete(temporaryUri);
    } catch {
      // Ignore cleanup failures for preview cache files.
    }
  }

  private async purgeImagePreviewCache(): Promise<void> {
    this.temporaryImageUris.clear();
    try {
      await workspace.fs.delete(this.imagePreviewCacheUri(), {
        recursive: true,
        useTrash: false,
      });
    } catch {
      // Nothing to clean up if the cache directory does not exist.
    }
  }

  private async collapseAllContent() {
    const collapeAllCmd = `workbench.actions.treeView.${this.treeIdentifier}.collapseAll`;
    const commandExists = (await commands.getCommands()).find(
      (c) => c === collapeAllCmd,
    );
    if (commandExists) {
      commands.executeCommand(collapeAllCmd);
    }
  }

  private async confirmDelete(
    deleteStates: {
      resource: ContentItem;
      isContainer: boolean;
      hasUnsavedFiles: boolean;
      moveToRecycleBin: boolean;
    }[],
  ): Promise<boolean> {
    const requiresPermanentDelete = deleteStates.some(
      ({ moveToRecycleBin }) => !moveToRecycleBin,
    );
    const hasDirtyFolders = deleteStates.some(
      ({ hasUnsavedFiles }) => hasUnsavedFiles,
    );
    const selectedFolderCount = deleteStates.filter(
      ({ isContainer }) => isContainer,
    ).length;

    let confirmed = true;
    if (hasDirtyFolders) {
      confirmed = !!(await window.showWarningMessage(
        l10n.t(
          selectedFolderCount === 1
            ? Messages.DirtyFolderWarningSingle
            : Messages.DirtyFolderWarning,
        ),
        { modal: true },
        requiresPermanentDelete
          ? Messages.DeleteButtonLabel
          : Messages.MoveToRecycleBinLabel,
      ));
    } else if (requiresPermanentDelete) {
      const message =
        deleteStates.length === 1
          ? l10n.t(Messages.DeleteWarningMessage, {
              name: deleteStates[0].resource.name,
            })
          : l10n.t(Messages.DeleteDirtyItemsWarningMessage, {
              count: deleteStates.length,
            });

      confirmed = !!(await window.showWarningMessage(
        message,
        { modal: true },
        Messages.DeleteButtonLabel,
      ));
    }

    return confirmed;
  }

  private async uploadResource(
    resource: ContentItem,
    openDialogOptions: Partial<OpenDialogOptions> = {},
  ) {
    const uris: Uri[] = await window.showOpenDialog({
      canSelectFolders: true,
      canSelectMany: true,
      canSelectFiles: true,
      ...openDialogOptions,
    });
    if (!uris) {
      return;
    }

    await window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: l10n.t("Uploading files..."),
      },
      async () => {
        await this.contentDataProvider.uploadUrisToTarget(uris, resource);
      },
    );
  }

  private viyaEndpoint(): string {
    const activeProfile = profileConfig.getProfileByName(
      profileConfig.getActiveProfile(),
    );
    return activeProfile &&
      activeProfile.connectionType === ConnectionType.Rest &&
      !activeProfile.serverId
      ? activeProfile.endpoint
      : "";
  }

  private getTreeViewSelections(item: ContentItem): ContentItem[] {
    const items = treeViewSelections(this.contentDataProvider.treeView, item);

    const uris: string[] = items.map(({ uri }: ContentItem) => uri);

    // If we have a selection that is a child of something we've already selected,
    // lets filter it out (i.e. we don't need to include it twice)
    return items.filter(
      ({ parentFolderUri }: ContentItem) => !uris.includes(parentFolderUri),
    );
  }

  private contentAdapterForConnectionType(): ContentAdapter | undefined {
    const activeProfile = profileConfig.getProfileByName(
      profileConfig.getActiveProfile(),
    );

    if (!activeProfile) {
      return;
    }

    const profileWithFileRootOptions = getProfileWithFileRootOptions();
    return new ContentAdapterFactory().create(
      activeProfile.connectionType,
      profileWithFileRootOptions?.fileNavigationCustomRootPath,
      profileWithFileRootOptions?.fileNavigationRoot,
      profileWithFileRootOptions?.globalShortcuts,
      this.sourceType,
      activeProfile.connectionType === ConnectionType.Rest
        ? activeProfile.display
        : undefined,
    );

    function getProfileWithFileRootOptions():
      ProfileWithFileRootOptions | undefined {
      switch (activeProfile.connectionType) {
        case ConnectionType.Rest:
        case ConnectionType.IOM:
        case ConnectionType.COM:
          return activeProfile;
        default:
          return undefined;
      }
    }
  }
}

export default ContentNavigator;
