import { useRef } from "react";
import { useBeforeUnload, useBlocker, type Location } from "react-router-dom";
import { ConfirmDialog } from "../design-system";
/** Requires a React Router data router. Dirty state remains owned by the feature form. */
export function UnsavedChangesGuard({
  unsaved,
  ignoreSearchChanges = false,
}: {
  unsaved: boolean;
  /**
   * Let navigation inside the same page through (paging, filtering and sorting write the query string) and only guard
   * leaving it. For screens that keep unsaved work while their list state lives in the URL.
   */
  ignoreSearchChanges?: boolean;
}) {
  const blocker = useBlocker(
    ignoreSearchChanges
      ? ({ currentLocation, nextLocation }) =>
          unsaved && currentLocation.pathname !== nextLocation.pathname
      : unsaved,
  );
  const leaving = useRef<Location | null>(null);
  useBeforeUnload((event) => {
    if (unsaved) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  return (
    <ConfirmDialog
      open={blocker.state === "blocked"}
      title="Leave without saving?"
      description="Your unsaved changes will be lost."
      confirmLabel="Leave page"
      destructive={false}
      onOpenChange={(open) => {
        if (
          !open &&
          blocker.state === "blocked" &&
          leaving.current !== blocker.location
        )
          blocker.reset();
      }}
      onConfirm={() => {
        if (blocker.state === "blocked") {
          leaving.current = blocker.location;
          blocker.proceed();
        }
      }}
    />
  );
}
