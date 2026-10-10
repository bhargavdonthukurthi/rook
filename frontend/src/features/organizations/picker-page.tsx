import { Link, useNavigate } from "react-router-dom";
import { Button, EmptyState } from "../../design-system";
import { ListPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { DeletedOrganizations } from "./deleted-panel";
export default function OrganizationPicker() {
  const { session, store } = useAuth();
  const navigate = useNavigate();
  return (
    <main id="main-content">
      <ListPage
        title="Choose an organization"
        description="Only workspaces linked to your account appear here."
        actions={
          <div className="page-actions">
            <Link to="/organizations/new">Create organization</Link>
            <Button variant="ghost" onClick={() => void store.logout()}>
              Sign out
            </Button>
          </div>
        }
      >
        {session.organizations.length === 0 ? (
          <EmptyState
            title="No active organizations"
            description="Create your organization, or restore one below."
            action={<Link to="/organizations/new">Create organization</Link>}
          />
        ) : (
          <ul className="workspace-list">
            {session.organizations.map((org) => (
              <li key={org.id}>
                <div>
                  <strong>{org.name}</strong>
                  <p className="text-secondary">{org.role}</p>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => {
                    store.switchOrg(org.id);
                    void navigate(`/org/${org.id}/team`);
                  }}
                >
                  Open {org.name}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DeletedOrganizations />
      </ListPage>
    </main>
  );
}
