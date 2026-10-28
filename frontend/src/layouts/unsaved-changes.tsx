import { useRef } from "react";
import { useBeforeUnload, useBlocker, type Location } from "react-router-dom";
import { ConfirmDialog } from "../design-system";
/** Requires a React Router data router. Dirty state remains owned by the feature form. */
export function UnsavedChangesGuard({ unsaved }: { unsaved: boolean }) {
  const blocker = useBlocker(unsaved);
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
