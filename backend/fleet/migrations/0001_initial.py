from pathlib import Path

from django.db import migrations

SQL = (Path(__file__).resolve().parents[2] / "sql" / "schema.sql").read_text(encoding="utf-8")
TABLES = (
    "alerts, incident_actions, incidents, trip_expenses, fuel_records, defects, work_orders, "
    "maintenance_schedules, delivery_events, delivery_proofs, deliveries, trip_events, trips, drivers, "
    "vehicle_status_history, vehicles, refresh_tokens, users"
)


class Migration(migrations.Migration):
    initial = True
    dependencies = []
    operations = [migrations.RunSQL(SQL, f"DROP TABLE IF EXISTS {TABLES} CASCADE;")]
