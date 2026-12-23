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
import ContentNavigator from "../../../src/components/ContentNavigator";
import ContentAdapterFactory from "../../../src/components/ContentNavigator/ContentAdapterFactory";
import ContentDataProvider from "../../../src/components/ContentNavigator/ContentDataProvider";
import { ContentModel } from "../../../src/components/ContentNavigator/ContentModel";
import { Messages } from "../../../src/components/ContentNavigator/const";
import {
  ContentAdapter,
  ContentItem,
  ContentSourceType,
} from "../../../src/components/ContentNavigator/types";
import { ConnectionType } from "../../../src/components/profile";

const sourceUri = Uri.file("C:/sas/program.sas");
const config = {
  mimeType: "application/vnd.code.tree.contentdataprovider",
  sourceType: ContentSourceType.SASContent,
  treeIdentifier: "contentdataprovider",
};

const createItem = (
  name: string,
  initial: Partial<ContentItem> = {},
): ContentItem => ({
  creationTimeStamp: 0,
  id: name,
  links: [],
  modifiedTimeStamp: 0,
  name,
  permission: { addMember: true, delete: true, write: true },
  uri: `sascontent:/files/${name}`,
  contextValue: "contentItem delete",
  fileStat: {
    type: FileType.File,
    ctime: 0,
    mtime: 0,
    size: 0,
  },
  ...initial,
});

type CommandHandler = (...args: unknown[]) => unknown;
const subscriptionsToDispose: Disposable[][] = [];

const createNavigatorHarness = () => {
  const handlers = new Map<string, CommandHandler>();
  const disposables: Disposable[] = [];
  const selection: ContentItem[] = [];
  const treeView = {
    selection,
    onDidChangeVisibility: sinon
      .stub()
      .returns(new Disposable(() => undefined)),
    reveal: sinon.stub(),
  };
  const commandRegistration = sinon
    .stub(commands, "registerCommand")
    .callsFake((command, callback) => {
      handlers.set(command, callback as CommandHandler);
      const disposable = new Disposable(() => handlers.delete(command));
      disposables.push(disposable);
      return disposable;
    });

  sinon
    .stub(workspace, "registerFileSystemProvider")
    .returns(new Disposable(() => undefined));
  sinon
    .stub(workspace, "registerTextDocumentContentProvider")
    .returns(new Disposable(() => undefined));
  sinon.stub(window, "createTreeView").returns(treeView as never);
  sinon
    .stub(languages, "registerDocumentDropEditProvider")
    .returns(new Disposable(() => undefined));
  sinon
    .stub(workspace, "onDidChangeConfiguration")
    .returns(new Disposable(() => undefined));
  sinon
    .stub(ContentAdapterFactory.prototype, "create")
    .returns({} as ContentAdapter);
  sinon.stub(ContentDataProvider.prototype, "getSubscriptions").returns([]);

  const refresh = sinon.stub(ContentDataProvider.prototype, "refresh");
  const createFile = sinon.stub(ContentDataProvider.prototype, "createFile");
  const createFolder = sinon.stub(
    ContentDataProvider.prototype,
    "createFolder",
  );
  const renameResource = sinon.stub(
    ContentDataProvider.prototype,
    "renameResource",
  );
  const getUri = sinon
    .stub(ContentModel.prototype, "getUri")
    .resolves(sourceUri);
  const canRecycleResource = sinon
    .stub(ContentDataProvider.prototype, "canRecycleResource")
    .returns(true);
  const checkFolderDirty = sinon
    .stub(ContentDataProvider.prototype, "checkFolderDirty")
    .resolves(false);
  const recycleResource = sinon
    .stub(ContentDataProvider.prototype, "recycleResource")
    .resolves(true);
  const deleteResource = sinon
    .stub(ContentDataProvider.prototype, "deleteResource")
    .resolves(true);

  sinon.stub(profileConfig, "getActiveProfile").returns("default");
  sinon.stub(profileConfig, "getProfileByName").returns({
    connectionType: ConnectionType.Rest,
    endpoint: "https://sas.example.test",
    display: undefined,
    serverId: undefined,
  } as never);

  const navigator = new ContentNavigator(
    { extensionUri: Uri.file("C:/extension") } as never,
    config,
  );
  const subscriptions = navigator.getSubscriptions();
  subscriptionsToDispose.push(subscriptions);

  return {
    handlers,
    selection,
    treeView,
    commandRegistration,
    subscriptions,
    disposables,
    getUri,
    refresh,
    createFile,
    createFolder,
    renameResource,
    canRecycleResource,
    checkFolderDirty,
    recycleResource,
    deleteResource,
  };
};

describe("ContentNavigator user command workflows", () => {
  afterEach(() => {
    for (const subscriptions of subscriptionsToDispose.splice(0)) {
      subscriptions.forEach((subscription) => subscription.dispose());
    }
    sinon.restore();
  });

  it("refreshes the visible content tree when the user requests refresh", async () => {
    const harness = createNavigatorHarness();

    await harness.handlers.get("SAS.content.refreshContent")!();

    expect(harness.refresh.calledOnce).to.equal(true);
  });

  it("opens a non-image resource through its VS Code URI", async () => {
    const harness = createNavigatorHarness();
    const executeCommand = sinon.stub(commands, "executeCommand").resolves();
    const resource = createItem("program.sas");

    await harness.handlers.get("SAS.content.openResource")!(resource);

    expect(harness.getUri.calledOnceWithExactly(resource, false)).to.equal(
      true,
    );
    expect(
      executeCommand.calledOnceWithExactly("vscode.open", sourceUri),
    ).to.equal(true);
  });

  it("creates a file, reveals its parent, and opens the new document", async () => {
    const harness = createNavigatorHarness();
    const parent = createItem("My Folder", {
      fileStat: { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 },
    });
    const newUri = Uri.file("C:/sas/new-report.sas");
    const showInputBox = sinon
      .stub(window, "showInputBox")
      .resolves("new-report.sas");
    const executeCommand = sinon.stub(commands, "executeCommand").resolves();
    harness.createFile.resolves(newUri);

    await harness.handlers.get("SAS.content.addFileResource")!(parent);

    expect(showInputBox.calledOnce).to.equal(true);
    expect(
      showInputBox.firstCall.args[0].validateInput("invalid/name.sas"),
    ).to.equal(Messages.FileValidationError);
    expect(
      harness.createFile.calledOnceWithExactly(parent, "new-report.sas"),
    ).to.equal(true);
    expect(
      harness.treeView.reveal.calledOnceWithExactly(parent, {
        expand: true,
        select: false,
        focus: false,
      }),
    ).to.equal(true);
    expect(executeCommand.calledWithExactly("vscode.open", newUri)).to.equal(
      true,
    );
  });

  it("does not create a file when the name prompt is cancelled", async () => {
    const harness = createNavigatorHarness();
    sinon.stub(window, "showInputBox").resolves(undefined);

    await harness.handlers.get("SAS.content.addFileResource")!(
      createItem("folder"),
    );

    expect(harness.createFile.notCalled).to.equal(true);
    expect(harness.treeView.reveal.notCalled).to.equal(true);
  });

  it("creates a folder and reports a failed provider result to the user", async () => {
    const harness = createNavigatorHarness();
    const parent = createItem("My Folder", {
      fileStat: { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 },
    });
    const showInputBox = sinon
      .stub(window, "showInputBox")
      .resolves("New Folder");
    const showErrorMessage = sinon.stub(window, "showErrorMessage").resolves();
    harness.createFolder.resolves(undefined);

    await harness.handlers.get("SAS.content.addFolderResource")!(parent);

    expect(showInputBox.firstCall.args[0].validateInput("bad/name")).to.equal(
      Messages.FolderValidationError,
    );
    expect(
      harness.createFolder.calledOnceWithExactly(parent, "New Folder"),
    ).to.equal(true);
    expect(showErrorMessage.calledOnce).to.equal(true);
    expect(showErrorMessage.firstCall.args[0]).to.contain("New Folder");
  });

  it("renames a resource and refreshes the tree after success", async () => {
    const harness = createNavigatorHarness();
    const item = createItem("old.sas");
    sinon.stub(window, "showInputBox").resolves("new.sas");
    harness.renameResource.resolves(Uri.file("C:/sas/new.sas"));

    await harness.handlers.get("SAS.content.renameResource")!(item);

    expect(
      harness.renameResource.calledOnceWithExactly(item, "new.sas"),
    ).to.equal(true);
    expect(harness.refresh.calledOnce).to.equal(true);
  });

  it("does not mutate or refresh when a rename prompt is cancelled", async () => {
    const harness = createNavigatorHarness();
    sinon.stub(window, "showInputBox").resolves(undefined);

    await harness.handlers.get("SAS.content.renameResource")!(
      createItem("old.sas"),
    );

    expect(harness.renameResource.notCalled).to.equal(true);
    expect(harness.refresh.notCalled).to.equal(true);
  });

  it("recycles selected resources and reports an unsuccessful recycle", async () => {
    const harness = createNavigatorHarness();
    const selected = createItem("old.sas");
    harness.selection.push(selected);
    harness.recycleResource.resolves(false);
    const showErrorMessage = sinon.stub(window, "showErrorMessage").resolves();

    await harness.handlers.get("SAS.content.deleteResource")!(selected);

    expect(harness.canRecycleResource.calledOnceWithExactly(selected)).to.equal(
      true,
    );
    expect(harness.checkFolderDirty.notCalled).to.equal(true);
    expect(harness.recycleResource.calledOnceWithExactly(selected)).to.equal(
      true,
    );
    expect(harness.deleteResource.notCalled).to.equal(true);
    expect(showErrorMessage.calledOnce).to.equal(true);
    expect(showErrorMessage.firstCall.args[0]).to.equal(
      Messages.FileDeletionError,
    );
  });

  it("leaves dirty folders untouched when the user cancels the delete warning", async () => {
    const harness = createNavigatorHarness();
    const folder = createItem("dirty-folder", {
      fileStat: { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 },
    });
    harness.selection.push(folder);
    harness.checkFolderDirty.resolves(true);
    const showWarningMessage = sinon
      .stub(window, "showWarningMessage")
      .resolves(undefined);

    await harness.handlers.get("SAS.content.deleteResource")!(folder);

    expect(showWarningMessage.calledOnce).to.equal(true);
    expect(harness.recycleResource.notCalled).to.equal(true);
    expect(harness.deleteResource.notCalled).to.equal(true);
  });
});
