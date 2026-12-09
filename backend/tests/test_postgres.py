"""Runs sql/schema.sql and the seed against a real, throw-away PostgreSQL cluster.

Needs the PostgreSQL server binaries; skipped otherwise. This tests the SQL, not the Django ORM layer.
"""

import ast
import os
import pwd
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from conftest import NOW

from fleet.core.seed import build
from fleet.core.store import TABLES, MemoryStore
from tools.export_seed_sql import to_sql

ROOT = Path(__file__).resolve().parents[1]
BINARIES = sorted(Path("/usr/lib/postgresql").glob("*/bin"))
INITDB = shutil.which("initdb") or (str(BINARIES[-1] / "initdb") if BINARIES else None)
pytestmark = pytest.mark.skipif(INITDB is None or os.name == "nt", reason="PostgreSQL server binaries not found")


class Cluster:
    def __init__(self):
        self.bin = Path(INITDB).parent
        self.dir = Path(tempfile.mkdtemp(prefix="fx-pg-"))
        self.prefix = []
        if os.geteuid() == 0:
            account = pwd.getpwnam("postgres")
            os.chown(self.dir, account.pw_uid, account.pw_gid)
            self.prefix = ["runuser", "-u", "postgres", "--"]
        self.run("initdb", "-D", str(self.dir / "data"), "-A", "trust", "-U", "postgres")
        self.run(
            "pg_ctl",
            "-D",
            str(self.dir / "data"),
            "-l",
            str(self.dir / "log"),
            "-w",
            "-o",
            f"-k {self.dir} -c listen_addresses=''",
            "start",
        )

    def run(self, program, *args):
        subprocess.run([*self.prefix, str(self.bin / program), *args], check=True, capture_output=True, cwd="/")

    def sql(self, statement):
        return subprocess.run(
            [
                *self.prefix,
                str(self.bin / "psql"),
                "-h",
                str(self.dir),
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-v",
                "ON_ERROR_STOP=1",
                "-qtA",
            ],
            input=statement,
            text=True,
            capture_output=True,
            cwd="/",
        )

    def stop(self):
        self.run("pg_ctl", "-D", str(self.dir / "data"), "-m", "immediate", "stop")
        shutil.rmtree(self.dir, ignore_errors=True)


@pytest.fixture(scope="module")
def database():
    cluster = Cluster()
    try:
        store = MemoryStore()
        build(store, NOW, "Seed-pass-2026")
        for script in ((ROOT / "sql" / "schema.sql").read_text(), to_sql(store)):
            result = cluster.sql(script)
            assert result.returncode == 0, result.stderr
        yield cluster, store
    finally:
        cluster.stop()


def test_seed_row_counts_match(database):
    cluster, store = database
    for table in TABLES:
        assert int(cluster.sql(f"SELECT count(*) FROM {table};").stdout) == len(store.tables[table]), table


def trip_copy(source, reference, status):
    """SQL that clones a trip row under a new reference and status."""
    columns = (
        "origin, destination, planned_start, planned_end, planned_distance_km, vehicle_id, driver_id, "
        "created_by_id, created_at"
    )
    return (
        f"INSERT INTO trips (reference, status, {columns}) "
        f"SELECT '{reference}', '{status}', {columns} FROM trips WHERE reference = '{source}';"
    )


@pytest.mark.parametrize(
    "statement,constraint",
    [
        (trip_copy("TRP-0103", "X-1", "scheduled"), "_window_excl"),
        (
            "UPDATE trips SET vehicle_id = (SELECT vehicle_id FROM trips WHERE reference = 'TRP-0101'), "
            "status = 'dispatched', planned_start = planned_start + interval '90 days', "
            "planned_end = planned_end + interval '90 days' WHERE reference = 'TRP-0105';",
            "trips_active_vehicle_uq",
        ),
        ("UPDATE vehicles SET registration_number = 'FX-VAN-101' WHERE id = 2;", "registration_number"),
        ("UPDATE users SET email = 'ADMIN@example.test' WHERE id = 2;", "users_email_uq"),
        ("UPDATE vehicles SET capacity_kg = 0 WHERE id = 1;", "capacity_kg_check"),
        ("UPDATE trips SET planned_end = planned_start WHERE id = 1;", "trips_"),
        ("UPDATE deliveries SET delivered_quantity = quantity + 1 WHERE id = 1;", "deliveries_"),
        ("UPDATE fuel_records SET vehicle_id = 9999 WHERE id = 1;", "foreign key"),
        ("DELETE FROM vehicles WHERE id = 1;", "foreign key"),
        (
            "INSERT INTO alerts (kind, severity, entity_type, entity_id, message, dedup_key, status, created_at) "
            "SELECT kind, severity, entity_type, entity_id, message, dedup_key, 'active', created_at FROM alerts "
            "LIMIT 1;",
            "alerts_open_dedup_uq",
        ),
    ],
)
def test_constraints_reject_bad_data(database, statement, constraint):
    result = database[0].sql(f"BEGIN; {statement} ROLLBACK;")
    assert result.returncode != 0 and constraint in result.stderr, result.stderr


def test_back_to_back_windows_and_drafts_are_allowed(database):
    result = database[0].sql(
        "BEGIN; "
        + trip_copy("TRP-0103", "X-2", "draft")
        + "UPDATE trips SET planned_start = planned_end, planned_end = planned_end + interval '1 hour' "
        "WHERE reference = 'X-2'; UPDATE trips SET status = 'scheduled' WHERE reference = 'X-2'; ROLLBACK;"
    )
    assert result.returncode == 0, result.stderr


def orm_columns():
    """Column names implied by fleet/models.py, read without importing Django."""
    tables = {}
    for node in ast.parse((ROOT / "fleet" / "models.py").read_text()).body:
        if not isinstance(node, ast.ClassDef):
            continue
        columns, table = {"id"}, None
        for item in node.body:
            if isinstance(item, ast.Assign):
                call = item.value
                name = item.targets[0].id
                columns.add(f"{name}_id" if getattr(call.func, "id", "") == "fk" else name)
            elif isinstance(item, ast.ClassDef):
                table = next(a.value.value for a in item.body if a.targets[0].id == "db_table")
        tables[table] = columns
    return tables


def test_orm_mapping_matches_real_columns(database):
    mapped = orm_columns()
    assert set(mapped) == set(TABLES)
    for table, columns in mapped.items():
        actual = database[0].sql(f"SELECT column_name FROM information_schema.columns WHERE table_name = '{table}';")
        assert set(actual.stdout.split()) == columns, table
