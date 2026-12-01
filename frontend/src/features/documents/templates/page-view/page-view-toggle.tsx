import { Button, ButtonGroup } from "../../../../design-system";

/**
 * "Page view" (the real PDF is the editing surface) or "Classic canvas" (the HTML sheet): a labelled segmented control.
 * The current choice is `aria-pressed`, so it never depends on colour alone.
 */
export function PageViewToggle({
  pageView,
  onChange,
}: {
  pageView: boolean;
  onChange: (pageView: boolean) => void;
}) {
  return (
    <ButtonGroup label="Editing view" className="page-view-toggle">
      <Button
        variant="secondary"
        aria-pressed={pageView}
        onClick={() => onChange(true)}
      >
        Page view
      </Button>
      <Button
        variant="secondary"
        aria-pressed={!pageView}
        onClick={() => onChange(false)}
      >
        Classic canvas
      </Button>
    </ButtonGroup>
  );
}
