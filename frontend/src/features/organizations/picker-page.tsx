import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Button,
  EmptyState,
  SearchBar,
  StatusBadge,
  buttonVariants,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { DeletedOrganizations } from "./deleted-panel";

export default function OrganizationPicker() {
  const { session, store } = useAuth();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const organizations = session.organizations.filter(
    (org) => !needle || org.name.toLowerCase().includes(needle),
  );
  const createLink = (
    <Link to="/organizations/new" className={buttonVariants()}>
      Create organization
    </Link>
  );
  return (
    <main id="main-content">
      <ListPage
        title="Choose an organization"
        description="Only workspaces linked to your account appear here."
        actions={
          <>
            {createLink}
            <Button variant="ghost" onClick={() => void store.logout()}>
              Sign out
            </Button>
          </>
        }
      >
        {session.organizations.length === 0 ? (
          <EmptyState
            title="No active organizations"
            description="Create your organization, or restore one below."
            action={createLink}
          />
        ) : (
          <>
            {session.organizations.length > 1 && (
              <SearchBar
                label="Search organizations"
                value={query}
                onValueChange={setQuery}
              />
            )}
            {organizations.length === 0 ? (
              <EmptyState
                variant="filtered"
                title="No matching organizations"
                description={`No organization name contains "${query.trim()}".`}
                onClear={() => setQuery("")}
              />
            ) : (
              <ul className="workspace-list">
                {organizations.map((org) => (
                  <li key={org.id}>
                    <div>
                      <strong>{org.name}</strong>
                      <p>
                        <StatusBadge domain="team_role" value={org.role} />
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        store.switchOrg(org.id);
                        void navigate(`/org/${org.id}`);
                      }}
                    >
                      Open {org.name}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <DeletedOrganizations />
      </ListPage>
    </main>
  );
}
