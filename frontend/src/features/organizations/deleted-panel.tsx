import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  InlineAlert,
  Button,
  ErrorState,
  LoadingState,
  EmptyState,
} from "../../design-system";
import { DetailPanel } from "../../design-system";
import { organizationsApi } from "../../api/organizations";
import { isAbort, safeMessage } from "../../api/errors";
import { queryKey } from "../../auth/session";
import { useAuth } from "../../auth/provider";
export function DeletedOrganizations() {
  const { store, session } = useAuth();
  const context = store.capture();
  const navigate = useNavigate();
  const [restoring, setRestoring] = useState<number | null>(null);
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: queryKey(context, "deleted-organizations"),
    queryFn: ({ signal }) =>
      organizationsApi.deleted(store.api, context, signal),
    retry: false,
  });
  async function restore(id: number) {
    setRestoring(id);
    setError("");
    try {
      await organizationsApi.restore(store.api, context, id);
      await store.refreshOrgs(id);
      await navigate(`/org/${id}/team`);
    } catch (error) {
      if (!isAbort(error)) setError(safeMessage(error));
    } finally {
      setRestoring(null);
    }
  }
  return (
    <DetailPanel
      title="Recently deleted"
      actions={
        <Button
          variant="ghost"
          disabled={query.isFetching || restoring !== null}
          onClick={() => void query.refetch()}
        >
          Reload deleted organizations
        </Button>
      }
    >
      {query.isPending ? (
        <LoadingState label="Loading deleted organizations" />
      ) : query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : query.data.length === 0 ? (
        <EmptyState
          title="No deleted organizations"
          description="Organizations you own within the restore period appear here."
        />
      ) : (
        <ul className="workspace-list">
          {query.data.map((org) => (
            <li key={`${session.sessionKey}:${org.id}`}>
              <div>
                <strong>{org.name}</strong>
                {org.purge_after && (
                  <p className="text-secondary">
                    Permanently deleted after{" "}
                    {new Date(org.purge_after).toLocaleDateString()}
                  </p>
                )}
              </div>
              <Button
                variant="secondary"
                aria-label={`Restore ${org.name}`}
                pending={restoring === org.id}
                disabled={restoring !== null}
                onClick={() => void restore(org.id)}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
    </DetailPanel>
  );
}
