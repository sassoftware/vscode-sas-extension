// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";

import localize from "./localize";

interface TableFilterProps {
  onCommit: (value: string) => void;
  initialValue: string;
  disabled: boolean;
}

const TableFilter = ({
  onCommit,
  initialValue,
  disabled,
}: TableFilterProps) => {
  const [filterValue, setFilterValue] = useState(initialValue);

  return (
    <div className="filter-wrapper">
      <div className="filter-input">
        <input
          type="text"
          disabled={disabled}
          title={localize("Enter expression")}
          placeholder={localize("Enter expression")}
          value={filterValue}
          onChange={(e) => setFilterValue(e.target.value)}
          onKeyUp={(e) => {
            if (e.key === "Enter") {
              onCommit(filterValue);
            }
          }}
        />
        {filterValue ? (
          <button
            className="clear"
            disabled={disabled}
            title={localize("Clear")}
            type="button"
            onClick={() => {
              setFilterValue("");
              onCommit("");
            }}
          ></button>
        ) : undefined}
        <button
          className="search"
          disabled={disabled}
          title={localize("Search")}
          type="button"
          onClick={() => onCommit(filterValue)}
        ></button>
      </div>
    </div>
  );
};

export default TableFilter;
