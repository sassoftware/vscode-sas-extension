// Copyright © 2024, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { FileType, Uri, commands } from "vscode";

import { AxiosResponse } from "axios";

import { getSession } from "..";
import {
  FOLDER_SHORTCUT_ID,
  FOLDER_TYPES,
  GLOBAL_SHORTCUTS,
  GLOBAL_SHORTCUT_ID,
  GLOBAL_SHORTCUT_TYPE,
  Messages,
  SAS_SERVER_ROOT_FOLDER,
  SAS_SERVER_ROOT_FOLDERS,
  SERVER_FOLDER_ID,
  SERVER_FOLDER_SHORTCUTS,
  SERVER_SHORTCUT_FOLDER_TYPE,
  SHORTCUTS_FOLDER_TYPE,
} from "../../components/ContentNavigator/const";
import {
  AddChildItemProperties,
  ContentAdapter,
  ContentItem,
  RootFolderMap,
} from "../../components/ContentNavigator/types";
import {
  ContextMenuAction,
  ContextMenuProvider,
  createStaticFolder,
  getTypeName,
  homeDirectoryNameAndType,
  isReference,
  sortedContentItems,
} from "../../components/ContentNavigator/utils";
import { appendSessionLogFn } from "../../components/logViewer";
import {
  DisplayOptions,
  ProfileWithFileRootOptions,
} from "../../components/profile";
import { FileProperties, FileSystemApi } from "./api/compute";
import { getApiConfig } from "./common";
import {
  getLink,
  getResourceId,
  getResourceIdFromItem,
  getSasServerUri,
} from "./util";

export const SAS_SERVER_HOME_DIRECTORY = "SAS_SERVER_HOME_DIRECTORY";
const SAS_FILE_SEPARATOR = "~fs~";

class RestServerAdapter implements ContentAdapter {
  protected baseUrl: string;
  protected fileSystemApi: ReturnType<typeof FileSystemApi>;
  protected sessionId: string;
  private rootFolders: RootFolderMap;
  private fileMetadataMap: {
    [id: string]: { etag: string; lastModified?: string; contentType?: string };
  };
  private fileNavigationSetByAdmin: boolean;
  private contextMenuProvider: ContextMenuProvider;

  public constructor(
    protected fileNavigationCustomRootPath: ProfileWithFileRootOptions["fileNavigationCustomRootPath"],
    protected fileNavigationRoot: ProfileWithFileRootOptions["fileNavigationRoot"],
    protected globalShortcuts: ProfileWithFileRootOptions["globalShortcuts"],
    protected display?: DisplayOptions["display"],
  ) {
    this.rootFolders = {};
    this.fileMetadataMap = {};
    this.fileNavigationSetByAdmin = false;
    this.contextMenuProvider = new ContextMenuProvider(
      [
        ContextMenuAction.CreateChild,
        ContextMenuAction.Delete,
        ContextMenuAction.Update,
        ContextMenuAction.CopyPath,
        ContextMenuAction.AllowDownload,
      ],
      {
        [ContextMenuAction.CopyPath]: (item) =>
          ![SERVER_FOLDER_ID, FOLDER_SHORTCUT_ID, GLOBAL_SHORTCUT_ID].includes(
            item.id,
          ),
      },
    );
  }

  addChildItem: (
    childItemUri: string | undefined,
    parentItemUri: string | undefined,
    properties: AddChildItemProperties,
  ) => Promise<boolean>;
  recycleItem?: (item: ContentItem) => Promise<{ newUri?: Uri; oldUri?: Uri }>;
  restoreItem?: (item: ContentItem) => Promise<boolean>;

  private async establishConnection() {
    const session = getSession();
    session.onSessionLogFn = appendSessionLogFn;
    await session.setup(true);
    this.sessionId = session?.sessionId();

    // Overwrite file nav settings with data coming from the compute context
    if (session.contextAttributes) {
      const attributes = await session.contextAttributes();
      if (attributes) {
        if (
          attributes.fileNavigationCustomRootPath ||
          attributes.fileNavigationRoot
        ) {
          this.fileNavigationSetByAdmin = true;
          this.fileNavigationCustomRootPath =
            attributes.fileNavigationCustomRootPath ?? "";
          this.fileNavigationRoot = attributes.fileNavigationRoot ?? "USER";
        }
        // What we get from the compute context is a string, so we'll make sure it is a valid boolean
        const allowDownload = attributes.allowDownload?.toLowerCase();
        if (allowDownload === "true" || allowDownload === "false") {
          commands.executeCommand(
            "setContext",
            "SAS.allowDownload",
            allowDownload === "true",
          );
        }
      }
    }

    return this.sessionId;
  }

  public async connect(): Promise<void> {
    await this.establishConnection();
    // This proxies all calls to the fileSystem api to reconnect
    // if we ever get a 401 (unauthorized)
    const reconnect = async () => {
      return await this.establishConnection();
    };
    this.fileSystemApi = new Proxy(FileSystemApi(getApiConfig()), {
      get: function (target, property) {
        if (typeof target[property] === "function") {
          return new Proxy(target[property], {
            apply: async function (target, _this, argList) {
              try {
                return await target(...argList);
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
              } catch (error) {
                // If we get any error, lets reconnect and try again. If we fail a second time,
                // then we can assume it's a "real" error
                const sessionId = await reconnect();

                // If we reconnected, lets make sure we update our session id
                if (argList.length && argList[0].sessionId) {
                  argList[0].sessionId = sessionId;
                }

                return await target(...argList);
              }
            },
          });
        }

        return target[property];
      },
    });
  }

  public connected(): boolean {
    return true;
  }

  public async setup(): Promise<void> {
    if (this.sessionId && this.fileSystemApi) {
      return;
    }

    await this.connect();
  }

  // TODO #417 Implement favorites
  public async addItemToFavorites(): Promise<boolean> {
    throw new Error("Method not implemented.");
  }

  // TODO #417 Implement favorites
  public async removeItemFromFavorites(): Promise<boolean> {
    throw new Error("Method not implemented.");
  }

  public async createNewFolder(
    parentItem: ContentItem,
    folderName: string,
  ): Promise<ContentItem | undefined> {
    try {
      const response = await this.fileSystemApi.createFileOrDirectory({
        sessionId: this.sessionId,
        fileOrDirectoryPath: this.getCreationPath(parentItem.uri),
        fileProperties: { name: folderName, isDirectory: true },
      });

      return this.filePropertiesToContentItem(response.data);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      return;
    }
  }

  public async createNewItem(
    parentItem: ContentItem,
    fileName: string,
    buffer?: ArrayBufferLike,
  ): Promise<ContentItem | undefined> {
    try {
      const response = await this.fileSystemApi.createFileOrDirectory({
        sessionId: this.sessionId,
        fileOrDirectoryPath: this.getCreationPath(parentItem.uri),
        fileProperties: { name: fileName, isDirectory: false },
      });

      const contentItem = this.filePropertiesToContentItem(response.data);
      this.updateFileMetadata(
        this.trimComputePrefix(contentItem.uri),
        response,
      );

      if (buffer) {
        await this.updateContentOfItemAtPath(
          this.trimComputePrefix(contentItem.uri),
          buffer,
        );
      }

      return contentItem;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      return;
    }
  }

  private getCreationPath(uri: string) {
    if (
      uri === SAS_SERVER_HOME_DIRECTORY &&
      this.fileNavigationRoot === "CUSTOM"
    ) {
      return (
        this.fileNavigationCustomRootPath.replace(/\//g, SAS_FILE_SEPARATOR) ||
        SAS_FILE_SEPARATOR
      );
    }
    return this.trimComputePrefix(uri);
  }

  public async deleteItem(item: ContentItem): Promise<boolean> {
    const filePath = this.trimComputePrefix(item.uri);
    try {
      await this.fileSystemApi.deleteFileOrDirectoryFromSystem({
        sessionId: this.sessionId,
        fileOrDirectoryPath: filePath,
        ifMatch: "",
      });
      delete this.fileMetadataMap[filePath];
      return true;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      return false;
    }
  }

  private getNavigationRoot(): string {
    if (this.fileNavigationRoot === "CUSTOM") {
      const navPath = this.fileNavigationCustomRootPath.split("/").join("~fs~");
      return `/compute/sessions/${this.sessionId}/files/${navPath}/members`;
    }
    return `/compute/sessions/${this.sessionId}/files/~fs~/members`;
  }

  public async getChildItems(parentItem: ContentItem): Promise<ContentItem[]> {
    // If the user is fetching child items of the root folder, give them the
    // "home" directory
    if (parentItem.id === SERVER_FOLDER_ID) {
      return [
        this.filePropertiesToContentItem(
          createStaticFolder(
            SAS_SERVER_HOME_DIRECTORY,
            ...homeDirectoryNameAndType(
              this.fileNavigationRoot,
              this.fileNavigationCustomRootPath,
            ),
            this.getNavigationRoot(),
            "getDirectoryMembers",
          ),
        ),
      ];
    }

    if (parentItem.uri === "FOLDER_SHORTCUTS_ID") {
      return [this.filePropertiesToContentItem(GLOBAL_SHORTCUTS)];
    }

    if (parentItem.uri === "GLOBAL_SHORTCUTS_ID") {
      // loop here creating a folder for each of the global paths
      const globals = [];
      const globalShortcuts = Object.keys(this.globalShortcuts ?? {});
      if (!!globalShortcuts && globalShortcuts.length > 0) {
        globalShortcuts.forEach((shortcutName) => {
          const shortcutUri = this.globalShortcuts[shortcutName];
          if (!!shortcutUri && !shortcutUri.startsWith("sascontent")) {
            const navPath = shortcutUri.split("/").join("~fs~");
            globals.push(
              this.filePropertiesToContentItem(
                createStaticFolder(
                  shortcutUri,
                  shortcutName,
                  SHORTCUTS_FOLDER_TYPE,
                  navPath,
                  "getDirectoryMembers",
                ),
              ),
            );
          }
        });
      }
      return globals;
    }

    const allItems = [];
    const limit = 100;
    let start = 0;
    let totalItemCount = 0;
    do {
      let response;
      try {
        response = await this.fileSystemApi.getDirectoryMembers({
          sessionId: this.sessionId,
          directoryPath: this.trimComputePrefix(
            getLink(parentItem.links, "GET", "getDirectoryMembers").uri,
          ).replace("/members", ""),
          limit,
          start,
          showAll: this.display?.showHiddenItems ?? false,
        });
      } catch (error) {
        // If this error is specifically related to file nav root settings, provide
        // better feedback to the user
        if (
          error.status === 404 &&
          parentItem.uri === SAS_SERVER_HOME_DIRECTORY &&
          this.fileNavigationRoot === "CUSTOM"
        ) {
          if (this.fileNavigationSetByAdmin) {
            throw new Error(Messages.FileNavigationRootAdminError);
          } else {
            throw new Error(Messages.FileNavigationRootUserError);
          }
        }
        throw error;
      }
      totalItemCount = response.data.count;

      allItems.push(
        ...response.data.items.map((childItem: FileProperties, index) => ({
          ...this.filePropertiesToContentItem(childItem),
          uid: `${parentItem.uid}/${index + start}`,
        })),
      );

      start += limit;
    } while (start < totalItemCount);

    return sortedContentItems(allItems);
  }

  public async getContentOfItem(item: ContentItem): Promise<Uint8Array> {
    const path = this.trimComputePrefix(item.uri);
    return await this.getContentOfItemAtPath(path);
  }

  public async getContentOfUri(uri: Uri): Promise<Uint8Array> {
    const path = this.trimComputePrefix(getResourceId(uri));
    return await this.getContentOfItemAtPath(path);
  }

  private async getContentOfItemAtPath(path: string): Promise<Uint8Array> {
    const response = await this.fileSystemApi.getFileContentFromSystem(
      {
        sessionId: this.sessionId,
        filePath: path,
      },
      {
        responseType: "arraybuffer",
      },
    );

    this.updateFileMetadata(path, response);

    // Disabling typescript checks on this line as this function is typed
    // to return AxiosResponse<void,any>. However, it appears to return
    // AxiosResponse<Uint8Array,>.
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    return response.data as unknown as Uint8Array;
  }

  public async getFolderPathForItem(): Promise<string> {
    // This is for creating a filename statement which won't work as expected for
    // file system files.
    return "";
  }

  public async getPathOfItem(item: ContentItem): Promise<string> {
    const uri =
      item.uri === SAS_SERVER_HOME_DIRECTORY
        ? this.getNavigationRoot().replace("/members", "")
        : item.uri;

    const path = this.trimComputePrefix(uri);
    return path.split(SAS_FILE_SEPARATOR).join("/").replace(/~sc~/g, ";");
  }

  public async getItemOfUri(uri: Uri): Promise<ContentItem> {
    const fileOrDirectoryPath = this.trimComputePrefix(getResourceId(uri));
    const response = await this.fileSystemApi.getFileorDirectoryProperties({
      sessionId: this.sessionId,
      fileOrDirectoryPath,
    });

    this.updateFileMetadata(fileOrDirectoryPath, response);

    return this.filePropertiesToContentItem(response.data);
  }

  public async getParentOfItem(
    item: ContentItem,
  ): Promise<ContentItem | undefined> {
    const fileOrDirectoryPath = this.getParentPathOfUri(
      this.trimComputePrefix(item.uri),
    );
    const response = await this.fileSystemApi.getFileorDirectoryProperties({
      sessionId: this.sessionId,
      fileOrDirectoryPath,
    });

    return this.filePropertiesToContentItem(response.data);
  }

  // TODO #417 Implement as part of favorites
  public getRootFolder(): ContentItem | undefined {
    return undefined;
  }

  public async getRootItems(): Promise<RootFolderMap> {
    await this.setup();

    for (let index = 0; index < SAS_SERVER_ROOT_FOLDERS.length; ++index) {
      const delegateFolderName = SAS_SERVER_ROOT_FOLDERS[index];
      const result =
        delegateFolderName === "@sasServerRoot"
          ? { data: SAS_SERVER_ROOT_FOLDER }
          : delegateFolderName === "@myShortcuts" &&
              this.fileNavigationRoot !== "CUSTOM"
            ? { data: SERVER_FOLDER_SHORTCUTS }
            : { data: undefined };

      if (result.data) {
        this.rootFolders[delegateFolderName] = {
          ...result.data,
          uid: `${index}`,
          ...this.filePropertiesToContentItem(result.data),
        };
      }
    }

    return this.rootFolders;
  }

  public async getTemporaryFolder(): Promise<ContentItem | undefined> {
    try {
      const response = await this.fileSystemApi.getFileorDirectoryProperties({
        sessionId: this.sessionId,
        fileOrDirectoryPath: `${SAS_FILE_SEPARATOR}tmp`,
      });
      return this.filePropertiesToContentItem(response.data);
    } catch {
      return await this.createNewFolder(
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
        { uri: SAS_FILE_SEPARATOR } as ContentItem,
        "tmp",
      );
    }
  }

  public async getUriOfItem(item: ContentItem): Promise<Uri> {
    if (item.type !== "reference") {
      return item.vscUri;
    }

    return item.vscUri;
    // TODO #417 Implement favorites
    // // If we're attempting to open a favorite, open the underlying file instead.
    // try {
    //   return (await this.getItemOfId(item.uri)).vscUri;
    // } catch (error) {
    //   return item.vscUri;
    // }
  }

  public async moveItem(
    item: ContentItem,
    targetParentFolderUri: string,
  ): Promise<Uri | undefined> {
    const currentFilePath = this.trimComputePrefix(item.uri);
    const newFilePath = this.trimComputePrefix(targetParentFolderUri);
    const { etag } = await this.getFileInfo(currentFilePath, true);
    const params = {
      sessionId: this.sessionId,
      fileOrDirectoryPath: currentFilePath,
      ifMatch: etag,
      fileProperties: {
        name: item.name,
        path: newFilePath
          .split(SAS_FILE_SEPARATOR)
          .join("/")
          .replace(/~sc~/g, ";"),
      },
    };

    try {
      const response =
        await this.fileSystemApi.updateFileOrDirectoryOnSystem(params);
      delete this.fileMetadataMap[currentFilePath];
      this.updateFileMetadata(newFilePath, response);

      return this.filePropertiesToContentItem(response.data).vscUri;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      return;
    }
  }

  public async renameItem(
    item: ContentItem,
    newName: string,
  ): Promise<ContentItem | undefined> {
    const filePath = this.trimComputePrefix(item.uri);

    const parsedFilePath = filePath.split(SAS_FILE_SEPARATOR);
    parsedFilePath.pop();
    const encodedPath = parsedFilePath.join("/");
    const path = this.decodePath(encodedPath);

    try {
      const response = await this.fileSystemApi.updateFileOrDirectoryOnSystem({
        sessionId: this.sessionId,
        fileOrDirectoryPath: filePath,
        ifMatch: "",
        fileProperties: { name: newName, path },
      });

      this.updateFileMetadata(filePath, response);

      return this.filePropertiesToContentItem(response.data);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      return;
    }
  }

  public async updateContentOfItem(
    uri: Uri,
    content: Uint8Array,
  ): Promise<void> {
    const filePath = this.trimComputePrefix(getResourceId(uri));
    return await this.updateContentOfItemAtPath(filePath, content);
  }

  private async updateContentOfItemAtPath(
    filePath: string,
    content: Uint8Array | ArrayBufferLike,
  ): Promise<void> {
    const { etag } = await this.getFileInfo(filePath);
    const data = {
      sessionId: this.sessionId,
      filePath,
      // updateFileContentOnSystem requires body to be a File type. However, the
      // underlying code is expecting a string. This forces compute to accept
      // a string.
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      body: content as unknown as File,
      ifMatch: etag,
    };
    const response = await this.fileSystemApi.updateFileContentOnSystem(data);

    this.updateFileMetadata(filePath, response);
  }

  private getParentPathOfUri(uri: string) {
    const uriPieces = uri.split(SAS_FILE_SEPARATOR);
    uriPieces.pop();
    return uriPieces.join(SAS_FILE_SEPARATOR);
  }

  private filePropertiesToContentItem(
    fileProperties: FileProperties & { type?: string },
    flags?: ContentItem["flags"],
  ): ContentItem {
    const links = fileProperties.links.map((link) => ({
      method: link.method,
      rel: link.rel,
      href: link.href,
      type: link.type,
      uri: link.uri,
    }));

    const id = getLink(links, "GET", "self").uri;
    const isRootFolder = [SERVER_FOLDER_ID, SAS_SERVER_HOME_DIRECTORY].includes(
      id,
    );
    const isShortcutFolder = [
      SHORTCUTS_FOLDER_TYPE,
      SERVER_SHORTCUT_FOLDER_TYPE,
      GLOBAL_SHORTCUT_TYPE,
    ].includes(fileProperties.type);
    const item = {
      id,
      uri: id,
      name: fileProperties.name,
      creationTimeStamp: 0,
      modifiedTimeStamp: new Date(fileProperties.modifiedTimeStamp).getTime(),
      links,
      permission: {
        write: !isRootFolder && !isShortcutFolder && !fileProperties.readOnly,
        delete: !isRootFolder && !isShortcutFolder && !fileProperties.readOnly,
        addMember:
          !!getLink(links, "POST", "makeDirectory") ||
          !!getLink(links, "POST", "createFile") ||
          id === SAS_SERVER_HOME_DIRECTORY,
      },
      flags,
      type: fileProperties.type || "",
      parentFolderUri: this.getParentPathOfUri(id),
    };

    const typeName = getTypeName(item);

    return {
      ...item,
      contextValue: this.contextMenuProvider.availableActions(item),
      fileStat: {
        ctime: item.creationTimeStamp,
        mtime: item.modifiedTimeStamp,
        size: 0,
        type:
          fileProperties.isDirectory ||
          FOLDER_TYPES.indexOf(typeName) >= 0 ||
          isRootFolder
            ? FileType.Directory
            : FileType.File,
      },
      isReference: isReference(item),
      resourceId: getResourceIdFromItem(item),
      vscUri: getSasServerUri(item, flags?.isInRecycleBin || false),
      typeName: getTypeName(item),
    };
  }

  private trimComputePrefix(uri: string): string {
    const uriWithoutPrefix = uri.replace(
      /\/compute\/sessions\/[a-zA-Z0-9-]*\/files\//,
      "",
    );
    try {
      return decodeURIComponent(uriWithoutPrefix);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      return uriWithoutPrefix;
    }
  }

  private updateFileMetadata(id: string, { headers }: AxiosResponse) {
    this.fileMetadataMap[id] = {
      etag: headers.etag,
    };

    return this.fileMetadataMap[id];
  }

  private async getFileInfo(path: string, forceRefresh?: boolean) {
    if (!forceRefresh && path in this.fileMetadataMap) {
      return this.fileMetadataMap[path];
    }

    // If we don't have file metadata stored, lets attempt to fetch it
    try {
      const response = await this.fileSystemApi.getFileorDirectoryProperties({
        sessionId: this.sessionId,
        fileOrDirectoryPath: path,
      });
      return this.updateFileMetadata(path, response);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      // Intentionally blank
    }

    return {
      etag: "",
    };
  }

  private decodePath(path: string): string {
    return path.replace(/~~|~sc~/g, (match) => {
      if (match === "~~") {
        return "~";
      }
      if (match === "~sc~") {
        return ";";
      }
      return match;
    });
  }
}

export default RestServerAdapter;
