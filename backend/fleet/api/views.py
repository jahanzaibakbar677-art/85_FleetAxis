"""Thin DRF adapter: authenticate, authorise, validate, then run the route's handler."""

from django.urls import path
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from ..core.services import Context
from ..runtime import store, tokens
from . import serializers
from .routes import PUBLIC, ROUTES, authorize, execute


def _view_for(routes):
    by_method = {r.method: r for r in routes}
    public = all(r.permission == PUBLIC for r in routes)

    def handle(self, request, **params):
        route = by_method[request.method]
        actor = getattr(request.user, "record", None)
        authorize(route, actor)
        data = {}
        if route.serializer:
            serializer = getattr(serializers, route.serializer)(data=request.data, partial=route.partial)
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
        ctx = Context(store=store, now=timezone.now(), actor=actor, tokens=tokens())
        status, body = execute(route, ctx, params, data, request.query_params.dict())
        return Response(body, status=status)

    attrs = {method.lower(): handle for method in by_method}
    if public:
        # Public routes ignore any stale Authorization header.
        attrs["authentication_classes"] = []
        if any(r.path.startswith("auth/") for r in routes):
            attrs.update(throttle_classes=[ScopedRateThrottle], throttle_scope="auth")
    return type("RouteView", (APIView,), attrs).as_view()


def build_urlpatterns():
    grouped = {}
    for route in ROUTES:
        grouped.setdefault(route.path, []).append(route)
    return [path(p, _view_for(rs)) for p, rs in grouped.items()]
