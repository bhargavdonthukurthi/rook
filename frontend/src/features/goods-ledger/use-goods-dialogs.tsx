import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { GoodsHolding, GoodsRelease } from "../../api/goods";
import {
  EditGoodsDialog,
  GoodsDeleteDialog,
  ReceiveGoodsDialog,
  ReleaseGoodsDialog,
  ReleasesDialog,
  type GoodsDeleteTarget,
} from "./goods-dialogs";

type DialogState =
  | { kind: "receive" }
  | { kind: "release"; holding: GoodsHolding }
  | { kind: "edit"; holding: GoodsHolding }
  | { kind: "view"; holding: GoodsHolding }
  | { kind: "delete"; target: GoodsDeleteTarget }
  | null;

export type GoodsActions = {
  receive: () => void;
  release: (holding: GoodsHolding) => void;
  edit: (holding: GoodsHolding) => void;
  view: (holding: GoodsHolding) => void;
  remove: (holding: GoodsHolding) => void;
};

/**
 * One open dialog at a time for the goods list and the client Goods tab: receive, release, edit, the releases
 * list and the delete confirmation. `clientId` fixes the customer of the receive dialog.
 */
export function useGoodsDialogs({
  clientId,
  canDeleteReleases,
}: {
  clientId?: number;
  canDeleteReleases: boolean;
}): { actions: GoodsActions; dialogs: ReactNode } {
  const [state, setState] = useState<DialogState>(null);
  const close = useCallback(() => setState(null), []);
  const actions = useMemo<GoodsActions>(
    () => ({
      receive: () => setState({ kind: "receive" }),
      release: (holding) => setState({ kind: "release", holding }),
      // Dialogs opened from the kebab menu open after it has fully closed; opening in the same tick leaves
      // `pointer-events: none` on the body (Radix).
      edit: (holding) =>
        window.setTimeout(() => setState({ kind: "edit", holding }), 0),
      view: (holding) =>
        window.setTimeout(() => setState({ kind: "view", holding }), 0),
      remove: (holding) =>
        window.setTimeout(
          () =>
            setState({ kind: "delete", target: { kind: "holding", holding } }),
          0,
        ),
    }),
    [],
  );
  function deleteRelease(holding: GoodsHolding, release: GoodsRelease) {
    setState(null);
    window.setTimeout(
      () =>
        setState({
          kind: "delete",
          target: { kind: "release", holding, release },
        }),
      0,
    );
  }
  let dialogs: ReactNode = null;
  if (state?.kind === "receive")
    dialogs = <ReceiveGoodsDialog clientId={clientId} close={close} />;
  else if (state?.kind === "release")
    dialogs = <ReleaseGoodsDialog holding={state.holding} close={close} />;
  else if (state?.kind === "edit")
    dialogs = <EditGoodsDialog holding={state.holding} close={close} />;
  else if (state?.kind === "view") {
    const holding = state.holding;
    dialogs = (
      <ReleasesDialog
        holding={holding}
        canDelete={canDeleteReleases}
        onDelete={(release) => deleteRelease(holding, release)}
        close={close}
      />
    );
  } else if (state?.kind === "delete")
    dialogs = <GoodsDeleteDialog target={state.target} close={close} />;
  return { actions, dialogs };
}
