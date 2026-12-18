# Developer/Tester Documentation For SAS Extension

## Table Of Contents

- [Getting Started](#getting-started)
- [Contributing To SAS Extension For VSCode](#contributing-to-sas-extension-for-vscode)
- [General Architecture](#general-architecture)
  - [Top level folder structure](#top-level-folder-structure)
  - [Connection setup](#connection-setup)
  - [Model/adapter strategy for tree views](#modeladapter-strategy-for-tree-views)
  - [Working with webviews](#working-with-webviews)
- [Procedure For Bugfixes And Features](#procedure-for-bugfixes-and-features)
- [Testing Unreleased Features](#testing-unreleased-features)
  - [Downloading VSIX files](#downloading-vsix-files)
  - [Installing VSIX files](#installing-vsix-files)
  - [Verifying PR builds](#verifying-pr-builds)
- [Updating Documentation](#updating-documentation)
- [Managing Locales](#managing-locales)
  - [Adding a new locale](#adding-a-new-locale)
  - [Updating a current locale](#updating-a-current-locale)

## Getting Started

- Download and install the current NodeJS LTS version.
- Run `npm install` in this folder. This installs all necessary npm modules in both the client and server folder.
- Open VS Code on this folder.
- Switch to the `Run and Debug` view in the VS Code Activity Bar (Ctrl+Shift+D).
- Select `Launch Client` from the drop down (if it is not already).
- Press ▷ to run the launch config (F5).
- In the [Extension Development Host] instance of VS Code, open a SAS file.
- _Optional_: If you want to debug the language server as well, also run the launch configuration `Attach to Server`.

## Contributing To SAS Extension For VSCode

Please see [CONTRIBUTING.md](../CONTRIBUTING.md) for notes on contributing to the SAS Extension for VSCode

## General Architecture

### Top level folder structure

The following is a high level view of how this project is organized. The majority of contributions are made within the `client/src` directory.

```
.
├── client // Language Client
│   ├── src
|   |   └── browser
│   │   |   └── extension.ts // Language Client entry point for browser
|   |   └── node
│   │       └── extension.ts // Language Client entry point for electron
├── package.json // The extension manifest.
├── server // Language Server
|   └── src
|       └── browser
|       |   └── server.ts // Language Server entry point for browser
|       └── node
|           └── server.ts // Language Server entry point for electron
├── website // Public Documentation
└── tools // Various build tools used by scripts/github actions
```

### Connection setup

Various connection types can be found in `client/src/connection`. These are `itc` (Windows-only based IOM/COM connections), `rest` (Viya connections), and `ssh` (SSH). Each folder has an `index.ts` file responsible for managing the connection. Additionally, there are connection-specific adapters in each of these folders for SAS Content, SAS Server, and Libraries/Tables.

### Model/adapter strategy for tree views

For SAS Content, SAS Server, and Libraries/Tables, we use a model/adapter strategy to work with our various connection types. This allows us to decouple business logic from connection specifics. Here's the general approach, using the libraries pane as an example:

- The entry point for the the libraries pane can be found in `client/src/components/LibraryNavigator/index.ts`. This file connects the front-end UI to the back-end logic through the use of commands.
- Each command dispatches to `LibraryDataProvider`, which provides library data in a format that the extension expects (a tree view)
  - `LibraryDataProvider` uses a `LibraryModel` to get data about libraries and tables
  - `LibraryDataProvider` is connection agnostic
- `LibraryModel` uses a `LibraryAdapter` along with its own logic to get libraries/tables/columns/etc
  - `LibraryModel` is connection agnostic
- `LibraryAdapter` is an interface created to query data from libraries and tables. Concrete implementations of `LibraryAdapter` are instantiated in `LibraryAdapterFactory` and change depending on connection type:
  - `ItcLibraryAdapter` handles connection specifics for IOM/COM connections
  - `RestLibraryAdapter` handles connection specifics for Viya connections

Using this structure, there are a few things to keep in mind:

- Command registration should happen in the outer most layer (i.e. `LibraryNavigator/index.ts`, `ContentNavigator/index.ts`).
- The tree view should be managed by a data provider (i.e `LibraryDataProvider`).
- Any connection-specific features should be defined within concrete adapters in one of the connection folders.

> [!IMPORTANT]
> Any connection-specific features should be defined within concrete adapters in one of the connection folders.

### Working with webviews

Webviews are used to present custom html within the extension (examples of this are the data viewer or table properties).

For each webview, we typically have:

- A `WebView` extension defined in `client/src/panels`
- Css/React/etc defined in `client/src/webview`
- Some build specifics for copying webview files in `tools/build.mjs`

One thing to keep in mind is that webviews have no built-in concept of localization. To get around this, we have `l10nMessages` defined in `WebView`. These messages are injected into the html content and can be used in a webview via the `localize` tool (see `client/src/webview/ColumnMenu.tsx` for an example).

> [!TIP]
> When making changes to files in `client/src/webview`, there is no need to reload the entire extension to see changes take effect. Instead, you can simply close and re-open the webview to see changes.

## Procedure For Bugfixes And Features

Here is the testing process for this project. Code is merged through pull requests only, so testers only need to test pull requests.

### Label Quick Reference

| Label                    | Stage                                  | Added by   | When                                 |
| ------------------------ | -------------------------------------- | ---------- | ------------------------------------ |
| `Ready for Test`         | PR is ready for testing (before merge) | Developer  | Code review is approved              |
| `In Test`                | Tester is testing the PR branch        | Tester     | Testing on the topic branch starts   |
| `Ready for Merge`        | PR branch testing is done              | Tester     | All issues pass on the topic branch  |
| `Ready for Verification` | Merged, needs checking on main         | Developer  | The PR is merged to main             |
| `In Verification`        | Tester is verifying on the main branch | Tester     | Verification on main starts          |
| `Verified`               | Confirmed on main                      | Tester     | All issues pass on main              |
| `Ready for Release`      | Release check passed                   | Tester     | Re-verified on the release candidate |
| `Released`               | Officially released                    | Automation | Release is successfully published    |

Only one of these labels should be on a pull request at a time. When you add the next label, remove the previous one. The transition from `Ready for Release` to `Released` is handled automatically.

### 1. Before Merge: Review and Testing

- **Developers** add label `doc needed` and document content in readme in the pull request if it needs document changes.
- **Developers** link GitHub issues which are to be fixed in the pull request.
- Generally, we like to get two approvals on a pull request. A code review from a development contributor is required before the change can move to testing.
- **Developers** add `Ready for Test` after the code review is complete and approved, then change assignee to David Bailey (davidbaileync).
- **David Bailey** assigns it to the correct tester.
- **Developers or testers** add acceptance criteria tests in the pull request.
- **Testers** replace `Ready for Test` with `In Test` and start testing. Testers make sure readme is changed if label `doc needed` exists in this PR.
  - If the issues are fixed in topic branch code, testers approve the pull request, replace `In Test` with `Ready for Merge`, then change assignee to developer.
  - If the issues are not fixed in topic branch code, testers add comments in the pull request, wait for the developer's investigation, and retest the updated topic branch build. Once all the issues are fixed, testers approve the pull request, replace `In Test` with `Ready for Merge`, then change assignee to developer.

### 2. After Merge: Verification on Main

- **Developers** merge code to main branch, replace `Ready for Merge` with `Ready for Verification`, and change assignee to tester.
- **Testers** replace `Ready for Verification` with `In Verification` and verify the pull request in main branch. Testers verify readme content is changed and correct if label `doc needed` exists in this PR.
  - If the issues are fixed in main branch, testers replace `In Verification` with `Verified`, update the GitHub issue status to 'Done', and update the GitHub PR status to 'Done'. The pull request stays assigned to the tester until the release check.
  - If the issues are not fixed in main branch, testers add comments in the pull request, reopen the pull request and assign it to developer.

### 3. Before Release: Release Check

- **Testers** re-verify every pull request still assigned to them with label `Verified`, using the release candidate build.
  - If no issues are found, testers replace `Verified` with `Ready for Release`, and assign the GitHub issue to David Bailey (davidbaileync).
  - If an issue is found, testers add comments in the pull request, open a new issue or reopen the existing one, and assign it to the developer.
- **The manager** adds the milestone and closes the GitHub issue.
  - Milestones are only added to GitHub issues, they should not be added to individual PRs.

### 4. After Release: Label Update

- Once the official release is successfully published, the release workflow automatically replaces `Ready for Release` with `Released` on all pull requests merged into main that have the `Ready for Release` label.
- No manual label updates are required when the automation completes successfully.
- The label update summary is available in the [Package and Publish VSIX](https://github.com/sassoftware/vscode-sas-extension/actions/workflows/package.yml) workflow run.

## Testing Unreleased Features

You can still try out any commit or pull request (PR) if you don't want to manually build from source code.

### Downloading VSIX files

- Open below page with your browser
  - For main branch https://github.com/sassoftware/vscode-sas-extension/actions/workflows/package.yml
  - For Pull Request https://github.com/sassoftware/vscode-sas-extension/actions/workflows/pr.yml
- Select the commit/PR you want.
- Download the `artifact.zip` file from the Artifacts section.
  - For Pull Request, you can also download the file directly using the `Download VSIX` link in the automated build summary comment on the corresponding PR.
- Unzip it to get the VSIX file.

### Installing VSIX files

- Open the `Extensions` view on the VS Code Activity Bar.
- Click the `...` from the top right of the Extensions pane, and select `Install from VSIX...`, select the downloaded VSIX file.
- Restart VS Code

**Note**:

- When testing VSIX files, it's usually a good idea to turn off "Extensions: Auto Update" in your VS Code settings to prevent auto-updating to a published version.
- When switching between multiple VSIX files, it's usually a good idea to clean up the [installation directory](https://code.visualstudio.com/docs/editor/extension-marketplace#_where-are-extensions-installed) after uninstalling a previous version. Otherwise VS Code may cache it as un-published versions may look same.

### Verifying PR builds

- After installing the PR VSIX file, reload or restart VS Code.
- Open the `Extensions` view and select the SAS extension.
- Navigate to the `Details` tab and verify the following under `PR Build Information`:
  - Pull Request
  - PR Head Commit
  - Build Number
  - Build Timestamp

This information is available only in PR builds and helps verify that the intended build is installed.

## Updating Documentation

The `website` directory powers the [documentation website](https://sassoftware.github.io/vscode-sas-extension/). Update the markdown files in `website/docs/` directory. It will be built to the website when pushed to the `main` branch. See its [README](./website/README.md) for details.

## Managing Locales

### Adding a new locale

Follow these steps to add a new locale for the SAS Extension for VSCode:

- Follow the instructions in the [Get started](#get-started) section to setup your environment and view results.
- Run `npm run locale --new=<locale>` (the locale specified here will need to be one of https://code.visualstudio.com/docs/getstarted/locales#_available-locales).
- Translate the strings in `package.nls.<locale>.json` and `l10/bundle.l10n.<locale>.json`.
- Install the language pack for your chosen locale and change VSCode's language to the one you're testing.
- Verify your changes using `Launch Client`.
- After you've verified changes, you can create a [pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request-from-a-fork) for review.

### Updating a current locale

Follow these steps to update a locale for the SAS Extension for VSCode:

- Follow the instructions in the [Get started](#get-started) section to setup your environment and view results.
- Run `npm run locale --update-locale=<locale>`. This will update `package.nls.<locale>.json` and `l10/bundle.l10n.<locale>.json` with any missing translation keys.
- Update any untranslated strings.
- Verify your changes using `Launch Client`.
- After you've verified changes, you can create a [pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request-from-a-fork) for review.
