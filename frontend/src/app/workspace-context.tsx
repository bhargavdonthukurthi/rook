import { createContext, useContext } from "react";
import type { RequestContext } from "../api/client";
import type { Organization, Role } from "../api/contracts";
export type Workspace = {
  context: RequestContext;
  organization: Organization;
  modules: readonly string[];
  role: Role;
};
export const WorkspaceContext = createContext<Workspace | null>(null);
export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("An active workspace is required");
  return value;
}
