import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  useLocation,
  useNavigate,
  type MemoryRouterProps,
} from "react-router-dom";
import { Badge } from "./badge";
import { Breadcrumbs } from "./breadcrumbs";
import { Button, FormField, Input, buttonVariants } from "./controls";
import { ButtonGroup } from "./button-group";
import {
  TabLink,
  TabLinks,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useTabParam,
} from "./tabs";

const TABS = ["details", "related", "activity"] as const;
type TabId = (typeof TABS)[number];

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="location">{location.search}</output>;
}
function UrlTabs() {
  const [tab, setTab] = useTabParam<TabId>(TABS, "details");
  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as TabId)}>
      <TabsList label="Record sections">
        <TabsTrigger value="details">Details</TabsTrigger>
        <TabsTrigger value="related" count={3}>
          Related
        </TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="details">Details panel</TabsContent>
      <TabsContent value="related">Related panel</TabsContent>
      <TabsContent value="activity">Activity panel</TabsContent>
    </Tabs>
  );
}
function renderTabs(initialEntries: MemoryRouterProps["initialEntries"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <UrlTabs />
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe("Tabs", () => {
  it("exposes tablist, tab and tabpanel semantics with a counted trigger", () => {
    renderTabs(["/"]);
    expect(
      screen.getByRole("tablist", { name: "Record sections" }),
    ).toBeVisible();
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Related 3" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Details panel");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Details");
  });
  it("moves between tabs with arrow keys, Home and End", async () => {
    const user = userEvent.setup();
    renderTabs(["/"]);
    await user.tab();
    expect(screen.getByRole("tab", { name: "Details" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Related 3" })).toHaveFocus();
    await waitFor(() =>
      expect(screen.getByRole("tabpanel")).toHaveTextContent("Related panel"),
    );
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Activity" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "Details" })).toHaveFocus();
  });
  it("reads the active tab from the URL and writes changes back", async () => {
    const user = userEvent.setup();
    renderTabs(["/?tab=activity&view=all"]);
    expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(screen.getByRole("tab", { name: "Related 3" }));
    expect(screen.getByLabelText("location")).toHaveTextContent(
      "?tab=related&view=all",
    );
    await user.click(screen.getByRole("tab", { name: "Details" }));
    // The fallback is the absent param; unrelated params survive.
    expect(screen.getByLabelText("location")).toHaveTextContent("?view=all");
  });
  it("replaces the history entry instead of pushing a new one", async () => {
    const user = userEvent.setup();
    function BackButton() {
      const navigate = useNavigate();
      const location = useLocation();
      return (
        <>
          <output aria-label="path">{location.pathname}</output>
          <button onClick={() => void navigate(-1)}>Back</button>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={["/start", "/record"]} initialIndex={1}>
        <UrlTabs />
        <BackButton />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("tab", { name: "Activity" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("path")).toHaveTextContent("/start");
  });
  it("falls back safely when the URL value is unknown", () => {
    renderTabs(["/?tab=__proto__"]);
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Details panel");
  });
});

describe("TabLinks", () => {
  function Where() {
    return <p aria-label="path">{useLocation().pathname}</p>;
  }
  function renderLinks(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <TabLinks label="Views">
          <TabLink to="/one" current={path === "/one"}>
            One
          </TabLink>
          <TabLink to="/two" current={path === "/two"}>
            Two
          </TabLink>
        </TabLinks>
        <Where />
      </MemoryRouter>,
    );
  }
  it("is a named navigation of links: aria-current marks the page, no tab roles or aria-controls", () => {
    renderLinks("/two");
    const nav = screen.getByRole("navigation", { name: "Views" });
    expect(screen.queryByRole("tab")).toBeNull();
    expect(nav.querySelector("[aria-controls]")).toBeNull();
    expect(screen.getByRole("link", { name: "Two" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "One" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByRole("link", { name: "One" })).toHaveClass("tabs-trigger");
  });
  it("moves with Tab and follows a link with Enter", async () => {
    const user = userEvent.setup();
    renderLinks("/one");
    await user.tab();
    expect(screen.getByRole("link", { name: "One" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: "Two" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("path")).toHaveTextContent("/two");
  });
});

describe("Breadcrumbs", () => {
  it("renders a labelled nav list with the last item as the current page", () => {
    render(
      <MemoryRouter>
        <Breadcrumbs
          items={[
            { label: "Clients", href: "/clients" },
            { label: "Acme Ltd", href: "/clients/1" },
            { label: "Invoice 42" },
          ]}
        />
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(screen.getByRole("link", { name: "Clients" })).toHaveAttribute(
      "href",
      "/clients",
    );
    expect(screen.getByText("Invoice 42")).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(nav.querySelectorAll("[aria-current]")).toHaveLength(1);
    // Two separators sit between three items, hidden from assistive tech.
    expect(nav.querySelectorAll("li[aria-hidden='true']")).toHaveLength(2);
    expect(nav.querySelectorAll("ol")).toHaveLength(1);
  });
  it("can omit its own landmark inside a header that already provides one", () => {
    render(
      <MemoryRouter>
        <nav aria-label="Breadcrumb">
          <Breadcrumbs
            bare
            items={[{ label: "Home", href: "/" }, { label: "Here" }]}
          />
        </nav>
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    expect(screen.getByText("Here")).toHaveAttribute("aria-current", "page");
  });
});

describe("Badge and ButtonGroup", () => {
  it("renders tone and count variants as plain text chips", () => {
    render(
      <>
        <Badge tone="success">Verified</Badge>
        <Badge tone="brand" variant="count">
          12
        </Badge>
      </>,
    );
    expect(screen.getByText("Verified")).toHaveClass("badge", "badge-success");
    expect(screen.getByText("12")).toHaveClass("badge-brand", "badge-count");
  });
  it("labels the group and reflects toggle state through aria-pressed", async () => {
    const user = userEvent.setup();
    render(
      <ButtonGroup label="Period">
        <Button variant="secondary" aria-pressed>
          Month
        </Button>
        <Button variant="secondary" aria-pressed={false}>
          Year
        </Button>
      </ButtonGroup>,
    );
    expect(screen.getByRole("group", { name: "Period" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Month" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Year" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await user.tab();
    expect(screen.getByRole("button", { name: "Month" })).toHaveFocus();
  });
});

describe("Button sizes and required marker", () => {
  it("supports xs and icon-sm while keeping sm/md/lg", () => {
    render(
      <>
        <Button size="xs">Row</Button>
        <Button size="icon-sm" aria-label="More" />
        <Button size="sm">S</Button>
        <Button size="lg">L</Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Row" })).toHaveClass(
      "button",
      "control-xs",
    );
    expect(screen.getByRole("button", { name: "More" })).toHaveClass(
      "control-icon-sm",
    );
    expect(screen.getByRole("button", { name: "S" })).toHaveClass("control-sm");
    expect(screen.getByRole("button", { name: "L" })).toHaveClass("control-lg");
    expect(buttonVariants()).toContain("control-md");
  });
  it("exposes the required state to assistive tech while the asterisk stays hidden", () => {
    render(
      <FormField label="Legal name" required>
        <Input />
      </FormField>,
    );
    const input = screen.getByRole("textbox", { name: /Legal name/ });
    expect(input).toBeRequired();
    expect(input).toHaveAttribute("aria-required", "true");
    expect(screen.getByText("*")).toHaveAttribute("aria-hidden", "true");
  });
});
