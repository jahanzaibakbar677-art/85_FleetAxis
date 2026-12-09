"""Process-wide wiring of the Django adapters."""

from functools import lru_cache

from django.conf import settings

from .core.security import Tokens
from .store_django import DjangoStore

store = DjangoStore()


@lru_cache(maxsize=1)
def tokens():
    return Tokens(settings.JWT_SECRET, settings.JWT_ACCESS_MINUTES, settings.JWT_REFRESH_DAYS)
