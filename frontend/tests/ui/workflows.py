"""Browser workflows (Playwright, headless Chromium).

    python tests/ui/workflows.py mock      # dist-mock/ opened from file://  (MOCK adapter)
    python tests/ui/workflows.py harness   # dist/ real-API build -> serve.mjs proxy -> test-only contract harness
    python tests/ui/workflows.py offline   # dist/ real-API build with no backend listening

None of these runs Django, DRF or a database. Build first with `npm run build`.
"""

import re
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PASSWORD = "Mock-pass-2026"
MODE = sys.argv[1] if len(sys.argv) > 1 else "mock"
SHOTS = Path(sys.argv[2]) if len(sys.argv) > 2 else None
results = []


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_servers():
    import os

    processes = []
    backend = free_port()
    if MODE == "harness":
        h = subprocess.Popen(
            [sys.executable, str(ROOT / "tests/contract/harness.py"), str(backend)], stdout=subprocess.PIPE, text=True
        )
        assert h.stdout.readline().startswith("PORT")
        processes.append(h)
    port = free_port()
    env = {**os.environ, "FLEETAXIS_API": f"http://127.0.0.1:{backend}"}
    s = subprocess.Popen(
        ["node", str(ROOT / "scripts/serve.mjs"), "dist", str(port)], stdout=subprocess.PIPE, text=True, env=env
    )
    s.stdout.readline()
    processes.append(s)
    return f"http://127.0.0.1:{port}/index.html", processes


def check(name, fn):
    try:
        fn()
        results.append((name, None))
        print(f"PASS  {name}", flush=True)
    except Exception as error:  # report every workflow, then fail at the end
        results.append((name, error))
        print(f"FAIL  {name}: {str(error)[:600]}", flush=True)


class App:
    def __init__(self, page, base):
        self.page, self.base = page, base

    def go(self, route):
        self.page.evaluate("h => { location.hash = h }", f"#/{route}")

    def login(self, who, password=PASSWORD):
        page = self.page
        if page.get_by_role("button", name="Sign out", exact=True).count():
            page.get_by_role("button", name="Sign out", exact=True).click()
        page.locator("input[name=email]").fill(f"{who}@example.test")
        page.locator("input[name=password]").fill(password)
        page.get_by_role("button", name="Sign in", exact=True).click()
        expect(page.locator(".shell")).to_be_visible()
        self.go("")

    def button(self, name):
        return self.page.locator("main").get_by_role("button", name=name, exact=True).first

    def open(self, name):
        self.button(name).click()
        dialog = self.page.locator("dialog[open]").last
        expect(dialog).to_be_visible()
        return dialog

    def fill(self, dialog, **values):
        for key, value in values.items():
            field = dialog.locator(f"[name={key}]")
            if field.evaluate("e => e.tagName") == "SELECT":
                if isinstance(value, re.Pattern):
                    expect(field.locator("option").filter(has_text=value).first).to_be_attached()
                    value = field.locator("option").filter(has_text=value).first.get_attribute("value")
                else:
                    expect(field.locator(f"option[value='{value}']")).to_be_attached()
                field.select_option(value)
            else:
                field.fill(value)

    def submit(self, dialog):
        dialog.locator("button[type=submit]").click()
        try:
            expect(dialog).to_be_hidden(timeout=5000)
        except AssertionError:
            raise AssertionError("dialog stayed open: " + dialog.inner_text()[-500:]) from None

    def confirm(self, name):
        dialog = self.open(name)
        dialog.get_by_role("button", name="Confirm").click()
        expect(dialog).to_be_hidden()

    def sees(self, text):
        expect(self.page.locator("main").get_by_text(text).first).to_be_visible()

    def badge(self, text):
        expect(self.page.locator("main .facts .badge", has_text=text).first).to_be_visible()


def workflows(app, base):
    page = app.page
    stamp = str(int(time.time()))[-6:]

    def sign_in():
        page.goto(base)
        page.locator("input[name=email]").fill("admin@example.test")
        page.locator("input[name=password]").fill("wrong-password-1")
        page.get_by_role("button", name="Sign in", exact=True).click()
        expect(page.get_by_role("alert")).to_contain_text("incorrect")
        app.login("admin")
        app.sees("Operations dashboard")
        page.reload()
        app.sees("Operations dashboard")

    def register():
        page.get_by_role("button", name="Sign out", exact=True).click()
        page.get_by_role("button", name="Request a driver account").click()
        for k, v in {"full_name": "New Person", "email": f"new{stamp}@example.test", "password": "Long-enough-1"}.items():
            page.locator(f"input[name={k}]").fill(v)
        page.get_by_role("button", name="Send request").click()
        expect(page.get_by_role("status")).to_contain_text("administrator must activate")

    def vehicles():
        app.login("fleet")
        app.go("vehicles")
        dialog = app.open("Add vehicle")
        dialog.locator("button[type=submit]").click()
        expect(dialog.locator(".field-error").first).to_have_text("Required.")
        app.fill(dialog, registration_number=f"UI-{stamp}", vehicle_type="van", make="Test", model="One", year="2024",
                 capacity_kg="900.00", odometer_km="100.0", acquisition_date="2025-01-15", acquisition_cost="1000.00")
        app.submit(dialog)
        app.sees(f"UI-{stamp}")
        dialog = app.open("Change status")
        app.fill(dialog, status="out_of_service", reason="UI test")
        app.submit(dialog)
        app.badge("Out of service")
        app.go("vehicles")
        page.get_by_role("searchbox").fill(f"UI-{stamp}")
        expect(page.locator("main tbody tr")).to_have_count(1)
        page.get_by_role("searchbox").fill("no-such-vehicle")
        app.sees("Nothing matches these filters.")

    def pagination():
        app.go("trips")
        app.sees("page 1 of")
        first = page.locator("main tbody tr").first.inner_text()
        page.get_by_role("button", name="Next").click()
        app.sees("page 2 of")
        expect(page.locator("main tbody tr").first).not_to_have_text(first, use_inner_text=True)

    def dispatch_cycle():
        app.login("dispatch")
        app.go("trips")
        dialog = app.open("Plan trip")
        app.fill(dialog, reference=f"UI-T{stamp}", origin="North", destination="South", planned_distance_km="40.0")
        app.submit(dialog)
        app.sees("Not ready to dispatch")
        dialog = app.open("Add delivery")
        app.fill(dialog, reference=f"UI-D{stamp}", recipient_name="Receiver", recipient_contact="000", address="1 Example St", quantity="5", weight_kg="50.00")
        app.submit(dialog)
        dialog = app.open("Assign vehicle and driver")
        app.fill(dialog, vehicle_id=re.compile(r"^FX-VAN-101$|^FX-VAN-102$|^FX-RIG-20\d$"), driver_id=re.compile(r"^Demo Driver (Two|Three)$"))
        app.submit(dialog)
        app.sees("Ready to dispatch")
        app.button("Schedule").click()
        app.badge("Scheduled")
        app.confirm("Dispatch")
        app.badge("Dispatched")
        trip_url = page.url
        app.button("Start trip").click()
        app.badge("In transit")
        dialog = app.open("Complete trip")
        start = re.search(r"Start reading ([\d.]+)", dialog.inner_text()).group(1)
        app.fill(dialog, end_odometer_km=f"{float(start) + 41:.1f}")
        dialog.locator("button[type=submit]").click()
        expect(dialog.get_by_role("alert")).to_contain_text(f"UI-D{stamp}")
        dialog.get_by_role("button", name="Cancel").click()
        page.locator("main").get_by_role("link", name=f"UI-D{stamp}").click()
        dialog = app.open("Record outcome")
        dialog.locator("button[type=submit]").click()
        expect(dialog.locator(".field-error").first).to_be_visible()
        app.fill(dialog, received_by="Clerk", method="signature", file_reference="pod/ui.png")
        app.submit(dialog)
        app.badge("Delivered")
        app.sees("pod/ui.png")
        page.goto(trip_url)
        dialog = app.open("Add expense")
        app.fill(dialog, category="toll", amount="12.50", description="Bridge toll")
        app.submit(dialog)
        app.sees("Bridge toll")
        dialog = app.open("Complete trip")
        app.fill(dialog, end_odometer_km=f"{float(start) + 41:.1f}")
        app.submit(dialog)
        app.badge("Completed")

    def driver_scope():
        app.login("driver1")
        app.sees("My day")
        nav = page.locator("nav").inner_text()
        assert "Users" not in nav and "Vehicles" not in nav and "Reports" not in nav, nav
        app.go("users")
        app.sees("does not have access")
        app.go("vehicles/1")
        app.sees("does not have access")
        app.go("trips")
        page.locator("main").get_by_role("link", name="TRP-0101").click()
        app.sees("Vehicle #")
        on_road = re.search(r"Vehicle #(\d+)", page.locator("main .facts").first.inner_text()).group(1)
        app.go("maintenance")
        dialog = app.open("Report defect")
        app.fill(dialog, vehicle_id=on_road, severity="critical", description=f"Brake noise {stamp}")
        app.submit(dialog)
        app.sees(f"Brake noise {stamp}")
        app.go("incidents")
        dialog = app.open("Report incident")
        app.fill(dialog, kind="other", severity="low", trip_id=re.compile("TRP-0101"), description=f"Scraped mirror {stamp}")
        app.submit(dialog)
        app.sees(f"Scraped mirror {stamp}")
        assert page.locator("main").get_by_role("button", name="Resolve").count() == 0

    def driver_records():
        app.go("trips")
        page.locator("main").get_by_role("link", name="TRP-0101").click()
        facts = page.locator("main .facts").first
        expect(facts).to_contain_text("Odometer")
        vehicle = re.search(r"Vehicle #(\d+)", facts.inner_text()).group(1)
        start = re.search(r"Odometer\s+([\d,.]+)", facts.inner_text()).group(1).replace(",", "")
        page.locator("main tbody tr", has_text="Pending").first.get_by_role("link").first.click()
        dialog = app.open("Record outcome")
        dialog.locator("[name=outcome]").select_option("failed")
        app.fill(dialog, reason="Premises closed")
        app.submit(dialog)
        app.badge("Failed")
        app.go("costs")
        dialog = app.open("Record fuel")
        trip = dialog.locator("[name=trip_id] option", has_text="TRP-0101")
        expect(trip).to_be_attached()
        app.fill(dialog, vehicle_id=vehicle, trip_id=trip.get_attribute("value"), litres="12.50", total_cost="20.00",
                 odometer_km=f"{float(start) + 5:.1f}", station="UI Station", receipt_reference=f"UI-R{stamp}")
        app.submit(dialog)
        app.go("trips")
        app.go("costs")
        page.get_by_role("tab", name="Trip expenses").click()
        expect(page.locator("main tbody tr").first).to_be_visible()

    def workshop():
        app.login("maintenance")
        app.sees("Workshop overview")
        app.go("maintenance")
        dialog = app.open("New work order")
        label = dialog.locator("fieldset label", has_text=f"Brake noise {stamp}")
        expect(label).to_be_visible()
        vehicle = label.inner_text().split(":")[0].strip()
        app.fill(dialog, vehicle_id=re.compile(f"^{vehicle}$"), kind="repair", scheduled_for="2026-12-30", description=f"Fix brakes {stamp}")
        label.locator("input").check()
        app.submit(dialog)
        row = page.locator("main tbody tr", has_text=f"Fix brakes {stamp}")
        expect(row).to_be_visible()
        row.get_by_role("button", name="Start").click()
        # This vehicle is on the road, so the backend rule must refuse and the UI must show why.
        refusal = page.locator("dialog[open]")
        expect(refusal.get_by_role("alert")).to_be_visible()
        refusal.get_by_role("button", name="Close").click()

    def incident_cycle():
        app.login("fleet")
        app.go("incidents")
        page.get_by_role("searchbox").fill(f"Scraped mirror {stamp}")
        expect(page.locator("main tbody tr")).to_have_count(1)
        page.locator("main tbody a").first.click()
        dialog = app.open("Add action")
        app.fill(dialog, description="Inspect mirror", assignee_id=re.compile("Farah Fleet"), due_date="2026-12-30")
        app.submit(dialog)
        app.sees("Inspect mirror")
        dialog = app.open("Complete")
        app.fill(dialog, note="Replaced")
        app.submit(dialog)
        dialog = app.open("Resolve")
        app.fill(dialog, resolution="Closed after repair")
        app.submit(dialog)
        app.badge("Resolved")

    def alerts_reports():
        app.go("alerts")
        before = page.locator("main").get_by_role("button", name="Acknowledge")
        expect(before.first).to_be_visible()
        count = before.count()
        before.first.click()
        expect(before).to_have_count(count - 1)
        app.go("reports")
        page.get_by_role("tab", name="Fuel").click()
        app.sees("Average price / L")
        with page.expect_download() as download:
            app.button("Export CSV").click()
        text = Path(download.value.path()).read_text()
        assert text.startswith("Vehicle,Litres,Cost"), text[:80]

    def users_and_readonly():
        app.login("admin")
        app.go("users")
        dialog = app.open("Add user")
        app.fill(dialog, full_name="Added Analyst", email=f"added{stamp}@example.test", password="Long-enough-1", role="operations_analyst")
        app.submit(dialog)
        app.login(f"added{stamp}", "Long-enough-1")
        for route in ("vehicles", "drivers", "trips", "deliveries", "costs"):
            app.go(route)
            expect(page.locator("main tbody tr").first).to_be_visible()
            for name in ("Add vehicle", "Add driver", "Plan trip", "Record fuel", "Add expense"):
                assert page.locator("main").get_by_role("button", name=name).count() == 0, f"analyst sees {name}"

    def mobile():
        page.set_viewport_size({"width": 375, "height": 800})
        app.login("dispatch")
        for route in ("", "trips", "trips/21", "deliveries", "maintenance", "costs", "incidents", "alerts", "reports", "account"):
            app.go(route)
            page.wait_for_timeout(500)
            over = page.evaluate("document.documentElement.scrollWidth - innerWidth")
            assert over <= 1, f"{route} overflows by {over}px"
        page.get_by_role("button", name="☰ Menu").click()
        page.locator("nav").get_by_role("link", name="Vehicles").click()
        expect(page.locator("nav")).to_be_hidden()
        if SHOTS:
            page.screenshot(path=str(SHOTS / f"{MODE}-mobile.png"))
        page.set_viewport_size({"width": 1360, "height": 900})

    def password_change():
        app.login(f"added{stamp}", "Long-enough-1")
        app.go("account")
        page.locator("input[name=current_password]").fill("Long-enough-1")
        page.locator("input[name=new_password]").fill("Another-pass-2")
        page.get_by_role("button", name="Change password").click()
        expect(page.get_by_role("button", name="Sign in", exact=True)).to_be_visible()
        app.login(f"added{stamp}", "Another-pass-2")

    steps = [sign_in, register, vehicles, pagination, dispatch_cycle, driver_scope, driver_records, workshop, incident_cycle,
             alerts_reports, users_and_readonly, mobile, password_change]
    if MODE == "mock":
        def outage():
            app.login("admin")
            page.get_by_label("Simulate outage").check()
            app.go("vehicles")
            expect(page.locator("main").get_by_role("alert")).to_contain_text("outage")
            page.get_by_label("Simulate outage").uncheck()
            page.get_by_role("button", name="Try again").click()
            expect(page.locator("main tbody tr").first).to_be_visible()

        steps.append(outage)
    for step in steps:
        for _ in range(page.locator("dialog[open]").count()):
            page.keyboard.press("Escape")
        check(step.__name__, step)


def offline(app, base):
    def unreachable():
        page = app.page
        page.goto(base)
        assert page.get_by_text("MOCK MODE").count() == 0, "mock banner in the real build"
        assert page.get_by_text("Mock demo accounts").count() == 0
        page.locator("input[name=email]").fill("admin@example.test")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="Sign in", exact=True).click()
        expect(page.get_by_role("alert")).to_contain_text("not reachable")
        expect(page.locator(".shell")).to_have_count(0)
        if SHOTS:
            page.screenshot(path=str(SHOTS / "offline.png"))

    check("real build without a backend stays signed out and says so", unreachable)


processes = []
if MODE == "mock":
    BASE = (ROOT / "dist-mock/index.html").as_uri()
else:
    BASE, processes = start_servers()
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1360, "height": 900}, accept_downloads=True)
        page.set_default_timeout(8000)
        crashes = []
        page.on("pageerror", lambda e: crashes.append(str(e)))
        app = App(page, BASE)
        (offline if MODE == "offline" else workflows)(app, BASE)
        check("no uncaught page errors", lambda: None if not crashes else (_ for _ in ()).throw(AssertionError(crashes)))
        browser.close()
finally:
    for process in processes:
        process.terminate()
failed = [n for n, e in results if e]
print(f"\n{MODE}: {len(results) - len(failed)} passed, {len(failed)} failed")
sys.exit(1 if failed else 0)
