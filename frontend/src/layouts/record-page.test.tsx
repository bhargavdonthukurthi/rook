import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { expect, test } from "vitest";
import { FormErrorSummary } from "../design-system/form-error-summary";
import { HighlightsPanel } from "../design-system/highlights-panel";
import { Path } from "../design-system/path";
import { DetailPage, FormPage, RecordPage } from "./index";

// FormPage uses useBlocker, which needs a data router.
const renderInRouter = (element: ReactElement) =>
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element }])} />);

test("RecordPage composes breadcrumbs, highlights h1, path, tabs, content and aside on the detail template", () => {
  const { container } = render(
    <MemoryRouter>
      <RecordPage
        breadcrumbs={<a href="/invoices">Invoices</a>}
        highlights={<HighlightsPanel title="INV-0042" fields={[{ label: "Client", value: "Acme" }]} />}
        path={<Path steps={[{ id: "a", label: "Draft" }]} currentId="a" />}
        tabs={<div role="tablist" aria-label="Sections" />}
        aside={<aside aria-label="Side">Aside</aside>}
      >
        <p>Body</p>
      </RecordPage>
    </MemoryRouter>,
  );
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("INV-0042");
  expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Invoices");
  expect(screen.getByRole("list", { name: "Progress" })).toBeVisible();
  expect(screen.getByRole("tablist", { name: "Sections" })).toBeVisible();
  expect(screen.getByText("Body")).toBeVisible();
  expect(screen.getByRole("complementary", { name: "Side" })).toBeVisible();
  const root = container.firstElementChild;
  expect(root).toHaveClass("page", "page-detail", "page-record");
  expect(container.querySelector(".detail-grid")).not.toBeNull();
});

test("RecordPage without an aside uses a single column and no empty page header", () => {
  const { container } = render(
    <RecordPage breadcrumbs="Home" highlights={<HighlightsPanel title="Acme" />}>
      <p>Body</p>
    </RecordPage>,
  );
  expect(container.querySelector(".page-header")).toBeNull();
  expect(container.querySelector(".detail-grid")).toBeNull();
});

test("DetailPage stays backwards compatible and accepts an optional className", () => {
  const { container } = render(
    <DetailPage title="Client" className="extra">
      <p>Body</p>
    </DetailPage>,
  );
  expect(container.firstElementChild).toHaveClass("page", "page-detail", "extra");
  expect(screen.getByRole("heading", { level: 1, name: "Client" })).toBeVisible();
});

test("FormPage renders the error summary above the first section and keeps its body class", () => {
  const { container } = renderInRouter(
    <FormPage
      title="New invoice"
      onSubmit={(event) => event.preventDefault()}
      saveActions={<button type="submit">Save</button>}
      errorSummary={
        <FormErrorSummary
          errors={{ client: { type: "required", message: "Select a client" } }}
          getLabel={() => "Client"}
        />
      }
    >
      <section aria-label="First section">Section</section>
    </FormPage>,
  );
  const form = container.querySelector("form");
  expect(form).toHaveClass("page-content", "form-page-body");
  expect(form?.className).not.toContain("pb-28");
  const alert = screen.getByRole("alert");
  const section = screen.getByRole("region", { name: "First section" });
  expect(alert.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("FormPage without an error summary is unchanged", () => {
  renderInRouter(
    <FormPage
      title="Plain"
      onSubmit={(event) => event.preventDefault()}
      saveActions={<button type="submit">Save</button>}
    >
      <p>Field</p>
    </FormPage>,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Save" })).toBeVisible();
});
