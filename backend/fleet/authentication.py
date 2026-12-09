"""Bearer JWT authentication for DRF."""

from django.utils import timezone
from rest_framework.authentication import BaseAuthentication, get_authorization_header

from .core.errors import Unauthenticated
from .core.services import Context
from .core.services.auth import authenticate_access
from .runtime import store, tokens


class Principal:
    is_authenticated = True

    def __init__(self, record):
        self.record = record
        self.pk = record["id"]


class BearerAuthentication(BaseAuthentication):
    def authenticate(self, request):
        parts = get_authorization_header(request).split()
        if not parts or parts[0].lower() != b"bearer":
            return None
        if len(parts) != 2:
            raise Unauthenticated("Malformed Authorization header.", code="token_invalid")
        ctx = Context(store=store, now=timezone.now(), tokens=tokens())
        return Principal(authenticate_access(ctx, parts[1].decode("latin-1"))), None

    def authenticate_header(self, request):
        return "Bearer"
