// Copyright © 2022-2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  ConfigurationChangeEvent,
  ExtensionContext,
  Uri,
  authentication,
  commands,
  l10n,
  languages,
  tasks,
  window,
  workspace,
} from "vscode";
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from "vscode-languageclient/node";

import * as path from "path";

import { checkProfileAndAuthorize } from "../commands/authorize";
import { closeSession } from "../commands/closeSession";
import { newSASFile, newSASNotebook } from "../commands/new";
import {
  addProfile,
  deleteProfile,
  profileConfig,
  switchProfile,
  updateProfile,
} from "../commands/profile";
import { run, runRegion, runSelected } from "../commands/run";
import { toggleLineComment } from "../commands/toggleLineComment";
import { getAPI, getRestAPIs } from "../components/APIProvider";
import { SASAuthProvider } from "../components/AuthProvider";
import {
  AutocompleteItem,
  autocompleteCache,
} from "../components/AutocompleteCache";
import { installCAs } from "../components/CAHelper";
import ContentNavigator from "../components/ContentNavigator";
import { ContentSourceType } from "../components/ContentNavigator/types";
import { setContext } from "../components/ExtensionContext";
import LibraryNavigator from "../components/LibraryNavigator";
import { LibraryItem } from "../components/LibraryNavigator/types";
import {
  ResultPanelSubscriptionProvider,
  SAS_RESULT_PANEL,
  deserializeWebviewPanel,
} from "../components/ResultPanel";
import {
  getStatusBarItem,
  resetStatusBarItem,
  updateStatusBarItem,
} from "../components/StatusBarItem";
import { LogTokensProvider, legend } from "../components/logViewer";
import { sasDiagnostic } from "../components/logViewer/sasDiagnostics";
import { NotebookController } from "../components/notebook/Controller";
import { NotebookSerializer } from "../components/notebook/Serializer";
import { exportNotebook, saveOutput } from "../components/notebook/exporters";
import { ConnectionType, hasActiveProfileChanged } from "../components/profile";
import { SasTaskProvider } from "../components/tasks/SasTaskProvider";
import { SAS_TASK_TYPE } from "../components/tasks/SasTasks";
import { onDidChangeSession } from "../connection/session";

let client: LanguageClient;

export let extensionContext: ExtensionContext | undefined;

export function activate(context: ExtensionContext) {
  // The server is implemented in node
  extensionContext = context;
  const serverModule = context.asAbsolutePath(
    path.join("server", "dist", "node", "server.js"),
  );
  // The debug options for the server
  // --inspect=6009: runs the server in Node's Inspector mode so VS Code can attach to the server for debugging
  const debugOptions = { execArgv: ["--nolazy", "--inspect=6009"] };

  // If the extension is launched in debug mode then the debug server options are used
  // Otherwise the run options are used
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: debugOptions,
    },
  };

  // Options to control the language client
  const clientOptions: LanguageClientOptions = {
    // Register the server for sas file
    documentSelector: [{ language: "sas" }],
    initializationOptions: { supportSASGetLibList: true },
  };

  // Create the language client and start the client.
  client = new LanguageClient(
    "sas-lsp",
    "SAS Language Server",
    serverOptions,
    clientOptions,
  );

  // Start the client. This will also launch the server
  client.start();

  client.onRequest(
    "sas/getLibList",
    async ({
      libId,
    }: {
      libId: string | null;
    }): Promise<AutocompleteItem[]> => {
      try {
        if (libId) {
          const getTables = getAPI("getTables");
          if (!getTables) {
            return [];
          }

          return await autocompleteCache.getTables(libId, async () => {
            const library: LibraryItem = {
              uid: libId,
              id: libId,
              name: libId,
              type: "library",
              readOnly: true,
            };
            // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
            const tables = (await getTables(library)) as LibraryItem[];
            return tables.map((table) => ({
              id: table.id,
              name: table.name,
              type: "DATA",
            }));
          });
        }

        const getLibraries = getAPI("getLibraries");
        if (!getLibraries) {
          return [];
        }

        return await autocompleteCache.getLibraries(async () => {
          // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
          const libraries = (await getLibraries()) as LibraryItem[];
          return libraries.map((library) => ({
            id: library.id,
            name: library.name,
            type: "LIBRARY",
          }));
        });
      } catch {
        return [];
      }
    },
  );

  installCAs();

  setContext(context);

  const libraryNavigator = new LibraryNavigator(context);

  // Below we have two content navigators. We'll have one to navigate
  // SAS Content and another to navigate SAS Server. Both of these will
  // also determine which adapter to use for processing. The options look
  // like this:
  // - rest connection w/ sourceType="sasContent" uses a RestContentAdapter
  // - rest connection w/ sourceType="sasServer" uses a RestServerAdapter
  // - itc/iom connection w/ sourceType="sasServer" uses ItcServerAdapter
  const sasContentNavigator = new ContentNavigator(context, {
    mimeType: "application/vnd.code.tree.contentdataprovider",
    sourceType: ContentSourceType.SASContent,
    treeIdentifier: "contentdataprovider",
  });
  const sasServerNavigator = new ContentNavigator(context, {
    mimeType: "application/vnd.code.tree.serverdataprovider",
    sourceType: ContentSourceType.SASServer,
    treeIdentifier: "serverdataprovider",
  });
  const handleFileUpdated = (e) => {
    switch (e.type) {
      case "rename":
        sasDiagnostic.updateDiagnosticUri(e.uri, e.newUri);
        break;
      case "recycle":
      case "delete":
        sasDiagnostic.ignoreAll(e.uri);
        break;
    }
  };

  const resultPanelSubscriptionProvider = new ResultPanelSubscriptionProvider();

  window.registerWebviewPanelSerializer(SAS_RESULT_PANEL, {
    deserializeWebviewPanel,
  });

  let previousActiveProfile = profileConfig.getActiveProfileSnapshot();

  context.subscriptions.push(
    commands.registerCommand("SAS.run", async () => {
      await run();
      await libraryNavigator.refresh();
      libraryNavigator.refreshOpenTableViewers();
    }),
    commands.registerCommand("SAS.runSelected", async (uri: Uri) => {
      await runSelected(uri);
      await libraryNavigator.refresh();
      libraryNavigator.refreshOpenTableViewers();
    }),
    commands.registerCommand("SAS.runRegion", async () => {
      await runRegion(client);
      await libraryNavigator.refresh();
      libraryNavigator.refreshOpenTableViewers();
    }),
    commands.registerCommand("SAS.close", (silent) => {
      closeSession(
        silent === true ? undefined : l10n.t("The SAS session has closed."),
      );
    }),
    commands.registerCommand("SAS.switchProfile", switchProfile),
    commands.registerCommand("SAS.addProfile", addProfile),
    commands.registerCommand("SAS.deleteProfile", deleteProfile),
    commands.registerCommand("SAS.updateProfile", updateProfile),
    commands.registerCommand(
      "SAS.authorize",
      checkProfileAndAuthorize(libraryNavigator),
    ),
    authentication.registerAuthenticationProvider(
      SASAuthProvider.id,
      "SAS",
      new SASAuthProvider(),
    ),
    languages.registerDocumentSemanticTokensProvider(
      { language: "sas-log" },
      LogTokensProvider,
      legend,
    ),
    getStatusBarItem(),
    ...libraryNavigator.getSubscriptions(),
    ...sasContentNavigator.getSubscriptions(),
    ...sasServerNavigator.getSubscriptions(),
    ...resultPanelSubscriptionProvider.getSubscriptions(),
    sasContentNavigator.onDidManipulateFile(handleFileUpdated),
    sasServerNavigator.onDidManipulateFile(handleFileUpdated),
    // If configFile setting is changed, update watcher to watch new configuration file
    workspace.onDidChangeConfiguration(
      async (event: ConfigurationChangeEvent) => {
        if (!event.affectsConfiguration("SAS.connectionProfiles")) {
          return;
        }

        const currentActiveProfile = profileConfig.getActiveProfileSnapshot();

        const activeProfileChanged = hasActiveProfileChanged(
          previousActiveProfile,
          currentActiveProfile,
        );

        previousActiveProfile = currentActiveProfile;

        if (activeProfileChanged) {
          autocompleteCache.clear();
          await triggerProfileUpdate();
          updateViewSettings();

          const activeProfile = profileConfig.getProfileByName(
            profileConfig.getActiveProfile(),
          );

          if (
            activeProfile?.connectionType === ConnectionType.IOM ||
            activeProfile?.connectionType === ConnectionType.COM
          ) {
            await Promise.all([
              commands.executeCommand(
                "setContext",
                "SAS.librariesDisplayed",
                true,
              ),
              commands.executeCommand(
                "setContext",
                "SAS.serverDisplayed",
                true,
              ),
            ]);
          }
        }
      },
    ),
    workspace.registerNotebookSerializer(
      "sas-notebook",
      new NotebookSerializer(),
    ),
    new NotebookController(client),
    commands.registerCommand("SAS.notebook.new", newSASNotebook),
    commands.registerCommand("SAS.file.new", newSASFile),
    commands.registerCommand("SAS.notebook.export", () =>
      exportNotebook(client),
    ),
    commands.registerCommand("SAS.notebook.saveOutput", saveOutput),
    tasks.registerTaskProvider(SAS_TASK_TYPE, new SasTaskProvider()),
    ...sasDiagnostic.getSubscriptions(),
    commands.registerTextEditorCommand("SAS.toggleLineComment", (editor) => {
      toggleLineComment(editor, client);
    }),
    onDidChangeSession((reason) => {
      if (reason === "establishing") {
        autocompleteCache.onSessionEstablishing();
      } else {
        autocompleteCache.clear();
      }
    }),
  );

  // Reset first to set "No Active Profiles"
  resetStatusBarItem();
  // Update status bar if profile is found
  updateStatusBarItem();

  profileConfig.migrateLegacyProfiles();

  triggerProfileUpdate().then(() => {
    updateViewSettings();
  });

  return {
    getRestAPIs,
  };
}

function updateViewSettings(): void {
  const activeProfile = profileConfig.getProfileByName(
    profileConfig.getActiveProfile(),
  );

  const settings = {
    canSignIn:
      !activeProfile || activeProfile.connectionType !== ConnectionType.SSH,
    librariesEnabled: false,
    contentEnabled: false,
    librariesDisplayed: false,
    serverEnabled: false,
    serverDisplayed: false,
    allowDownload: true,
  };
  if (activeProfile) {
    settings.librariesEnabled =
      activeProfile.connectionType !== ConnectionType.SSH;
    settings.serverEnabled =
      activeProfile.connectionType !== ConnectionType.SSH;
    settings.contentEnabled =
      activeProfile.connectionType === ConnectionType.Rest;
  }

  Object.entries(settings).forEach(([key, value]) =>
    commands.executeCommand("setContext", `SAS.${key}`, value),
  );
}

async function triggerProfileUpdate(): Promise<void> {
  commands.executeCommand("SAS.close", true);
  const profileList = profileConfig.getAllProfiles();
  const activeProfileName = profileConfig.getActiveProfile();
  if (profileList[activeProfileName]) {
    updateStatusBarItem();

    const connectionType =
      profileList[activeProfileName].connectionType || ConnectionType.Rest;

    //Set the connection type
    commands.executeCommand("setContext", "SAS.connectionType", connectionType);

    //See if the connection is direct (ie. serverId)
    commands.executeCommand(
      "setContext",
      "SAS.connection.direct",
      connectionType === ConnectionType.Rest &&
        "serverId" in profileList[activeProfileName],
    );
  } else {
    await profileConfig.updateActiveProfileSetting("");

    updateStatusBarItem();

    commands.executeCommand(
      "setContext",
      "SAS.connectionType",
      ConnectionType.Rest,
    );
  }
}

export function deactivate(): Thenable<void> | undefined {
  autocompleteCache.clear();
  if (!client) {
    return undefined;
  }
  return client.stop();
}
