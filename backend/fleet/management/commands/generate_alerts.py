from django.core.management.base import BaseCommand
from django.utils import timezone

from fleet.core.services import Context
from fleet.core.services.operations import refresh_alerts
from fleet.runtime import store


class Command(BaseCommand):
    help = "Creates and resolves operational alerts. Run on a schedule (for example every 15 minutes)."

    def handle(self, *args, **options):
        with store.atomic():
            result = refresh_alerts(Context(store=store, now=timezone.now()))
        self.stdout.write(str(result))
