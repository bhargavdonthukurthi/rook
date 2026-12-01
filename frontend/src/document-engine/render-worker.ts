import { handleRender, handleWarm, transferList } from "./render-handler";
import type { WorkerReply, WorkerRequest } from "./render-protocol";
import { workerShaperFor } from "./worker-text-shaper";

/**
 * The PDF render worker's entry: all logic is in `handleRender` / `handleWarm` (pure functions the tests call
 * in-process); this file only connects them to `onmessage` / `postMessage`. The worker is long-lived, so the engine's
 * font-metric memo (`font-memo.ts`), the byte arrays it was sent (fonts, pictures) and the Arabic shaper survive from one
 * render to the next. The client sends one request at a time.
 */
type Scope = {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerReply, transfer?: Transferable[]) => void;
};
const scope = self as unknown as Scope;

scope.onmessage = (event) => {
  const request = event.data;
  if (request?.type === "render") {
    scope.postMessage({ type: "started", id: request.id });
    void handleRender(request, { shaperFor: workerShaperFor }).then((reply) =>
      scope.postMessage(reply, transferList(reply)),
    );
  } else if (request?.type === "warm") {
    void handleWarm(request).then((reply) => scope.postMessage(reply));
  }
};
