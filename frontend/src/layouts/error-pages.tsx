import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Compass, Lock, SlidersHorizontal } from "lucide-react";
import { ErrorState, buttonVariants } from "../design-system";
import { DashboardPage } from "./page-templates";

/**
 * Distinct error pages (design-standard 5, last row). They render only the page body: mount them
 * inside `AppShell` so the single `<main id="main-content">`, skip link and navigation stay put.
 */
export type ErrorPageLink = { to: string; label: string };

function ReturnLink({ link }: { link: ErrorPageLink }) {
  return (
    <Link className={buttonVariants({ variant: "secondary" })} to={link.to}>
      {link.label}
    </Link>
  );
}

/** 403: the resource exists but this account may not use it. */
export function ForbiddenPage({
  description = "Your role does not allow you to open this page. Ask an organization owner if you need access.",
  returnTo,
}: {
  description?: string;
  returnTo: ErrorPageLink;
}) {
  return (
    <DashboardPage title="You do not have access">
      <ErrorState
        icon={Lock}
        title="Access denied"
        description={description}
        action={<ReturnLink link={returnTo} />}
      />
    </DashboardPage>
  );
}

/** 404: nothing exists at this address. */
export function NotFoundPage({
  description = "This address does not match a page in SoloHQ. Check the link or return to your workspace.",
  returnTo,
}: {
  description?: string;
  returnTo: ErrorPageLink;
}) {
  return (
    <DashboardPage title="Page not found">
      <ErrorState
        icon={Compass}
        title="Nothing here"
        description={description}
        action={<ReturnLink link={returnTo} />}
      />
    </DashboardPage>
  );
}

/** A feature that exists but is switched off for the organization (not an access problem). */
export function UnavailablePage({
  description,
  note,
  primaryAction,
  returnTo,
  children,
}: {
  description: string;
  note?: ReactNode;
  primaryAction?: ReactNode;
  returnTo: ErrorPageLink;
  children?: ReactNode;
}) {
  return (
    <DashboardPage title="Page unavailable">
      <ErrorState
        icon={SlidersHorizontal}
        title="Turned off"
        description={description}
        note={note}
        action={
          <>
            {primaryAction}
            <ReturnLink link={returnTo} />
          </>
        }
      />
      {children}
    </DashboardPage>
  );
}

/** A route threw while rendering or loading. `details` is the sanitised message, never a stack. */
export function RouteCrashPage({
  returnTo,
  onRetry,
  details,
}: {
  returnTo: ErrorPageLink;
  onRetry?: () => void;
  details?: string;
}) {
  return (
    <DashboardPage title="Unable to open page">
      <ErrorState
        title="This page failed to load"
        description="Something went wrong while opening this page. Try again, or return to your workspace."
        onRetry={onRetry}
        details={details}
        action={<ReturnLink link={returnTo} />}
      />
    </DashboardPage>
  );
}
