"""TEST-ONLY loopback server: exposes the backend's framework-independent route table over HTTP.

It is NOT the FleetAxis backend: no Django, no DRF serializers or throttling, no database. Input typing is a
small stand-in derived from the serializer source. Use it only to compare the frontend's HTTP client and mock
adapter with the real service rules.

    python tests/contract/harness.py <port>      (0 picks a free port, which is printed)
"""

import ast
import json
import re
import sys
import threading
from datetime import UTC, date, datetime
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parents[3] / "backend"
sys.path.insert(0, str(BACKEND))

from fleet.api.routes import PUBLIC, authorize, execute, match  # noqa: E402
from fleet.core import security, seed  # noqa: E402
from fleet.core.errors import DomainError, ValidationFailed  # noqa: E402
from fleet.core.services import Context, auth  # noqa: E402
from fleet.core.store import MemoryStore  # noqa: E402

PASSWORD = "Mock-pass-2026"


def serializers():
    classes = {}
    for node in ast.parse((BACKEND / "fleet" / "api" / "serializers.py").read_text()).body:
        if not isinstance(node, ast.ClassDef):
            continue
        fields = {}
        for base in node.bases:
            fields.update(classes.get(getattr(base, "id", ""), {}))
        for item in node.body:
            if isinstance(item, ast.Assign) and isinstance(item.value, ast.Call):
                call = item.value
                kind = getattr(call.func, "id", getattr(call.func, "attr", ""))
                required = kind != "optional_text" and not any(
                    k.arg == "required" and k.value.value is False for k in call.keywords
                )
                fields[item.targets[0].id] = (kind, required)
        classes[node.name] = fields
    return classes


SERIALIZERS = serializers()


def typed(name, data, partial):
    fields = SERIALIZERS[name]
    errors = {k: ["Unknown field."] for k in data if k not in fields}
    if not partial:
        errors |= {k: ["This field is required."] for k, (_, req) in fields.items() if req and k not in data}
    out = {}
    for key, value in data.items():
        if key in errors:
            continue
        kind = fields[key][0]
        try:
            if value is None:
                out[key] = None
            elif kind == "dec":
                out[key] = Decimal(str(value))
            elif kind == "DateField":
                out[key] = date.fromisoformat(value)
            elif kind == "DateTimeField":
                out[key] = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)
            elif kind in ("IntegerField", "pk"):
                out[key] = int(value)
            elif kind == "Proof":
                out[key] = typed("Proof", value, False)
            else:
                out[key] = value
        except (ValueError, TypeError, ArithmeticError):
            errors[key] = ["Invalid value."]
    if errors:
        raise ValidationFailed("Invalid input.", errors)
    return out


def world():
    store = MemoryStore()
    original = security.hash_password
    # Cheap hashing keeps the test quick; verification reads the iteration count from the stored hash.
    auth.hash_password = lambda password, salt=None, iterations=1000: original(password, salt, iterations)
    seed.build(store, datetime.now(UTC), PASSWORD)
    return store


STORE = world()
TOKENS = security.Tokens("t" * 40)
LOCK = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body):
        raw = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def run(self):
        url = urlsplit(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        payload = self.rfile.read(length) if length else b""
        with LOCK:
            try:
                route, params = match(self.command, url.path.removeprefix("/api/v1/"))
                ctx = Context(store=STORE, now=datetime.now(UTC), actor=None, tokens=TOKENS)
                header = self.headers.get("Authorization", "")
                if route.permission != PUBLIC and header.startswith("Bearer "):
                    ctx = Context(
                        store=STORE, now=ctx.now, actor=auth.authenticate_access(ctx, header[7:]), tokens=TOKENS
                    )
                authorize(route, ctx.actor)
                data = {}
                if route.serializer:
                    data = typed(route.serializer, json.loads(payload or b"{}"), route.partial)
                self.reply(*execute(route, ctx, params, data, dict(parse_qsl(url.query))))
            except DomainError as error:
                self.reply(error.status, error.body())
            except Exception as error:  # surfaced to the test as a failure
                sys.stderr.write(f"harness: {self.command} {self.path}: {type(error).__name__}: {error}\n")
                self.reply(500, {"error": {"code": "harness_error", "message": str(error), "details": {}}})

    do_GET = do_POST = do_PATCH = run


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 0), Handler)
    print(f"PORT {server.server_address[1]}", flush=True)
    server.serve_forever()
