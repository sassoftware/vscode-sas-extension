// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { LogLine } from "../../connection";

// VS Code's built-in `application/vnd.code.notebook.error` renderer processes.
const A_RED = "\u001b[0;31m"; // separator line, error-type name
const A_GREEN = "\u001b[0;32m"; // file path
const A_CYAN = "\u001b[0;36m"; // line number, frame/function name
const A_RESET = "\u001b[0m"; // reset to default

export interface PythonError {
  /** Exception class name, e.g. "NameError" */
  name: string;
  /** Exception message without the class prefix */
  message: string;
  /** Full ANSI-coded traceback string. */
  stack: string;
}

const PYTHON_PROMPT_REGEX = /^>>> ?$/;
const UNHANDLED_PYTHON_EXCEPTION = "Unhandled Python exception";

export const isUnhandledPythonException = (line: LogLine): boolean =>
  line.type === "error" && line.line.includes(UNHANDLED_PYTHON_EXCEPTION);

export interface PythonProcessedOutput {
  /** True when the Python interpreter itself raised an exception */
  isPythonError: boolean;
  /** True when SAS (not Python) raised an error (e.g. Python not installed) */
  isSASError: boolean;
  /**
   * For stdout output (success) or SAS-error lines: LogLine[] ready for the
   * existing log renderer.
   */
  outputLines: LogLine[];
  /**
   * For Python exceptions: the raw traceback text lines to be passed to the
   * PythonErrorRenderer.
   */
  errorLines: string[];
}

/**
 * Parses the raw SAS log lines produced by a PROC PYTHON execution and
 * extracts only the information that is meaningful for a notebook cell:
 *
 * - Python stdout/stderr (between the `>>>` prompt markers)
 * - Python tracebacks (after `ERROR: Unhandled Python exception.`)
 * - SAS-level errors when Python itself could not be invoked
 *
 * All SAS boilerplate (NOTE lines, source-code echo, timing info, etc.) is
 * silently discarded.
 */
export function processPythonLog(
  logs: LogLine[],
  autodisplayId?: string,
): PythonProcessedOutput {
  let isPythonError = false;
  let isSASError = false;

  for (const log of logs) {
    if (log.type !== "error") {
      continue;
    }

    if (isUnhandledPythonException(log)) {
      isPythonError = true;
    } else {
      isSASError = true;
    }
  }

  // Python exceptions take precedence over SAS errors.
  if (isPythonError) {
    const errorLines = extractPythonOutputText(logs);
    return {
      isPythonError: true,
      isSASError: false,
      outputLines: [],
      errorLines,
    };
  }

  if (isSASError) {
    const outputLines = logs.filter(
      (l) => l.type === "error" || l.type === "warning",
    );
    return {
      isPythonError: false,
      isSASError: true,
      outputLines,
      errorLines: [],
    };
  }

  // Success path – extract Python stdout and any _repr_html_() payload.
  const outputText = extractPythonOutputText(logs);
  const frameMarkers =
    autodisplayId && /^[a-f0-9]{32}$/.test(autodisplayId)
      ? {
          begin: `__SAS_AUTODISPLAY_${autodisplayId}_BEGIN__`,
          end: `__SAS_AUTODISPLAY_${autodisplayId}_END__`,
        }
      : undefined;
  const decodedText = frameMarkers
    ? decodeAutodisplayFrames(
        outputText.join("\n"),
        frameMarkers.begin,
        frameMarkers.end,
      )
    : outputText.join("\n");
  const outputLines: LogLine[] =
    outputText.length === 0
      ? []
      : decodedText
          .split("\n")
          .map((line) => ({ type: "normal" as const, line }));

  return {
    isPythonError: false,
    isSASError: false,
    outputLines,
    errorLines: [],
  };
}

function decodeAutodisplayFrames(
  text: string,
  beginMarker: string,
  endMarker: string,
): string {
  let decoded = "";
  let offset = 0;

  while (offset < text.length) {
    const begin = findWrappedMarker(text, beginMarker, offset);
    if (!begin) {
      return decoded + text.slice(offset);
    }

    decoded += text.slice(offset, begin.start);
    const end = findWrappedMarker(text, endMarker, begin.end);
    if (!end) {
      return decoded + text.slice(begin.start);
    }

    const frame = text.slice(begin.start, end.end);
    const payload = text.slice(begin.end, end.start).replace(/\r?\n/g, "");
    try {
      const value: unknown = JSON.parse(payload);
      decoded += typeof value === "string" ? value : frame;
    } catch {
      decoded += frame;
    }
    offset = end.end;
  }

  return decoded;
}

function findWrappedMarker(
  text: string,
  marker: string,
  offset: number,
): { start: number; end: number } | undefined {
  for (
    let start = text.indexOf(marker[0], offset);
    start >= 0;
    start = text.indexOf(marker[0], start + 1)
  ) {
    let cursor = start;
    let matched = true;
    for (const character of marker) {
      while (text[cursor] === "\r" || text[cursor] === "\n") {
        cursor++;
      }
      if (text[cursor] !== character) {
        matched = false;
        break;
      }
      cursor++;
    }
    if (matched) {
      return { start, end: cursor };
    }
  }
  return undefined;
}

/**
 * Parses a plain-text Python traceback (as extracted from the SAS log) and
 * reconstructs it.  The result is suitable for use as the `stack` field of
 * `vscode.NotebookCellOutputItem.error()`, which uses VS Code's built-in renderer.
 *
 * Traceback structure (with ANSI codes):
 *   \u001b[0;31m---75 dashes---\u001b[0m
 *   \u001b[0;31mNameError\u001b[0m       Traceback (most recent call last)
 *     File \u001b[0;32m"<stdin>"\u001b[0m, line \u001b[0;36m5\u001b[0m, in \u001b[0;36m<module>\u001b[0m
 *   \u001b[0;31mNameError\u001b[0m: name 'asdf' is not defined
 */
export function buildPythonError(plainLines: string[]): PythonError {
  let tracebackHeader = "Traceback (most recent call last)";
  let errorName = "";
  let errorMessage = "";
  const bodyLines: string[] = [];

  const nonEmpty = plainLines.filter((l) => l.trim() !== "");
  const lastLine = nonEmpty.length > 0 ? nonEmpty[nonEmpty.length - 1] : "";

  for (const line of plainLines) {
    // Skip the "Traceback (most recent call last):" opener — we rebuild it.
    if (/^Traceback/.test(line)) {
      tracebackHeader = line.replace(/:$/, "");
      continue;
    }

    // Detect the final "ErrorType: message" line (unindented, capitalized name).
    if (!line.startsWith(" ") && !line.startsWith("\t") && line.trim()) {
      const m = /^([A-Za-z][A-Za-z0-9_.]*)(:[ ]?(.*))?$/.exec(line.trim());
      if (
        m &&
        (/Error|Exception|Warning|KeyboardInterrupt|SystemExit|StopIteration|GeneratorExit|BaseException/.test(
          m[1],
        ) ||
          line === lastLine)
      ) {
        errorName = m[1];
        errorMessage = m[3] ?? "";
        continue;
      }
    }

    bodyLines.push(line);
  }

  const ansiLines: string[] = [];

  // 1. Red separator
  ansiLines.push(`${A_RED}${"-".repeat(75)}${A_RESET}`);

  // 2. "ErrorType          Traceback (most recent call last)"
  if (errorName) {
    const pad = Math.max(1, 42 - errorName.length);
    ansiLines.push(
      `${A_RED}${errorName}${A_RESET}${" ".repeat(pad)}${tracebackHeader}`,
    );
  } else {
    ansiLines.push(tracebackHeader);
  }

  // 3. Body lines — apply green to file paths, cyan to line numbers & frames
  for (const line of bodyLines) {
    //   File "<stdin>", line 5, in <module>
    const fm = /^(\s*File )(".*?")(, line )(\d+)((?:, in )(.+))?$/.exec(line);
    if (fm) {
      const [, prefix, filePath, lineText, lineNum, inPart = "", frame = ""] =
        fm;
      const frameColored = frame ? `${A_CYAN}${frame}${A_RESET}` : "";
      ansiLines.push(
        `${prefix}${A_GREEN}${filePath}${A_RESET}${lineText}${A_CYAN}${lineNum}${A_RESET}${inPart ? `, in ` : ""}${frameColored}`,
      );
    } else {
      ansiLines.push(line);
    }
  }

  // 4. Final "ErrorType: message" line
  if (errorName) {
    ansiLines.push(`${A_RED}${errorName}${A_RESET}: ${errorMessage}`);
  }

  return {
    name: errorName,
    message: errorMessage,
    stack: ansiLines.join("\n"),
  };
}

/**
 * Finds content between the last pair of `>>>` prompt lines in the "normal"
 * type log lines.  Returns an empty array when there is no meaningful output
 * (i.e. the section between the prompts is blank).
 *
 * Structure of a PROC PYTHON log (normal-type lines only):
 *   ">>> "        ← prompt after Python init (first run) or code submission
 *   ...           ← Python stdout / traceback
 *   ">>> "        ← closing prompt
 */
function extractPythonOutputText(logs: LogLine[]): string[] {
  const normalLines = logs.filter((l) => l.type === "normal");

  const promptIndices: number[] = normalLines
    .map((l, i) => ({ line: l.line.trim(), i }))
    .filter(({ line }) => PYTHON_PROMPT_REGEX.test(line))
    .map(({ i }) => i);

  if (promptIndices.length < 2) {
    return [];
  }

  const startIdx = promptIndices[promptIndices.length - 2];
  const endIdx = promptIndices[promptIndices.length - 1];

  const outputLines = normalLines
    .slice(startIdx + 1, endIdx)
    .map((l) => l.line);

  // Suppress trivially empty output (just whitespace)
  if (!outputLines.some((l) => l.trim() !== "")) {
    return [];
  }

  return outputLines;
}
