import type { ReactNode } from "react";
import { PageHeader } from "./page-templates";

/** Anonymous authentication uses a bounded form, without business-form save chrome. */
export function AuthPage({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main id="main-content" className="auth-page">
      <div className="auth-layout">
        <div className="auth-brand">
          <div className="auth-wordmark">
            <span className="auth-mark" aria-hidden="true">
              S
            </span>
            <span>SoloHQ</span>
          </div>
          <div className="auth-brand-copy">
            <p className="auth-brand-title">
              Your business,
              <br />
              in one place.
            </p>
            <p>
              Manage clients, projects and invoices in one connected workspace.
            </p>
          </div>
          <p className="auth-brand-caption">Built for the way you work.</p>
        </div>
        <div className="auth-content">
          <div className="auth-panel">
            <PageHeader title={title} description={description} />
            {children}
          </div>
        </div>
      </div>
    </main>
  );
}
