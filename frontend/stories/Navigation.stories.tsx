import { useState } from "react";
import { useLocation } from "react-router-dom";
import { LayoutGrid, List, MoreHorizontal, Plus } from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../src/design-system";
import { Badge } from "../src/design-system/badge";
import { Breadcrumbs } from "../src/design-system/breadcrumbs";
import { ButtonGroup } from "../src/design-system/button-group";
import {
  TabLink,
  TabLinks,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useTabParam,
} from "../src/design-system/tabs";
import { PageHeader } from "../src/layouts";

const meta = {
  title: "Foundation/Navigation",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const TabsDefault: Story = {
  render: () => (
    <div className="page">
      <h1>Tabs</h1>
      <Tabs defaultValue="details">
        <TabsList label="Record sections">
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="related">Related</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="locked" disabled>
            Locked
          </TabsTrigger>
        </TabsList>
        <TabsContent value="details">Details panel</TabsContent>
        <TabsContent value="related">Related panel</TabsContent>
        <TabsContent value="activity">Activity panel</TabsContent>
      </Tabs>
      <p>Use the arrow keys, Home and End to move between tabs.</p>
    </div>
  ),
};
export const TabsWithCounts: Story = {
  render: () => (
    <div className="page">
      <h1>Tabs with counts</h1>
      <Tabs defaultValue="open">
        <TabsList label="Invoice status">
          <TabsTrigger value="all" count={128}>
            All
          </TabsTrigger>
          <TabsTrigger value="open" count={12}>
            Open
          </TabsTrigger>
          <TabsTrigger value="overdue" count={0}>
            Overdue
          </TabsTrigger>
          <TabsTrigger value="paid" count={116}>
            Paid
          </TabsTrigger>
        </TabsList>
        <TabsContent value="all">All invoices</TabsContent>
        <TabsContent value="open">Open invoices</TabsContent>
        <TabsContent value="overdue">Overdue invoices</TabsContent>
        <TabsContent value="paid">Paid invoices</TabsContent>
      </Tabs>
    </div>
  ),
};
export const TabLinksRoutes: Story = {
  render: function TabLinksExample() {
    const path = useLocation().pathname;
    return (
      <div className="page">
        <h1>Tab links</h1>
        <TabLinks label="Price book views">
          <TabLink to="/items" current={path !== "/lists"}>
            Items
          </TabLink>
          <TabLink to="/lists" current={path === "/lists"}>
            Price lists
          </TabLink>
        </TabLinks>
        <p>
          Each view is its own page, so these are links (aria-current marks the page) rather than tabs. Tab moves
          between them and Enter follows one.
        </p>
      </div>
    );
  },
};
export const TabsOverflow: Story = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
  render: () => (
    <div className="page" style={{ maxWidth: "20rem" }}>
      <h1>Overflow</h1>
      <Tabs defaultValue="t1">
        <TabsList label="Many sections">
          {["Overview", "Employment", "Compensation", "Documents", "Hub"].map(
            (name, index) => (
              <TabsTrigger key={name} value={`t${index + 1}`}>
                {name}
              </TabsTrigger>
            ),
          )}
        </TabsList>
        <TabsContent value="t1">The tab list scrolls horizontally.</TabsContent>
      </Tabs>
    </div>
  ),
};
const SECTIONS = ["details", "related", "activity"] as const;
type Section = (typeof SECTIONS)[number];
export const TabsUrlState: Story = {
  render: function UrlStateExample() {
    const [tab, setTab] = useTabParam<Section>(SECTIONS, "details");
    const location = useLocation();
    return (
      <div className="page">
        <h1>Tabs in the URL</h1>
        <Tabs value={tab} onValueChange={(next) => setTab(next as Section)}>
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
        <p>
          Current query string: <code>{location.search || "(none)"}</code>. The
          default tab leaves the URL clean and unknown values fall back to it.
        </p>
      </div>
    );
  },
};

export const BreadcrumbTrail: Story = {
  render: () => (
    <div className="page">
      <h1>Breadcrumbs</h1>
      <Breadcrumbs
        items={[
          { label: "Clients", href: "/clients" },
          { label: "Acme Ltd", href: "/clients/1" },
          { label: "Invoice INV-0042" },
        ]}
      />
      <h2>Inside PageHeader</h2>
      <PageHeaderExample />
    </div>
  ),
};
function PageHeaderExample() {
  // PageHeader already renders the Breadcrumb landmark, so `bare` avoids nesting two.
  return (
    <PageHeader
      title="Invoice INV-0042"
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Clients", href: "/clients" },
            { label: "Invoice INV-0042" },
          ]}
        />
      }
    />
  );
}

export const BadgeTones: Story = {
  render: () => (
    <div className="page">
      <h1>Badges</h1>
      <div className="filter-bar">
        {(
          ["neutral", "brand", "success", "warning", "danger", "info"] as const
        ).map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </div>
      <div className="filter-bar">
        {(
          ["neutral", "brand", "success", "warning", "danger", "info"] as const
        ).map((tone) => (
          <Badge key={tone} tone={tone} variant="count">
            {tone.length}
          </Badge>
        ))}
      </div>
      <p>Badges are not statuses; record statuses use StatusBadge.</p>
    </div>
  ),
};

export const ButtonGroups: Story = {
  render: function ButtonGroupExample() {
    const [view, setView] = useState<"list" | "grid">("list");
    const [period, setPeriod] = useState("month");
    return (
      <div className="page">
        <h1>Button groups</h1>
        <ButtonGroup label="View">
          <Button
            variant="secondary"
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            <List aria-hidden="true" />
            List
          </Button>
          <Button
            variant="secondary"
            aria-pressed={view === "grid"}
            onClick={() => setView("grid")}
          >
            <LayoutGrid aria-hidden="true" />
            Grid
          </Button>
        </ButtonGroup>
        <ButtonGroup label="Period">
          {["week", "month", "quarter", "year"].map((value) => (
            <Button
              key={value}
              variant="secondary"
              size="sm"
              aria-pressed={period === value}
              onClick={() => setPeriod(value)}
            >
              {value}
            </Button>
          ))}
        </ButtonGroup>
        <ButtonGroup label="Record actions">
          <Button variant="secondary">
            <Plus aria-hidden="true" />
            New
          </Button>
          <Button variant="secondary" size="icon-sm" aria-label="More actions">
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </ButtonGroup>
      </div>
    );
  },
};

export const ButtonSizes: Story = {
  render: () => (
    <div className="page">
      <h1>Button sizes</h1>
      {(["primary", "secondary", "ghost", "destructive"] as const).map(
        (variant) => (
          <div className="filter-bar" key={variant}>
            <Button variant={variant} size="xs">
              xs 24
            </Button>
            <Button variant={variant} size="sm">
              sm 28
            </Button>
            <Button variant={variant} size="md">
              md 32
            </Button>
            <Button variant={variant} size="lg">
              lg 40
            </Button>
            <Button variant={variant} size="icon-sm" aria-label="More">
              <MoreHorizontal aria-hidden="true" />
            </Button>
            <Button variant={variant} size="xs" disabled>
              Disabled
            </Button>
            <Button variant={variant} size="xs" pending>
              Saving
            </Button>
          </div>
        ),
      )}
      <p>On coarse pointers and below 600px every size grows to 48px.</p>
    </div>
  ),
};
