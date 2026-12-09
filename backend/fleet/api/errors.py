"""One error envelope for every failure: {"error": {"code", "message", "details"}}."""

from django.db import IntegrityError
from rest_framework import exceptions
from rest_framework.response import Response
from rest_framework.views import exception_handler

from ..core.errors import DomainError


def _envelope(code, message, details=None):
    return {"error": {"code": code, "message": message, "details": details or {}}}


def handle(exc, context):
    if isinstance(exc, DomainError):
        headers = {"WWW-Authenticate": "Bearer"} if exc.status == 401 else None
        return Response(exc.body(), status=exc.status, headers=headers)
    if isinstance(exc, IntegrityError):
        return Response(_envelope("conflict", "The change conflicts with existing data."), status=409)
    response = exception_handler(exc, context)
    if response is None:
        return None
    if isinstance(exc, exceptions.ValidationError):
        response.data = _envelope("validation_error", "Invalid input.", response.data)
    else:
        code = getattr(exc, "default_code", "error")
        message = response.data.get("detail", "Request failed.") if isinstance(response.data, dict) else "Failed."
        response.data = _envelope(code, str(message))
    return response
