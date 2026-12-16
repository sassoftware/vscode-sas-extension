// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import * as vscode from "vscode";

import { TextDecoder, TextEncoder } from "util";

import type { LogLine } from "../../connection";

export const SAS_LOG_METADATA_KEY = "sasExecutionLog";

export const SUPPORTED_CELL_LANGUAGES = ["sas", "sql", "r", "python"];

export function getStoredSasLog(
  cell: vscode.NotebookCell,
): LogLine[] | undefined {
  if (!SUPPORTED_CELL_LANGUAGES.includes(cell.document.languageId)) {
    return undefined;
  }
  const logs = cell.metadata?.[SAS_LOG_METADATA_KEY];
  return Array.isArray(logs) ? logs : undefined;
}

interface RawNotebookCell {
  language: string;
  value: string;
  kind: vscode.NotebookCellKind;
  sasExecutionLog?: LogLine[];
  outputs?: {
    items: {
      data: string;
      mime: string;
    }[];
  }[];
}

export class NotebookSerializer implements vscode.NotebookSerializer {
  private readonly _decoder = new TextDecoder();
  private readonly _encoder = new TextEncoder();

  async deserializeNotebook(content: Uint8Array): Promise<vscode.NotebookData> {
    const contents = this._decoder.decode(content);

    let raw: RawNotebookCell[];
    try {
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      raw = <RawNotebookCell[]>JSON.parse(contents);
    } catch {
      raw = [];
    }

    const cells = raw.map((item) => {
      const cell = new vscode.NotebookCellData(
        item.kind,
        item.value,
        item.language,
      );
      if (item.outputs) {
        cell.outputs = item.outputs.map(
          (output) =>
            new vscode.NotebookCellOutput(
              output.items.map((item) =>
                vscode.NotebookCellOutputItem.text(item.data, item.mime),
              ),
            ),
        );
      }
      if (
        SUPPORTED_CELL_LANGUAGES.includes(item.language) &&
        Array.isArray(item.sasExecutionLog)
      ) {
        cell.metadata = {
          ...cell.metadata,
          [SAS_LOG_METADATA_KEY]: item.sasExecutionLog,
        };
      }
      return cell;
    });

    return new vscode.NotebookData(cells);
  }

  async serializeNotebook(data: vscode.NotebookData): Promise<Uint8Array> {
    const contents: RawNotebookCell[] = [];

    for (const cell of data.cells) {
      const content: RawNotebookCell = {
        kind: cell.kind,
        language: cell.languageId,
        value: cell.value,
      };
      if (cell.outputs) {
        content.outputs = cell.outputs.map((output) => ({
          items: output.items.map((item) => ({
            data: this._decoder.decode(item.data),
            mime: item.mime,
          })),
        }));
      }
      if (
        SUPPORTED_CELL_LANGUAGES.includes(cell.languageId) &&
        Array.isArray(cell.metadata?.[SAS_LOG_METADATA_KEY])
      ) {
        content.sasExecutionLog = cell.metadata[SAS_LOG_METADATA_KEY];
      }
      contents.push(content);
    }

    return this._encoder.encode(JSON.stringify(contents));
  }
}
