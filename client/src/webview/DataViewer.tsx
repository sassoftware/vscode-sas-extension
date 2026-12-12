// Copyright © 2023, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import type { GridApi } from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";

import ".";
import ColumnMenu from "./ColumnMenu";
import ManageColumns from "./ManageColumns";
import TableFilter from "./TableFilter";
import localize from "./localize";
import useDataViewer, { requestRefreshData } from "./useDataViewer";
import useSelectionRectangle from "./useSelectionRectangle";
import useTheme from "./useTheme";

import "./DataViewer.css";
import "ag-grid-community/styles/ag-grid.css";
import "ag-grid-community/styles/ag-theme-alpine.css";

const gridStyles = {
  "--ag-borders": "none",
  "--ag-row-border-width": "0px",
  height: "calc(100% - 9.2rem)",
  width: "100%",
};

export const DataViewer = () => {
  const allowDownload =
    document
      .querySelector(".data-viewer-container")
      ?.getAttribute("data-allow-download") === "true";
  const title = document
    .querySelector("[data-title]")!
    .getAttribute("data-title");
  const theme = useTheme();
  const [allColumnsHidden, setAllColumnsHidden] = useState(false);

  const updateAllColumnsHidden = useCallback((api: GridApi) => {
    const columns = api
      .getColumnState()
      .filter((column) => column.colId !== "#");

    setAllColumnsHidden(
      columns.length > 0 && columns.every((column) => column.hide === true),
    );
  }, []);

  const {
    columnMenu,
    columns,
    dismissMenu,
    gridRef,
    initialColumnState,
    openManageColumns,
    manageColumnsOpen,
    onGridReady,
    refreshResults,
    setColumns,
    setManageColumnsOpen,
    resetViewerState,
  } = useDataViewer();

  // Restore the no-results message when columns become visible again without reapplying the filter

  const wasAllColumnsHidden = useRef(allColumnsHidden);

  useEffect(() => {
    if (wasAllColumnsHidden.current && !allColumnsHidden) {
      refreshResults(undefined);
    }

    wasAllColumnsHidden.current = allColumnsHidden;
  }, [allColumnsHidden, refreshResults]);
  const [gridDragging, setGridDragging] = useState(false);
  const [focusedCell, setFocusedCell] = useState(null);
  const { onKeyDown, resetSelection, ...selectionRectangleHooks } =
    useSelectionRectangle({
      onSelectionStarted: () => {
        setFocusedCell(gridRef.current?.api.getFocusedCell());
        gridRef.current?.api.clearFocusedCell();
        gridRef.current?.api.updateGridOptions({
          suppressCellFocus: true,
          suppressHeaderFocus: true,
        });
      },
      onSelectionEnded: () => {
        gridRef.current?.api.updateGridOptions({
          suppressCellFocus: false,
          suppressHeaderFocus: false,
        });
        if (focusedCell) {
          gridRef.current?.api.setFocusedCell(
            focusedCell?.rowIndex,
            focusedCell?.column,
          );
          setFocusedCell(null);
        }
      },
      getRowData: (rowIndex: string) =>
        gridRef.current?.api.getRowNode(rowIndex),
      enabled: !gridDragging && !manageColumnsOpen && allowDownload,
      scrollContainer: ".ag-grid-scrolling-container",
      scrollViewport: ".ag-grid-viewport",
    });

  const handleKeydown = useCallback(
    (event: KeyboardEvent) => {
      onKeyDown(event);
      if (event.key === "Escape" && columnMenu) {
        dismissMenu();
      }
    },
    [columnMenu, dismissMenu, onKeyDown],
  );
  const dismissMenuWithoutFocus = useCallback(
    () => dismissMenu(false),
    [dismissMenu],
  );
  const handleMenuPointerDown = useCallback(
    (event: PointerEvent) => {
      if (
        !columnMenu ||
        (event.button !== 0 && event.button !== 2) ||
        !(event.target instanceof Element) ||
        event.target.closest("[data-column-options-menu]") ||
        (event.button === 0 &&
          event.target.closest("[data-column-options-trigger]"))
      ) {
        return;
      }

      dismissMenuWithoutFocus();
    },
    [columnMenu, dismissMenuWithoutFocus],
  );
  const handleMenuFocusIn = useCallback(
    (event: FocusEvent) => {
      if (
        !columnMenu ||
        !(event.target instanceof Element) ||
        event.target.closest("[data-column-options-menu]") ||
        event.target.closest("[data-column-options-trigger]")
      ) {
        return;
      }

      dismissMenuWithoutFocus();
    },
    [columnMenu, dismissMenuWithoutFocus],
  );
  const handleWindowBlur = useCallback(() => {
    dismissMenuWithoutFocus();
    resetSelection();
  }, [dismissMenuWithoutFocus, resetSelection]);

  useEffect(() => {
    document.addEventListener("pointerdown", handleMenuPointerDown, true);
    document.addEventListener("focusin", handleMenuFocusIn);
    return () => {
      document.removeEventListener("pointerdown", handleMenuPointerDown, true);
      document.removeEventListener("focusin", handleMenuFocusIn);
    };
  }, [handleMenuPointerDown, handleMenuFocusIn]);

  const panelMessageHandler = useCallback(
    (event: MessageEvent) => {
      if (event.data.command === "panel:refreshData") {
        // The Refresh Data button in the Table Viewer always sends hasChanged as
        // true or false based on the table's modification timestamp. If it's undefined,
        // the message comes from the existing refresh flow, so preserve the original behavior.
        const hasChanged = event.data.data?.hasChanged;

        if (hasChanged === true) {
          // New refresh: timestamp changed.
          resetViewerState();
          setColumns([]);
          setAllColumnsHidden(false);
        } else if (hasChanged === undefined) {
          // Existing refresh: preserve original behavior.
          refreshResults(undefined);
          setColumns([]);
          setAllColumnsHidden(false);
        }
      }

      if (event.data.command === "panel:changeFocus") {
        if (event.data.data.focused) {
          const cell = gridRef.current?.api.getFocusedCell();
          if (cell) {
            gridRef.current?.api.setFocusedCell(cell.rowIndex, cell.column);
          }
        } else {
          resetSelection();
        }
      }
    },
    [gridRef, refreshResults, resetViewerState, resetSelection, setColumns],
  );
  useEffect(() => {
    document.addEventListener("keydown", handleKeydown);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("message", panelMessageHandler);
    return () => {
      document.removeEventListener("keydown", handleKeydown);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("message", panelMessageHandler);
    };
  }, [handleKeydown, handleWindowBlur, panelMessageHandler]);

  if (columns.length === 0) {
    return null;
  }

  return (
    <div className="data-viewer">
      <h1>{title}</h1>
      <div className="filter-refresh-container">
        <TableFilter
          onCommit={(value) => {
            resetSelection();
            refreshResults({ filterValue: value });
          }}
          initialValue={""}
        />
        <button
          type="button"
          className="refresh-data-button"
          title={localize("Refresh Data")}
          aria-label={localize("Refresh Data")}
          onClick={requestRefreshData}
        />
      </div>
      {columnMenu && <ColumnMenu {...columnMenu} />}
      <div
        className={`ag-grid-wrapper ${theme} ${allColumnsHidden ? "all-columns-hidden" : ""}`}
        style={gridStyles}
        onClick={() => columnMenu && dismissMenuWithoutFocus()}
        {...selectionRectangleHooks}
      >
        <AgGridReact
          ref={gridRef}
          cacheBlockSize={100}
          columnDefs={columns}
          defaultColDef={{ sortable: true }}
          maintainColumnOrder
          infiniteInitialRowCount={100}
          maxBlocksInCache={10}
          onGridReady={onGridReady}
          onColumnVisible={(event) => updateAllColumnsHidden(event.api)}
          rowModelType="infinite"
          theme="legacy"
          noRowsOverlayComponent={() =>
            allColumnsHidden
              ? null
              : localize("No data matches the current filters.")
          }
          onDragStarted={() => setGridDragging(true)}
          onDragCancelled={() => setGridDragging(false)}
          onDragStopped={() => setGridDragging(false)}
          suppressDragLeaveHidesColumns
        />

        {allColumnsHidden && (
          <div className="all-columns-hidden-overlay">
            <div className="all-columns-hidden-message">
              {localize("All columns are hidden.")}
            </div>

            <button
              type="button"
              className="all-columns-hidden-button"
              onClick={() => void openManageColumns()}
            >
              {localize("Manage Columns")}
            </button>
          </div>
        )}

        {manageColumnsOpen && (
          <ManageColumns
            columnState={initialColumnState}
            onClose={() => setManageColumnsOpen(false)}
            onApply={(updatedColumnState) => {
              const api = gridRef.current?.api;
              if (api) {
                api.applyColumnState({
                  state: [
                    {
                      colId: "#",
                    },
                    ...updatedColumnState.map((column) => ({
                      colId: column.colId,
                      hide: column.hide,
                    })),
                  ],
                  applyOrder: true,
                });
                updateAllColumnsHidden(api);
              }

              setManageColumnsOpen(false);
            }}
          />
        )}
      </div>
    </div>
  );
};

const root = createRoot(document.querySelector(".data-viewer-container"));
root.render(<DataViewer />);
