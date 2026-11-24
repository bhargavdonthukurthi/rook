import { handleRender, transferList } from "./render-handler";
import type { RenderRequest, WorkerReply } from "./render-protocol";
import { workerShaperFor } from "./worker-text-shaper";

/**
 * The PDF render worker's entry: all logic is in `handleRender` (a pure function the tests call in-process); this file
 * only connects it to `onmessage` / `postMessage`. The worker is long-lived, so the engine's font-metric memo
 * (`font-memo.ts`) and the Arabic shaper survive from one render to the next. The client sends one render at a time.
 */
type Scope = {
  onmessage: ((event: MessageEvent<RenderRequest>) => void) | null;
  postMessage: (message: WorkerReply, transfer?: Transferable[]) => void;
};
const scope = self as unknown as Scope;

scope.onmessage = (event) => {
  const request = event.data;
  if (request?.type !== "render") return;
  scope.postMessage({ type: "started", id: request.id });
  void handleRender(request, { shaperFor: workerShaperFor }).then((reply) =>
    scope.postMessage(reply, transferList(reply)),
  );
};
