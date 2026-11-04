from app.migrations import CURRENT_SCHEMA, RETAIL_MODULE_IDS, migrate
from fake_turso import FakeTursoClient
import pytest_asyncio
import pytest


@pytest_asyncio.fixture
async def pre_existing_org_db():
    """A FakeTursoClient seeded with just the version-1 schema (which the
    migrations.py comments describe as "the current Flutter-owned schema" --
    i.e. what existed before this backend/migration system did at all) and
    one pre-existing org, with none of the later migrations applied yet.
    Running the real, unmodified migrate() against this is a faithful
    simulation of "an org that predates business_type/plan_id/meta_json",
    without needing to fork or partially reimplement the migration chain."""
    client = FakeTursoClient()
    for statement in CURRENT_SCHEMA:
        await client.execute(statement)
    await client.execute(
        "INSERT INTO users (id, username, password_hash) VALUES (1, 'owner', 'x')")
    await client.execute(
        "INSERT INTO orgs (id, slug, name, currency) VALUES (1, 'acme', 'Acme', '₹')")
    yield client
    await client.close()


async def test_migration_9_backfills_existing_org_to_custom(pre_existing_org_db):
    await migrate(pre_existing_org_db)
    org = await pre_existing_org_db.one("SELECT business_type, plan_id, meta_json FROM orgs WHERE id = 1")
    assert org["business_type"] == "custom"
    assert org["plan_id"] == "trial"
    assert org["meta_json"] == "{}"


async def test_migration_9_does_not_touch_org_modules(pre_existing_org_db):
    # Migration 6 (which also runs here, since this org predates it too)
    # backfills org_modules for every existing org -- confirm migration 9
    # doesn't re-touch or duplicate those rows afterward.
    await migrate(pre_existing_org_db)
    rows = await pre_existing_org_db.query(
        "SELECT module_id, enabled FROM org_modules WHERE org_id = 1 ORDER BY module_id")
    assert len(rows) == 15  # one per CURRENT_MODULE_IDS: 10 from migration 6's backfill, 4 retail from migration 29, sales from migration 33
    enabled = {row["module_id"]: row["enabled"] for row in rows}
    # An org that existed before the retail modules keeps everything it had, and the new modules start OFF.
    assert all(enabled[m] == 1 for m in enabled if m not in RETAIL_MODULE_IDS)
    assert all(enabled[m] == 0 for m in RETAIL_MODULE_IDS)


async def test_migrate_is_idempotent_on_an_already_current_db(db):
    # `db` fixture is already fully migrated (conftest.py). Calling migrate()
    # again must be a no-op, not an error or a duplicate schema_migrations row.
    await migrate(db)
    versions = await db.query("SELECT version FROM schema_migrations WHERE version = 9")
    assert len(versions) == 1


async def test_fresh_org_gets_correct_defaults_end_to_end(db):
    # A brand-new database (already fully migrated via the `db` fixture) --
    # confirms migration 9's ADD COLUMN defaults apply correctly on the
    # "new signup" path too, not just the backfill path above.
    await db.execute("INSERT INTO orgs (slug, name) VALUES ('new-co', 'New Co')")
    org = await db.one("SELECT business_type, plan_id, meta_json FROM orgs WHERE slug = 'new-co'")
    assert org["business_type"] == "custom"
    assert org["plan_id"] == "trial"
    assert org["meta_json"] == "{}"


async def test_migrate_tolerates_a_column_that_already_exists(pre_existing_org_db):
    # ADD COLUMN has no IF NOT EXISTS; a column added out-of-band must not abort the migration.
    await pre_existing_org_db.execute("ALTER TABLE orgs ADD COLUMN stamp_url TEXT NOT NULL DEFAULT ''")
    await migrate(pre_existing_org_db)
    versions = await pre_existing_org_db.query("SELECT version FROM schema_migrations WHERE version = 3")
    assert len(versions) == 1


async def test_migrate_propagates_a_non_duplicate_alter_failure(pre_existing_org_db):
    real_execute = pre_existing_org_db.execute

    async def flaky(sql, args=()):
        if sql.startswith("ALTER TABLE orgs ADD COLUMN stamp_url"):
            raise RuntimeError("Turso HTTP 500: transient failure")
        return await real_execute(sql, args)

    pre_existing_org_db.execute = flaky
    with pytest.raises(RuntimeError, match="transient failure"):
        await migrate(pre_existing_org_db)
    # The failed migration must not be recorded as applied, so it retries on next start.
    applied = await pre_existing_org_db.query("SELECT version FROM schema_migrations WHERE version = 3")
    assert applied == []


async def test_migration_33_gives_existing_orgs_the_sales_module_switched_off_and_is_idempotent(db):
    # An org that predates the sales module: it has every other module on, and no `sales` row yet.
    await db.execute("INSERT INTO orgs (id, slug, name) VALUES (901, 'old-shop', 'Old Shop')")
    await db.batch([("INSERT INTO org_modules (org_id, module_id, enabled) VALUES (901, ?, 1)", [m])
                    for m in ("dashboard", "clients", "customer_accounts")])
    await db.execute("DELETE FROM schema_migrations WHERE version = 33")
    await migrate(db)
    rows = {r["module_id"]: r["enabled"] for r in await db.query("SELECT module_id, enabled FROM org_modules WHERE org_id = 901")}
    assert rows == {"dashboard": 1, "clients": 1, "customer_accounts": 1, "sales": 0}
    assert len(await db.query("SELECT version FROM schema_migrations WHERE version = 33")) == 1
    await db.execute("UPDATE org_modules SET enabled = 1 WHERE org_id = 901 AND module_id = 'sales'")
    await db.execute("DELETE FROM schema_migrations WHERE version = 33")
    await migrate(db)                       # re-running keeps an owner's choice (INSERT OR IGNORE)
    assert (await db.one("SELECT enabled FROM org_modules WHERE org_id = 901 AND module_id = 'sales'"))["enabled"] == 1
