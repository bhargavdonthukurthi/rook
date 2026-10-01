"""Operational baseline: PII encryption, tenant export / offboarding, backups, API docs gating (ARCHITECTURE.md §11)."""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from api_world import MemoryStorage
from app import automation, backup, domain, main, pii, tenant
from app.migrations import migrate
from app.schemas import EmployeePayload, MemberPayload, OrganizationPayload
from app.settings import Settings
from fake_turso import FakeTursoClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import encrypt_employee_pii  # noqa: E402
import restore_backup  # noqa: E402

NOW = datetime(2026, 6, 1, 9, 0, tzinfo=timezone.utc)
KEY, OTHER_KEY = Fernet.generate_key().decode(), Fernet.generate_key().decode()
SECRET = {"national_id": "ID-9876543210", "passport_number": "P1234567", "date_of_birth": "1990-05-17", "salary": 123456.78}


@pytest.fixture(autouse=True)
def reset_vault():
    yield
    pii.configure(Settings(_env_file=None, pii_encryption_key=""))


def use_key(key: str = KEY, masking: bool = False) -> None:
    pii.configure(Settings(_env_file=None, pii_encryption_key=key, pii_masking=masking))


def _employee(**overrides) -> EmployeePayload:
    return EmployeePayload.model_validate({"name": "Ada Worker", "joining_date": "2026-01-01", "role": "Engineer", **SECRET, **overrides})


async def _org(db, user_id: int = 7) -> int:
    await db.execute("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')", [user_id, f"user{user_id}"])
    org = await domain.create_organization(db, {"id": user_id, "is_super_admin": 0}, OrganizationPayload.model_validate({"name": f"Org{user_id}"}))
    return org["id"]


async def _raw(db, employee_id: int) -> dict:
    return await db.one("SELECT * FROM employees WHERE id = ?", [employee_id])


# ================================================================ PII vault

def test_the_vault_round_trips_and_is_off_without_a_key():
    use_key()
    vault = pii.vault()
    token = vault.seal(SECRET)
    assert SECRET["national_id"] not in token and vault.open(token) == {k: SECRET[k] for k in pii.PII_FIELDS}
    assert not pii.PiiVault(Settings(_env_file=None, pii_encryption_key="")).enabled


def test_a_token_cannot_be_opened_with_a_different_key():
    use_key()
    token = pii.vault().seal(SECRET)
    use_key(OTHER_KEY)
    with pytest.raises(pii.PiiUnavailable):
        pii.vault().open(token)


def test_rotation_keeps_old_tokens_readable_until_they_are_resealed():
    use_key(OTHER_KEY)
    old = pii.vault().seal(SECRET)
    use_key(f"{KEY},{OTHER_KEY}")
    vault = pii.vault()
    assert vault.open(old)["national_id"] == SECRET["national_id"]
    assert not vault.is_current(old) and vault.is_current(vault.seal(SECRET))


@pytest.mark.parametrize("value,expected", [("ID-9876543210", "•••••••••3210"), ("1234", "••••1234"), ("", ""), (None, "")])
def test_masking_shows_only_the_last_four(value, expected):
    assert pii.mask_text(value) == expected


# ================================================================ PII in the domain layer

async def test_with_a_key_the_database_holds_no_plaintext_pii(db):
    use_key()
    org_id = await _org(db)
    saved = await domain.save_employee(db, org_id, _employee())
    assert saved["national_id"] == SECRET["national_id"] and saved["salary"] == SECRET["salary"] and "pii_enc" not in saved
    raw = await _raw(db, saved["id"])
    assert raw["pii_enc"] and raw["national_id"] == "" and raw["passport_number"] == "" and raw["salary"] is None and raw["date_of_birth"] is None
    dump = json.dumps(await db.query("SELECT * FROM employees"))
    for secret in ("ID-9876543210", "P1234567", "1990-05-17", "123456.78"):
        assert secret not in dump


async def test_without_a_key_nothing_changes(db):
    org_id = await _org(db)
    saved = await domain.save_employee(db, org_id, _employee())
    raw = await _raw(db, saved["id"])
    assert raw["pii_enc"] is None and raw["national_id"] == SECRET["national_id"] and raw["salary"] == SECRET["salary"]


async def test_listing_decrypts_and_flags_what_cannot_be_read(db):
    use_key()
    org_id = await _org(db)
    await domain.save_employee(db, org_id, _employee())
    assert (await domain.list_employees(db, org_id))[0]["national_id"] == SECRET["national_id"]
    use_key(OTHER_KEY)
    (row,) = await domain.list_employees(db, org_id)
    assert row["pii_unavailable"] is True and row["national_id"] == "" and row["salary"] is None and "pii_enc" not in row


async def test_saving_over_an_unreadable_record_fails_instead_of_destroying_it(db):
    use_key()
    org_id = await _org(db)
    saved = await domain.save_employee(db, org_id, _employee())
    token = (await _raw(db, saved["id"]))["pii_enc"]
    use_key(OTHER_KEY)
    with pytest.raises(Exception) as exc:
        await domain.save_employee(db, org_id, _employee(name="Renamed"), saved["id"])
    assert getattr(exc.value, "status_code", None) == 503
    assert (await _raw(db, saved["id"]))["pii_enc"] == token


async def test_an_update_that_omits_or_echoes_masked_pii_keeps_the_stored_values(db):
    use_key(masking=True)
    org_id = await _org(db)
    saved = await domain.save_employee(db, org_id, _employee())
    assert saved["national_id"].endswith("3210") and saved["national_id"] != SECRET["national_id"] and saved["salary"] is None
    partial = EmployeePayload.model_validate({"name": "Ada W.", "joining_date": "2026-01-01", "national_id": saved["national_id"]})
    await domain.save_employee(db, org_id, partial, saved["id"])
    revealed = await domain.get_employee_pii(db, org_id, saved["id"])
    assert revealed["name"] == "Ada W." and {k: revealed[k] for k in pii.PII_FIELDS} == {k: SECRET[k] for k in pii.PII_FIELDS}


async def test_an_update_can_change_a_pii_field_when_the_client_sends_it(db):
    use_key()
    org_id = await _org(db)
    saved = await domain.save_employee(db, org_id, _employee())
    await domain.save_employee(db, org_id, _employee(salary=200000, national_id="NEW-ID-55"), saved["id"])
    revealed = await domain.get_employee_pii(db, org_id, saved["id"])
    assert revealed["salary"] == 200000 and revealed["national_id"] == "NEW-ID-55" and revealed["passport_number"] == SECRET["passport_number"]


async def test_revealing_pii_is_audited(db):
    use_key(masking=True)
    org_id = await _org(db)
    saved = await domain.save_employee(db, org_id, _employee())
    await domain.get_employee_pii(db, org_id, saved["id"])
    (event,) = await db.query("SELECT * FROM events WHERE event_type = 'employee.pii_viewed'")
    assert event["entity_id"] == saved["id"] and event["org_id"] == org_id
    assert "ID-9876543210" not in event["payload_json"]


async def test_an_hr_employee_created_with_a_member_gets_a_sealed_salary(db):
    use_key()
    org_id = await _org(db)
    await domain.add_member(db, org_id, "owner", 7, MemberPayload.model_validate(
        {"display_name": "New Hire", "email": "hire@example.com", "role": "member", "create_hr_employee": True, "salary": 50000}))
    raw = await db.one("SELECT * FROM employees WHERE org_id = ?", [org_id])
    assert raw["salary"] is None and pii.vault().open(raw["pii_enc"])["salary"] == 50000


async def test_the_sealing_script_seals_rotates_and_reports(db):
    org_id = await _org(db)
    plain = await domain.save_employee(db, org_id, _employee())                 # saved before any key existed
    use_key(OTHER_KEY)
    sealed_old = await domain.save_employee(db, org_id, _employee(name="Old Key"))
    use_key(f"{KEY},{OTHER_KEY}")
    vault = pii.vault()
    assert await encrypt_employee_pii.seal_all(db, vault, apply=False) == {"sealed": 1, "rotated": 1, "current": 0, "unreadable": 0}
    assert (await _raw(db, plain["id"]))["national_id"] == SECRET["national_id"]           # a dry run changes nothing
    await encrypt_employee_pii.seal_all(db, vault, apply=True)
    assert await encrypt_employee_pii.seal_all(db, vault, apply=False) == {"sealed": 0, "rotated": 0, "current": 2, "unreadable": 0}
    use_key(KEY)                                                                           # the old key is no longer needed
    assert (await domain.get_employee_pii(db, org_id, sealed_old["id"]))["national_id"] == SECRET["national_id"]
    assert (await _raw(db, plain["id"]))["national_id"] == ""


async def test_the_sealing_script_counts_tokens_it_cannot_read(db):
    use_key()
    org_id = await _org(db)
    await domain.save_employee(db, org_id, _employee())
    use_key(OTHER_KEY)
    assert (await encrypt_employee_pii.seal_all(db, pii.vault(), apply=True))["unreadable"] == 1


async def test_employee_routes_follow_the_masking_setting(world):
    base = f"/api/v1/organizations/{world.a.org_id}/employees"
    use_key(masking=True)
    created = (await world.request("POST", base, world.a.member_id, json={"name": "Via API", "joining_date": "2026-01-01", **SECRET})).json()
    listed = {e["id"]: e for e in (await world.request("GET", base, world.a.viewer_id)).json()}[created["id"]]
    assert listed["pii_masked"] is True and listed["salary"] is None and SECRET["national_id"] not in json.dumps(listed)
    assert (await world.request("GET", f"{base}/{created['id']}/pii", world.a.member_id)).status_code == 403
    revealed = (await world.request("GET", f"{base}/{created['id']}/pii", world.a.admin_id)).json()
    assert revealed["national_id"] == SECRET["national_id"] and revealed["salary"] == SECRET["salary"] and "pii_masked" not in revealed


# ================================================================ tenant export

async def test_the_export_holds_the_orgs_data_decrypted_and_no_secrets(world):
    use_key()
    base = f"/api/v1/organizations/{world.a.org_id}"
    await world.request("POST", base + "/employees", world.a.owner_id, json={"name": "Exported", "joining_date": "2026-01-01", **SECRET})
    response = await world.request("GET", base + "/export", world.a.owner_id)
    assert response.status_code == 200 and "attachment" in response.headers["content-disposition"]
    body = response.json()
    assert body["format"] == "rook-org-export-v1" and body["organization"]["id"] == world.a.org_id
    assert {e["name"] for e in body["employees"]} >= {"Exported"}
    exported = next(e for e in body["employees"] if e["name"] == "Exported")
    assert exported["national_id"] == SECRET["national_id"] and "pii_enc" not in exported
    for table in ("clients", "projects", "documents", "invoice_payments", "letters", "tax_rates", "project_milestones", "project_expenses", "members", "events"):
        assert body[table], table
    text = response.text
    assert "key_hash" not in text and "password_hash" not in text and world.a.api_key not in text
    assert "Org B" not in text and "B Client" not in text                                        # nothing from the other org
    assert all("bytes" not in a and "content_base64" not in a for a in body["attachments"])
    assert body["row_counts"]["clients"] == len(body["clients"])


async def test_the_export_can_include_attachment_content(world):
    base = f"/api/v1/organizations/{world.a.org_id}/export"
    body = (await world.request("GET", base + "?include_files=true", world.a.owner_id)).json()
    assert body["attachments"][0]["content_base64"] == "YWJj"


async def test_only_owners_export_and_every_export_is_audited(world):
    url = f"/api/v1/organizations/{world.a.org_id}/export"
    assert (await world.request("GET", url, world.a.admin_id)).status_code == 403
    assert (await world.request_with_key("GET", url, world.a.api_key)).status_code == 403
    await world.request("GET", url, world.a.owner_id)
    assert len(await world.db.query("SELECT 1 FROM events WHERE event_type = 'org.exported'")) == 1


# ================================================================ offboarding

def _delete_url(world) -> str:
    return f"/api/v1/organizations/{world.a.org_id}?confirm={world.a.slug}"


async def test_deleting_needs_the_slug_and_the_owner(world):
    base = f"/api/v1/organizations/{world.a.org_id}"
    assert (await world.request("DELETE", base, world.a.owner_id)).status_code == 422
    assert (await world.request("DELETE", base + "?confirm=wrong", world.a.owner_id)).status_code == 422
    assert (await world.request("DELETE", _delete_url(world), world.a.admin_id)).status_code == 403
    assert (await world.request_with_key("DELETE", _delete_url(world), world.a.api_key)).status_code == 403
    assert (await world.db.one("SELECT status FROM orgs WHERE id = ?", [world.a.org_id]))["status"] == "active"


async def test_a_deleted_org_disappears_at_once_but_keeps_its_rows(world):
    response = await world.request("DELETE", _delete_url(world), world.a.owner_id)
    assert response.status_code == 200 and response.json()["status"] == "pending_deletion" and response.json()["purge_after"]
    for user in (world.a.owner_id, world.a.admin_id, world.a.viewer_id):
        assert (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/clients", user)).status_code == 404
    assert (await world.request_with_key("GET", f"/api/v1/organizations/{world.a.org_id}/clients", world.a.api_key)).status_code in (401, 404)
    listed = (await world.request("GET", "/api/v1/organizations", world.a.owner_id)).json()
    assert world.a.org_id not in [o["id"] for o in listed]
    assert (await world.db.one("SELECT COUNT(*) AS n FROM clients WHERE org_id = ?", [world.a.org_id]))["n"] == 1
    assert (await world.db.one("SELECT revoked_at FROM api_keys WHERE org_id = ?", [world.a.org_id]))["revoked_at"]
    assert (await world.db.one("SELECT status FROM orgs WHERE id = ?", [world.b.org_id]))["status"] == "active"


async def test_an_owner_can_restore_within_the_grace_period_but_keys_stay_revoked(world):
    await world.request("DELETE", _delete_url(world), world.a.owner_id)
    pending = (await world.request("GET", "/api/v1/deleted-organizations", world.a.owner_id)).json()
    assert [o["id"] for o in pending] == [world.a.org_id] and pending[0]["purge_after"]
    assert (await world.request("GET", "/api/v1/deleted-organizations", world.a.admin_id)).json() == []
    restore = f"/api/v1/deleted-organizations/{world.a.org_id}/restore"
    assert (await world.request("POST", restore, world.a.admin_id)).status_code == 404
    assert (await world.request("POST", restore, world.b.owner_id)).status_code == 404
    assert (await world.request("POST", restore, world.a.owner_id)).status_code == 200
    assert (await world.request("GET", f"/api/v1/organizations/{world.a.org_id}/clients", world.a.viewer_id)).status_code == 200
    assert (await world.request_with_key("GET", f"/api/v1/organizations/{world.a.org_id}/clients", world.a.api_key)).status_code == 401
    assert [e["event_type"] for e in await world.db.query(
        "SELECT event_type FROM events WHERE event_type LIKE 'org.deletion_%' ORDER BY id")] == ["org.deletion_requested", "org.deletion_cancelled"]


async def test_nothing_is_purged_inside_the_grace_period_or_for_active_orgs(world):
    await world.request("DELETE", _delete_url(world), world.a.owner_id)
    requested = (await world.db.one("SELECT deletion_requested_at FROM orgs WHERE id = ?", [world.a.org_id]))["deletion_requested_at"]
    requested_at = datetime.strptime(requested, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    assert await tenant.purge_expired_orgs(world.db, None, requested_at + timedelta(days=29, hours=23), 30) == 0
    assert (await world.db.one("SELECT COUNT(*) AS n FROM orgs WHERE id = ?", [world.a.org_id]))["n"] == 1
    with pytest.raises(Exception) as exc:
        await tenant.purge_org(world.db, None, world.b.org_id)                                   # active: refused
    assert getattr(exc.value, "status_code", None) == 404


async def test_the_purge_removes_the_org_and_only_the_org(world):
    org_tables = [*tenant.ORG_TABLES, "projects"]
    await world.db.execute("UPDATE documents SET storage_key = 'a/invoice.pdf' WHERE org_id = ?", [world.a.org_id])
    await world.storage.upload("a/invoice.pdf", b"%PDF")
    await world.storage.upload("b/keep.pdf", b"%PDF")
    await world.db.execute("UPDATE users SET default_org_id = ? WHERE id = ?", [world.a.org_id, world.a.owner_id])
    before_b = {t: (await world.db.one(f"SELECT COUNT(*) AS n FROM {t} WHERE org_id = ?", [world.b.org_id]))["n"] for t in org_tables}
    await world.request("DELETE", _delete_url(world), world.a.owner_id)
    later = NOW + timedelta(days=400)
    await world.db.execute("UPDATE orgs SET deletion_requested_at = '2026-01-01T00:00:00Z' WHERE id = ?", [world.a.org_id])
    assert await tenant.purge_expired_orgs(world.db, world.storage, later, 30) == 1
    for table in org_tables:
        assert (await world.db.one(f"SELECT COUNT(*) AS n FROM {table} WHERE org_id = ?", [world.a.org_id]))["n"] == 0, table
    assert (await world.db.one("SELECT COUNT(*) AS n FROM orgs WHERE id = ?", [world.a.org_id]))["n"] == 0
    assert (await world.db.one("SELECT COUNT(*) AS n FROM project_expenses e JOIN projects p ON p.id = e.project_id WHERE p.org_id = ?", [world.a.org_id]))["n"] == 0
    assert (await world.db.one("SELECT COUNT(*) AS n FROM project_milestones WHERE project_id = ?", [world.a.project_id]))["n"] == 0
    after_b = {t: (await world.db.one(f"SELECT COUNT(*) AS n FROM {t} WHERE org_id = ?", [world.b.org_id]))["n"] for t in org_tables}
    assert after_b == before_b
    assert (await world.db.one("SELECT default_org_id FROM users WHERE id = ?", [world.a.owner_id]))["default_org_id"] is None
    assert (await world.db.one("SELECT COUNT(*) AS n FROM users WHERE id = ?", [world.a.owner_id]))["n"] == 1
    assert "a/invoice.pdf" not in world.storage.objects and "b/keep.pdf" in world.storage.objects
    (event,) = await world.db.query("SELECT * FROM events WHERE event_type = 'org.purged'")
    assert event["org_id"] is None and event["entity_id"] == world.a.org_id and json.loads(event["payload_json"])["rows"]["documents"] == 3


async def test_the_worker_pass_purges_orgs_past_the_grace_period(world):
    await world.request("DELETE", _delete_url(world), world.a.owner_id)
    await world.db.execute("UPDATE orgs SET deletion_requested_at = '2026-01-01T00:00:00Z' WHERE id = ?", [world.a.org_id])
    settings = Settings(_env_file=None, jwt_secret="x" * 32, org_deletion_grace_days=30)
    summary = await automation.run_once(world.db, settings, "w", NOW, world.storage)
    assert summary["orgs_purged"] == 1 and summary.get("backup") is None


# ================================================================ backups

def _bsettings(**kw) -> Settings:
    return Settings(_env_file=None, jwt_secret="x" * 32, backup_encryption_key=KEY, **kw)


async def test_a_backup_round_trips_including_binary_columns(world):
    dump = await backup.dump_database(world.db, NOW)
    restored = backup.unseal(backup.seal(dump, KEY), KEY)
    assert restored["row_counts"] == dump["row_counts"] and restored["schema_version"] >= 16
    assert restored["tables"]["attachments"][0]["bytes"] == b"abc"
    assert not {"schema_migrations", "worker_leases", "idempotency_keys", "auth_otps", "oauth_codes"} & set(restored["tables"])
    assert {"orgs", "users", "documents", "employees", "events", "backup_runs"} <= set(restored["tables"])


def test_a_backup_is_unreadable_without_its_key():
    blob = backup.seal({"format": backup.FORMAT, "created_at": "x", "schema_version": 1, "tables": {}, "row_counts": {}}, KEY)
    with pytest.raises(Exception):
        backup.unseal(blob, OTHER_KEY)


async def test_backups_contain_no_plaintext_pii(world):
    use_key()
    await domain.save_employee(world.db, world.a.org_id, _employee())
    blob = backup.seal(await backup.dump_database(world.db, NOW), KEY)
    plain = json.dumps((await backup.dump_database(world.db, NOW))["tables"]["employees"], default=str)
    assert "ID-9876543210" not in plain and b"ID-9876543210" not in blob


async def test_running_a_backup_uploads_records_and_emits(world):
    result = await backup.run_backup(world.db, world.storage, _bsettings(), NOW)
    assert result["object_key"].startswith("backups/2026/06/") and result["object_key"] in world.storage.objects
    run = await world.db.one("SELECT * FROM backup_runs")
    assert run["status"] == "ok" and run["size_bytes"] == len(world.storage.objects[result["object_key"]][0])
    assert len(await world.db.query("SELECT 1 FROM events WHERE event_type = 'backup.completed'")) == 1
    assert backup.unseal(world.storage.objects[result["object_key"]][0], KEY)["row_counts"]["clients"] == 2


async def test_a_failed_backup_is_recorded_and_raises(world):
    class Broken(MemoryStorage):
        async def upload(self, key, content, content_type="application/octet-stream"):
            raise RuntimeError("bucket down")
    with pytest.raises(RuntimeError):
        await backup.run_backup(world.db, Broken(), _bsettings(), NOW)
    assert (await world.db.one("SELECT status, error FROM backup_runs")) == {"status": "failed", "error": "bucket down"}
    assert len(await world.db.query("SELECT 1 FROM events WHERE event_type = 'backup.failed'")) == 1


async def test_old_backups_are_pruned_after_the_retention_period(world):
    settings = _bsettings(backup_retention_days=30)
    old = await backup.run_backup(world.db, world.storage, settings, NOW)
    await world.db.execute("UPDATE backup_runs SET created_at = '2026-04-01 00:00:00'")
    fresh = await backup.run_backup(world.db, world.storage, settings, NOW + timedelta(minutes=1))
    assert fresh["pruned"] == 1
    assert old["object_key"] not in world.storage.objects and fresh["object_key"] in world.storage.objects
    assert (await world.db.one("SELECT deleted_at FROM backup_runs ORDER BY id LIMIT 1"))["deleted_at"]


async def test_backups_run_when_due_and_only_when_configured(world):
    assert await backup.backup_due(world.db, NOW, 24)
    await world.db.execute("INSERT INTO backup_runs (object_key, status, created_at) VALUES ('k', 'ok', ?)", [NOW.strftime("%Y-%m-%d %H:%M:%S")])
    assert not await backup.backup_due(world.db, NOW + timedelta(hours=23), 24)
    assert await backup.backup_due(world.db, NOW + timedelta(hours=25), 24)
    assert not backup.backup_enabled(Settings(_env_file=None, backup_encryption_key=""), world.storage)
    assert backup.backup_enabled(_bsettings(), world.storage)


async def test_the_worker_takes_a_backup_once_a_day(world):
    settings = _bsettings(backup_interval_hours=24)
    first = await automation.run_once(world.db, settings, "w", NOW, world.storage)
    assert first["backup"]["size_bytes"] > 0
    assert "backup" not in await automation.run_once(world.db, settings, "w", NOW + timedelta(hours=1), world.storage)
    assert "backup" in await automation.run_once(world.db, settings, "w", NOW + timedelta(hours=25), world.storage)
    no_key = await automation.run_once(world.db, Settings(_env_file=None, jwt_secret="x" * 32), "w", NOW + timedelta(days=9), world.storage)
    assert "backup" not in no_key and "backup_error" not in no_key


async def test_a_restore_drill_reproduces_every_row(world):
    dump = backup.unseal(backup.seal(await backup.dump_database(world.db, NOW), KEY), KEY)
    scratch = FakeTursoClient()
    await migrate(scratch)
    restored = await backup.restore_backup(scratch, dump)
    assert await backup.verify_restore(scratch, dump) == {}
    assert sum(restored.values()) == sum(dump["row_counts"].values())
    assert (await scratch.one("SELECT bytes FROM attachments LIMIT 1"))["bytes"] == b"abc"
    assert (await scratch.one("SELECT name FROM clients WHERE id = ?", [world.a.client_id]))["name"] == "A Client"
    await scratch.close()


async def test_a_restore_refuses_a_database_that_already_has_data(world):
    dump = await backup.dump_database(world.db, NOW)
    with pytest.raises(ValueError, match="not empty"):
        await backup.restore_backup(world.db, dump)


async def test_the_drill_detects_a_missing_row(world):
    dump = await backup.dump_database(world.db, NOW)
    scratch = FakeTursoClient()
    await migrate(scratch)
    await backup.restore_backup(scratch, dump)
    await scratch.execute("DELETE FROM clients WHERE id = ?", [world.a.client_id])
    assert await backup.verify_restore(scratch, dump) == {"clients": (2, 1)}
    await scratch.close()


@pytest.mark.parametrize("a,b,same", [
    ("libsql://prod-db.turso.io", "https://prod-db.turso.io/", True), ("libsql://prod-db.turso.io", "libsql://scratch.turso.io", False), ("", "", False)])
def test_the_restore_script_refuses_the_production_database(a, b, same):
    assert restore_backup.same_database(a, b) is same


# ================================================================ API docs

@pytest.mark.parametrize("environment,override,expected", [
    ("production", None, False), ("staging", None, False), ("development", None, True), ("test", None, True),
    ("production", True, True), ("development", False, False)])
def test_api_docs_are_served_only_where_intended(monkeypatch, environment, override, expected):
    monkeypatch.setattr(main, "get_settings", lambda: Settings(_env_file=None, environment=environment, enable_api_docs=override))
    assert main._docs_enabled() is expected


def test_the_schema_is_still_available_to_the_agent_tools_endpoint():
    assert "paths" in main.app.openapi()


# ================================================================ stored files are cleaned up

from app.storage import key_from_url  # noqa: E402


@pytest.mark.parametrize("url,expected", [
    ("https://bucket.test/p/1/branding-logo/logo_ab12.png", "1/branding-logo/logo_ab12.png"),
    ("https://bucket.test/p/1/a%20b/file.pdf", "1/a b/file.pdf"),
    ("https://elsewhere.test/logo.png", None), ("", None), (None, None), ("https://bucket.test/p/", None),
])
def test_a_stored_url_maps_back_to_its_object_key(url, expected):
    assert key_from_url("https://bucket.test/p/", url) == expected


async def _upload_logo(world, filename="logo.png"):
    url = f"/api/v1/organizations/{world.a.org_id}/branding/logo"
    return await world.request("POST", url, world.a.admin_id, files={"file": (filename, b"\x89PNG data", "image/png")})


async def test_replacing_a_branding_image_removes_the_old_object(world):
    await _upload_logo(world)
    first_key = world.storage.key_from_url((await world.db.one("SELECT logo_url FROM orgs WHERE id = ?", [world.a.org_id]))["logo_url"])
    assert first_key in world.storage.objects
    await _upload_logo(world)
    second_key = world.storage.key_from_url((await world.db.one("SELECT logo_url FROM orgs WHERE id = ?", [world.a.org_id]))["logo_url"])
    assert second_key != first_key and second_key in world.storage.objects and first_key not in world.storage.objects


async def test_an_external_logo_link_is_never_touched_when_replaced(world):
    await world.db.execute("UPDATE orgs SET logo_url = 'https://elsewhere.test/logo.png' WHERE id = ?", [world.a.org_id])
    await world.storage.upload("unrelated/keep.png", b"x")
    assert (await _upload_logo(world)).status_code == 200
    assert "unrelated/keep.png" in world.storage.objects


async def test_re_uploading_an_invoice_pdf_removes_the_previous_file(world):
    url = f"/api/v1/organizations/{world.a.org_id}/documents/{world.a.invoice_id}/pdf"
    pdf = {"file": ("d.pdf", b"%PDF-1.4 x", "application/pdf")}
    await world.request("POST", url, world.a.member_id, files=pdf)
    first = (await world.db.one("SELECT storage_key FROM documents WHERE id = ?", [world.a.invoice_id]))["storage_key"]
    await world.request("POST", url, world.a.member_id, files=pdf)
    second = (await world.db.one("SELECT storage_key FROM documents WHERE id = ?", [world.a.invoice_id]))["storage_key"]
    assert first != second and second in world.storage.objects and first not in world.storage.objects


async def test_the_purge_also_removes_branding_images_and_employee_files(world):
    await _upload_logo(world)
    logo_key = world.storage.key_from_url((await world.db.one("SELECT logo_url FROM orgs WHERE id = ?", [world.a.org_id]))["logo_url"])
    await world.storage.upload("a/attachment.pdf", b"x")
    await world.db.execute("UPDATE attachments SET storage_key = 'a/attachment.pdf' WHERE org_id = ?", [world.a.org_id])
    await world.storage.upload("b/other-org.png", b"x")
    await world.request("DELETE", _delete_url(world), world.a.owner_id)
    await world.db.execute("UPDATE orgs SET deletion_requested_at = '2026-01-01T00:00:00Z' WHERE id = ?", [world.a.org_id])
    await tenant.purge_expired_orgs(world.db, world.storage, NOW + timedelta(days=400), 30)
    assert logo_key not in world.storage.objects and "a/attachment.pdf" not in world.storage.objects
    assert "b/other-org.png" in world.storage.objects
