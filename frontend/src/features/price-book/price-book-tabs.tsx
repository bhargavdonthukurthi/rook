import { TabLink, TabLinks } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";

export type PriceBookView = "items" | "lists";

/**
 * The price book's two views: Items (the page at `/price_book`) and Price lists (`/price_book/price-lists`). Both live
 * under the one `price_book` module and each is its own page, so this is navigation (links, not a tabpanel); the current
 * one comes from the route.
 */
export function PriceBookTabs({ active }: { active: PriceBookView }) {
  const { context } = useWorkspace();
  const base = `/org/${context.orgId}/price_book`;
  return (
    <TabLinks label="Price book views">
      <TabLink to={base} current={active === "items"}>
        Items
      </TabLink>
      <TabLink to={`${base}/price-lists`} current={active === "lists"}>
        Price lists
      </TabLink>
    </TabLinks>
  );
}
