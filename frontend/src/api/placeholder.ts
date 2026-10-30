/**
 * `placeholderData` for paged and filtered lists: the previous page stays on screen while the next filter or page
 * loads, but only inside the same scope. Pass the organization-scoped key prefix, for example
 * `queryKey(context, "accounts")`. A query under another organization, user or session never borrows the previous
 * one's rows, so switching organizations shows a loading state instead of someone else's data.
 */
export function keepPreviousWithin(scope: readonly unknown[]) {
  const prefix = scope.join("|");
  return <T>(
    previous: T | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ): T | undefined =>
    previousQuery &&
    previousQuery.queryKey.slice(0, scope.length).join("|") === prefix
      ? previous
      : undefined;
}
