import os

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from fleet.core.seed import build
from fleet.runtime import store


class Command(BaseCommand):
    help = "Loads synthetic demo data into an empty database."

    def handle(self, *args, **options):
        password = os.environ.get("SEED_PASSWORD")
        if not password:
            raise CommandError("Set SEED_PASSWORD (10+ characters, letters and digits).")
        if store.select("users"):
            raise CommandError("The database already has users; seeding only targets an empty database.")
        with store.atomic():
            build(store, timezone.now(), password)
        self.stdout.write("Seeded synthetic demo data.")
