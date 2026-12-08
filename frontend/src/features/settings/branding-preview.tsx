import { useEffect, useState } from "react";
import { Button, InlineAlert, LoadingState } from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { readBrandingAsset } from "../../api/branding-assets";
import { safeMessage, isAbort } from "../../api/errors";
import type { BrandingAsset } from "../../api/settings";
export function BrandingPreview({ asset }: { asset: BrandingAsset }) {
  const { organization } = useWorkspace();
  const url = organization[`${asset}_url`];
  const [attempt, setAttempt] = useState(0);
  return typeof url === "string" && url ? (
    <AssetPreview
      key={`${url}:${attempt}`}
      url={url}
      asset={asset}
      retry={() => setAttempt((v) => v + 1)}
    />
  ) : null;
}
function AssetPreview({
  url,
  asset,
  retry,
}: {
  url: string;
  asset: BrandingAsset;
  retry: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const [preview, setPreview] = useState<{ url: string; pdf: boolean } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let blobUrl: string | undefined;
    let active = true;
    void readBrandingAsset({
      context,
      url,
      current: (c) => active && store.isCurrent(c),
      signal: controller.signal,
    })
      .then((blob) => {
        if (!active || !store.isCurrent(context)) return;
        blobUrl = URL.createObjectURL(blob);
        setPreview({ url: blobUrl, pdf: blob.type === "application/pdf" });
      })
      .catch((e) => {
        if (active && store.isCurrent(context) && !isAbort(e))
          setError(safeMessage(e));
      })
      .finally(() => {
        if (active && store.isCurrent(context)) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [url, context, store]);
  return (
    <>
      {loading && <LoadingState label={`Loading ${asset}`} />}{" "}
      {error && (
        <InlineAlert
          tone="error"
          action={<Button onClick={retry}>Retry {asset}</Button>}
        >
          {error}
        </InlineAlert>
      )}
      {preview &&
        (preview.pdf ? (
          <>
            <object
              data={preview.url}
              type="application/pdf"
              className="document-preview"
            >
              <iframe
                title={`${asset} preview`}
                src={preview.url}
                className="document-preview"
              />
            </object>
            {asset !== "letterhead" && (
              <InlineAlert tone="warning">
                {asset === "logo"
                  ? "This logo is a PDF and will be skipped in document previews and non-letterhead headers. Upload a PNG, JPEG, WebP, or GIF image instead."
                  : `This ${asset} is a PDF and cannot be embedded onto documents. Replace it with a PNG, JPEG, WebP, or GIF image.`}
              </InlineAlert>
            )}
          </>
        ) : (
          <img
            src={preview.url}
            alt={`${asset} preview`}
            className="branding-preview"
          />
        ))}
    </>
  );
}
