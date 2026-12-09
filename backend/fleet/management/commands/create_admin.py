import os

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from fleet.core.errors import DomainError
from fleet.core.services import Context
from fleet.core.services.auth import create_user
from fleet.runtime import store


class Command(BaseCommand):
    help = "Creates an administrator. Reads the password from ADMIN_PASSWORD."

    def add_arguments(self, parser):
        parser.add_argument("email")
        parser.add_argument("--name", default="System Administrator")

    def handle(self, email, name, **options):
        try:
            create_user(
                Context(store=store, now=timezone.now()),
                email=email,
                full_name=name,
                password=os.environ.get("ADMIN_PASSWORD", ""),
                role="administrator",
                is_active=True,
            )
        except DomainError as exc:
            raise CommandError(f"{exc.message} {exc.details}") from exc
        self.stdout.write("Administrator created.")
