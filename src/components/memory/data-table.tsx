"use client";

import {
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnFiltersState,
  type RowData,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "@/lib/utils";

/**
 * 기억 표의 공통 표(TanStack Table v9). 정렬(머리 칸을 누르면 오름·내림)과 열 필터(부르는 쪽이 값을 넘김).
 * 행 아래에 펼친 칸(고치기 폼·AI 제안)을 끼워 넣을 수 있다. 좁은 화면에서는 가로로 스크롤한다.
 */
export const tableFeaturesSet = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, alphanumeric: sortFn_alphanumeric },
});
export type Features = typeof tableFeaturesSet;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Columns<T extends RowData> = ColumnDef<Features, T, any>[];

export function DataTable<T extends { id: string }>({
  label,
  testId,
  data,
  columns,
  filters,
  initialSorting = [],
  expandedId,
  renderExpanded,
  rowClassName,
  empty,
}: {
  label: string;
  testId?: string;
  data: T[];
  columns: Columns<T>;
  filters: ColumnFiltersState;
  initialSorting?: SortingState;
  expandedId?: string | null;
  renderExpanded?: (row: T) => React.ReactNode;
  rowClassName?: (row: T) => string | undefined;
  empty: React.ReactNode;
}) {
  const [sorting, setSorting] = useState<SortingState>(initialSorting);
  const table = useTable({
    features: tableFeaturesSet,
    columns,
    data,
    getRowId: (row) => row.id,
    state: { sorting, columnFilters: filters },
    onSortingChange: setSorting,
  });
  const rows = table.getRowModel().rows;

  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full min-w-[40rem] text-sm" aria-label={label} data-testid={testId}>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted();
                const canSort = header.column.getCanSort();
                return (
                  <th
                    key={header.id}
                    className="px-2 py-1.5 text-left font-medium whitespace-nowrap"
                    aria-sort={
                      sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined
                    }
                  >
                    {header.isPlaceholder ? null : canSort ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-0.5 hover:text-foreground"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        <table.FlexRender header={header} />
                        {sorted === "asc" ? (
                          <ArrowUpIcon className="size-3" />
                        ) : sorted === "desc" ? (
                          <ArrowDownIcon className="size-3" />
                        ) : (
                          <ChevronsUpDownIcon className="size-3 opacity-40" />
                        )}
                      </button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-2 py-6 text-center text-muted-foreground">
                {empty}
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <Fragment key={row.id}>
              <tr className={cn("border-t align-top", rowClassName?.(row.original))}>
                {row.getAllCells().map((cell) => (
                  <td key={cell.id} className="px-2 py-2">
                    <table.FlexRender cell={cell} />
                  </td>
                ))}
              </tr>
              {expandedId === row.id && renderExpanded && (
                <tr className="bg-muted/30">
                  <td colSpan={columns.length} className="px-3 py-3">
                    {renderExpanded(row.original)}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
