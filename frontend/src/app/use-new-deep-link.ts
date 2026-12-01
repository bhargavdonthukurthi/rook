import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

/** URL parameter set by the quick-create menu (`?new=1`) to open a page's "new" dialog. */
const NEW_PARAM = "new";

/**
 * Opens a list page's "new" dialog from the `?new=1` deep link.
 *
 * `onRequest` runs once per link visit, during render (React's "adjust state while rendering"
 * pattern), so the dialog is open on the first render and no effect has to call setState. An
 * effect then only strips the parameter from the URL (`replace`, so Back is unaffected); the
 * dialog state stays with the page, so closing it can never re-open it.
 */
export function useNewDeepLink(onRequest: () => void): void {
  const [params, setParams] = useSearchParams();
  const requested = params.get(NEW_PARAM) === "1";
  const [handled, setHandled] = useState(false);
  if (requested !== handled) {
    setHandled(requested);
    if (requested) onRequest();
  }
  useEffect(() => {
    if (!requested) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(NEW_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [requested, setParams]);
}
