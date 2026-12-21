import { useMemo, useState } from "react";
import { Button } from "./controls";
import { InlineAlert } from "./inline-alert";
import { SkeletonText } from "./skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

type RenderedEmail = {
  subject: string;
  preheader: string;
  html_body: string;
  text_body: string;
};

/** Display server-rendered content without activating links or remote resources. */
export function EmailPreview({ preview, pending, error, onRetry, note }: {
  preview?: RenderedEmail;
  pending?: boolean;
  error?: boolean;
  onRetry?: () => void;
  note?: string;
}) {
  const [mode, setMode] = useState("desktop");
  const html = useMemo(() => {
    if (!preview) return "";
    const document = new DOMParser().parseFromString(preview.html_body, "text/html");
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
    document.head.prepend(policy);
    document.querySelectorAll("a, area").forEach((link) => {
      link.removeAttribute("href");
      link.removeAttribute("target");
      link.setAttribute("tabindex", "-1");
    });
    return `<!doctype html>${document.documentElement.outerHTML}`;
  }, [preview]);

  return (
    <section className="email-preview" aria-label="Email preview" aria-busy={pending}>
      <div className="email-preview-heading">
        <h2>Preview</h2>
        <div className="flex items-center gap-2"><span className="text-xs text-secondary">Links disabled</span>{onRetry && preview && !pending && !error && <Button type="button" variant="ghost" size="sm" onClick={onRetry}>Refresh</Button>}</div>
      </div>
      {note && <p className="text-sm text-secondary">{note}</p>}
      <Tabs value={mode} onValueChange={setMode}>
        <TabsList label="Email preview format">
          <TabsTrigger value="desktop">Desktop</TabsTrigger>
          <TabsTrigger value="mobile">Mobile</TabsTrigger>
          <TabsTrigger value="text">Plain text</TabsTrigger>
        </TabsList>
        {pending ? <SkeletonText lines={8} label="Updating email preview" /> : error ? (
          <InlineAlert tone="error" action={onRetry ? <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Try again</Button> : undefined}>
            Could not load the preview. Your message is still here.
          </InlineAlert>
        ) : preview ? (
          <>
            <div className="email-preview-envelope">
              <p className="font-medium wrap-anywhere">{preview.subject}</p>
              {preview.preheader && <p className="text-sm text-secondary wrap-anywhere">{preview.preheader}</p>}
            </div>
            <TabsContent value="desktop">
              <iframe title="Desktop email preview" sandbox="" referrerPolicy="no-referrer" srcDoc={html} className="email-preview-frame" />
            </TabsContent>
            <TabsContent value="mobile">
              <iframe title="Mobile email preview" sandbox="" referrerPolicy="no-referrer" srcDoc={html} className="email-preview-frame email-preview-frame-mobile" />
            </TabsContent>
            <TabsContent value="text">
              <pre className="email-preview-text">{preview.text_body}</pre>
            </TabsContent>
          </>
        ) : <p className="text-sm text-secondary" role="status">Select a template to see its preview.</p>}
      </Tabs>
    </section>
  );
}
