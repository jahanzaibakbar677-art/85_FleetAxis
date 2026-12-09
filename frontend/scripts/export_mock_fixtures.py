"""Regenerates src/api/mock/fixtures.json from the backend's synthetic seed (read-only use of the backend).

Run from frontend/:  python scripts/export_mock_fixtures.py
Needs only Python and PyJWT; Django is not imported.
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent / "backend"))

from fleet.api.present import present  # noqa: E402
from fleet.core import seed  # noqa: E402
from fleet.core.store import TABLES, MemoryStore  # noqa: E402

NOW = datetime(2026, 12, 4, 9, 0, tzinfo=UTC)

store = MemoryStore()
seed.build(store, NOW, "Mock-pass-2026")
tables = {n: present(store.select(n)) for n in TABLES if n != "refresh_tokens"}
out = {"generated_at": "2026-12-04T09:00:00Z", "tables": tables, "sequences": store.sequences}
target = ROOT / "src" / "api" / "mock" / "fixtures.json"
target.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
print(target.name, {n: len(r) for n, r in tables.items()})
