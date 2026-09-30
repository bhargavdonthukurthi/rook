"""Privilege-escalation and cross-tenant account-takeover checks for member management.

Rules under test (ARCHITECTURE.md §6.3 / §10.1):
* Only an owner can create, promote to, demote, remove or reset an owner (or anyone of equal rank).
* An admin can manage only members and viewers, and can grant only roles below their own.
* A password can be reset only for accounts that belong to no other organization.
* An organization always keeps at least one owner.
"""
from __future__ import annotations


def _base(org) -> str:
    return f"/api/v1/organizations/{org.org_id}/members"


async def _role_of(world, org, user_id):
    row = await world.db.one("SELECT role FROM org_members WHERE org_id = ? AND user_id = ?", [org.org_id, user_id])
    return row["role"] if row else None


# ---------------------------------------------------------------- privilege escalation

async def test_an_admin_cannot_promote_themselves_to_owner(world):
    r = await world.request("PUT", f"{_base(world.a)}/{world.a.admin_id}/role", world.a.admin_id, json={"role": "owner"})
    assert r.status_code == 403
    assert await _role_of(world, world.a, world.a.admin_id) == "admin"


async def test_an_admin_cannot_add_someone_as_owner_or_admin(world):
    for role in ("owner", "admin"):
        r = await world.request("POST", _base(world.a), world.a.admin_id,
                                json={"display_name": "X", "email": f"x-{role}@example.com", "role": role, "create_hr_employee": False})
        assert r.status_code == 403, role
        assert await world.db.one("SELECT id FROM users WHERE email = ?", [f"x-{role}@example.com"]) is None


async def test_an_admin_can_add_members_and_viewers(world):
    for role in ("member", "viewer"):
        r = await world.request("POST", _base(world.a), world.a.admin_id,
                                json={"display_name": "Y", "email": f"y-{role}@example.com", "role": role, "create_hr_employee": False})
        assert r.status_code == 200, r.text


async def test_an_admin_cannot_act_on_the_owner(world):
    owner = world.a.owner_id
    changes = [
        ("PUT", f"{_base(world.a)}/{owner}/role", {"json": {"role": "member"}}),
        ("PUT", f"{_base(world.a)}/{owner}/password", {"json": {"password": "NewPassw0rd!"}}),
        ("DELETE", f"{_base(world.a)}/{owner}", {}),
    ]
    for method, url, kwargs in changes:
        r = await world.request(method, url, world.a.admin_id, **kwargs)
        assert r.status_code == 403, f"{method} {url}: {r.status_code}"
    assert await _role_of(world, world.a, owner) == "owner"
    assert (await world.db.one("SELECT password_hash FROM users WHERE id = ?", [owner]))["password_hash"] == "x"


async def test_an_admin_cannot_act_on_another_admin(world):
    other_admin = 999
    await world.db.execute("INSERT INTO users (id, username, email, display_name, password_hash, status) VALUES (999, 'adm2', 'adm2@example.com', 'Adm2', 'x', 'active')")
    await world.db.execute("INSERT INTO org_members (org_id, user_id, role, invited_by) VALUES (?, 999, 'admin', ?)", [world.a.org_id, world.a.owner_id])
    for method, url, kwargs in (
        ("PUT", f"{_base(world.a)}/{other_admin}/role", {"json": {"role": "viewer"}}),
        ("DELETE", f"{_base(world.a)}/{other_admin}", {}),
    ):
        r = await world.request(method, url, world.a.admin_id, **kwargs)
        assert r.status_code == 403


async def test_an_admin_can_manage_members_and_viewers(world):
    a = world.a
    r = await world.request("PUT", f"{_base(a)}/{a.member_id}/role", a.admin_id, json={"role": "viewer"})
    assert r.status_code == 200 and await _role_of(world, a, a.member_id) == "viewer"
    r = await world.request("PUT", f"{_base(a)}/{a.viewer_id}/password", a.admin_id, json={"password": "NewPassw0rd!"})
    assert r.status_code == 200 and r.json()["new_password"] == "NewPassw0rd!"
    r = await world.request("DELETE", f"{_base(a)}/{a.member_id}", a.admin_id)
    assert r.status_code == 204 and await _role_of(world, a, a.member_id) is None


async def test_an_owner_can_manage_everyone_including_other_owners(world):
    a = world.a
    r = await world.request("PUT", f"{_base(a)}/{a.admin_id}/role", a.owner_id, json={"role": "owner"})
    assert r.status_code == 200 and await _role_of(world, a, a.admin_id) == "owner"
    r = await world.request("PUT", f"{_base(a)}/{a.admin_id}/password", a.owner_id, json={"password": "NewPassw0rd!"})
    assert r.status_code == 200


# ---------------------------------------------------------------- cross-tenant account takeover

async def test_an_admin_cannot_take_over_an_account_that_belongs_to_another_org(world):
    """Add org B's owner to org A by email, then try to reset their (global) password."""
    victim = world.b.owner_id
    r = await world.request("POST", _base(world.a), world.a.owner_id,
                            json={"display_name": "Victim", "email": "B-owner@example.com", "role": "member", "create_hr_employee": False})
    assert r.status_code == 200
    r = await world.request("PUT", f"{_base(world.a)}/{victim}/password", world.a.owner_id, json={"password": "HackedPassw0rd!"})
    assert r.status_code == 403, r.text
    assert (await world.db.one("SELECT password_hash FROM users WHERE id = ?", [victim]))["password_hash"] == "x"


async def test_you_cannot_reset_the_password_of_someone_who_is_not_in_your_org(world):
    r = await world.request("PUT", f"{_base(world.a)}/{world.b.owner_id}/password", world.a.owner_id, json={"password": "HackedPassw0rd!"})
    assert r.status_code == 404


# ---------------------------------------------------------------- last owner

async def test_the_last_owner_cannot_be_demoted_or_removed(world):
    a = world.a
    r = await world.request("PUT", f"{_base(a)}/{a.owner_id}/role", a.owner_id, json={"role": "admin"})
    assert r.status_code == 409
    r = await world.request("DELETE", f"{_base(a)}/{a.owner_id}", a.owner_id)
    assert r.status_code == 409
    assert await _role_of(world, a, a.owner_id) == "owner"


async def test_an_owner_can_step_down_once_another_owner_exists(world):
    a = world.a
    await world.request("PUT", f"{_base(a)}/{a.admin_id}/role", a.owner_id, json={"role": "owner"})
    r = await world.request("PUT", f"{_base(a)}/{a.owner_id}/role", a.owner_id, json={"role": "admin"})
    assert r.status_code == 200 and await _role_of(world, a, a.owner_id) == "admin"
