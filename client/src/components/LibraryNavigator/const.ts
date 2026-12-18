// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { l10n } from "vscode";

export const Messages = {
  ColumnFetchError: l10n.t("Unable to fetch columns for table {tableName}."),
  CreatingLibrariesNotSupported: l10n.t(
    "Creating libraries is not supported for this connection type",
  ),
  InvalidSASTable: l10n.t('Invalid SAS table URI: "{uri}".'),
  MissingColumnHeaders: l10n.t("CSV response is missing column headers."),
  NoActiveConnectionProfile: l10n.t("No active connection profile."),
  RowMissingCells: l10n.t("CSV response is missing column headers."),
  TableDeletionError: l10n.t("Unable to delete table {tableName}."),
  TableDeletionWarning: l10n.t(
    "Are you sure you want to delete the selected table?",
  ),
  TablesDeletionWarning: l10n.t(
    "Are you sure you want to delete the selected tables?",
  ),
  ViewTableCommandTitle: l10n.t("View SAS Table"),
};

export const Icons = {
  DataSet: {
    light: "icons/light/sasDataSetLight.svg",
    dark: "icons/dark/sasDataSetDark.svg",
  },
  ReadOnlyLibrary: {
    light: "icons/light/readOnlyLibraryLight.svg",
    dark: "icons/dark/readOnlyLibraryDark.svg",
  },
  Library: {
    light: "icons/light/libraryLight.svg",
    dark: "icons/dark/libraryDark.svg",
  },
  WorkLibrary: {
    light: "icons/light/workLibraryLight.svg",
    dark: "icons/dark/workLibraryDark.svg",
  },
};

export const DefaultRecordLimit = 100;
export const WorkLibraryId = "WORK";
export const SASClinicalRepository = "sasclinicalrepository";
export const ClinicalRepositoryInternalItems =
  "/clinicalRepository/internal/repository/items";
