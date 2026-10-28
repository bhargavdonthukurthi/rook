import type { Member, Role, User } from "../api/contracts";
const rank: Record<Role, number> = { owner: 4, admin: 3, member: 2, viewer: 1 };
export function effectiveRole(user: User | null, role: Role): Role {
  return user?.is_super_admin ? "owner" : role;
}
export function canManage(role: Role): boolean {
  return role === "owner" || role === "admin";
}
export function grantableRoles(role: Role): Role[] {
  return (["owner", "admin", "member", "viewer"] as Role[]).filter(
    (target) => role === "owner" || rank[target] < rank[role],
  );
}
export function canManageMember(role: Role, target: Member): boolean {
  return (
    canManage(role) && (role === "owner" || rank[target.role] < rank[role])
  );
}
export function lastOwner(target: Member, members: readonly Member[]): boolean {
  return (
    target.role === "owner" &&
    members.filter((row) => row.role === "owner").length <= 1
  );
}
