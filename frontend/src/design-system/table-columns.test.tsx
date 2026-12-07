import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  CurrencyAmount,
  DataTable,
  RowActions,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "./index";

type SampleRow = {
  id: string;
  reference: string;
  client: string;
  issue_date: string;
  total_minor: number;
};

describe("3-tier DataTable column helpers", () => {
  it("applies Tier 1, Tier 2, and Tier 3 classes and sticky right actions across headers and cells", () => {
    const columns = [
      tableTokenColumn<SampleRow>(
        {
          accessorKey: "reference",
          header: "Reference",
        },
        "reference",
      ),
      tableTextColumn<SampleRow>({
        accessorKey: "client",
        header: "Client",
      }),
      tableTokenColumn<SampleRow>({
        accessorKey: "issue_date",
        header: "Issue date",
      }),
      tableAmountColumn<SampleRow>({
        accessorKey: "total_minor",
        header: "Total",
        cell: ({ row }) => (
          <CurrencyAmount
            minor={row.original.total_minor}
            currency="AED"
            locale="en-IN"
          />
        ),
      }),
      tableTokenColumn<SampleRow>(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => (
            <RowActions
              subject={row.original.reference}
              primary={{ label: "View", href: `/invoices/${row.original.id}` }}
            />
          ),
        },
        "actions",
      ),
    ];

    render(
      <MemoryRouter>
        <DataTable
          mode="client"
          label="Invoices"
          getRowId={(r) => r.id}
          data={[
            {
              id: "13",
              reference: "INV-0013",
              client: "LA TILIA AT VILLA NOVA",
              issue_date: "2026-12-01",
              total_minor: 103948738737795,
            },
          ]}
          columns={columns}
        />
      </MemoryRouter>,
    );

    const refHeader = screen.getByRole("columnheader", { name: /Reference/i });
    const clientHeader = screen.getByRole("columnheader", { name: /Client/i });
    const actionsHeader = screen.getByRole("columnheader", { name: "Actions" });

    expect(refHeader).toHaveClass(
      "min-w-[105px]",
      "whitespace-nowrap",
      "data-table-col-reference",
    );
    expect(clientHeader).toHaveClass("whitespace-nowrap");
    expect(actionsHeader).toHaveClass(
      "min-w-[116px]",
      "whitespace-nowrap",
      "data-table-sticky-right",
    );

    const row = screen.getAllByRole("row")[1]!;
    const cells = within(row).getAllByRole("cell");
    expect(cells[0]).toHaveClass("min-w-[105px]", "whitespace-nowrap");
    expect(cells[1]).toHaveClass(
      "min-w-[140px]",
      "max-w-[220px]",
      "break-words",
      "leading-snug",
    );
    expect(cells[2]).toHaveClass("whitespace-nowrap", "data-table-col-token");
    expect(cells[3]).toHaveClass("align-right", "tabular-nums");
    expect(cells[4]).toHaveClass(
      "min-w-[116px]",
      "whitespace-nowrap",
      "data-table-sticky-right",
      "data-table-actions-cell",
    );
    expect(within(cells[3]!).getByText("10,39,48,73,87,377.95")).toBeVisible();
  });
});
