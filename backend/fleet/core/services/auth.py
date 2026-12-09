"""Registration, login, token rotation and user administration."""

from datetime import UTC, datetime, timedelta

from ..errors import Conflict, RuleViolation, Unauthenticated, ValidationFailed
from ..permissions import ADMIN, ROLES
from ..security import hash_password, validate_password, verify_password
from . import ensure_unique, must_get

MAX_FAILED = 5
LOCK_MINUTES = 15
_DUMMY_HASH = hash_password("timing-equaliser-1", salt="fixed")


def create_user(ctx, *, email, full_name, password, role, is_active):
    email = email.strip().lower()
    if role not in ROLES:
        raise ValidationFailed("Unknown role.", {"role": [f"Choose one of {', '.join(ROLES)}."]})
    validate_password(password)
    ensure_unique(ctx, "users", "email", email, "Email")
    return ctx.store.insert(
        "users",
        {
            "email": email,
            "full_name": full_name.strip(),
            "password_hash": hash_password(password),
            "role": role,
            "is_active": is_active,
            "failed_logins": 0,
            "locked_until": None,
            "token_version": 1,
            "created_at": ctx.now,
        },
    )


def register(ctx, *, email, full_name, password):
    """Public sign-up: always an inactive driver account awaiting administrator approval."""
    return create_user(ctx, email=email, full_name=full_name, password=password, role="driver", is_active=False)


def _pair(ctx, user):
    access, _ = ctx.tokens.issue(user, "access", ctx.now)
    refresh, claims = ctx.tokens.issue(user, "refresh", ctx.now)
    ctx.store.insert(
        "refresh_tokens",
        {
            "user_id": user["id"],
            "jti": claims["jti"],
            "expires_at": datetime.fromtimestamp(claims["exp"], UTC),
            "revoked_at": None,
        },
    )
    return {
        "access": access,
        "refresh": refresh,
        "token_type": "Bearer",
        "expires_in": int(ctx.tokens.access_ttl.total_seconds()),
        "user": user,
    }


def login(ctx, *, email, password):
    """Failure bookkeeping must survive the error, so the caller must not wrap this in a rolled-back block."""
    bad = Unauthenticated("Email or password is incorrect.", code="invalid_credentials")
    rows = ctx.store.select("users", email=email.strip().lower())
    if not rows:
        verify_password(password, _DUMMY_HASH)
        raise bad
    user = rows[0]
    if user["locked_until"] and user["locked_until"] > ctx.now:
        raise bad
    if not verify_password(password, user["password_hash"]):
        failed = user["failed_logins"] + 1
        locked = ctx.now + timedelta(minutes=LOCK_MINUTES) if failed >= MAX_FAILED else None
        ctx.store.update("users", user["id"], {"failed_logins": 0 if locked else failed, "locked_until": locked})
        raise bad
    if not user["is_active"]:
        raise Unauthenticated("Account is not active.", code="account_inactive")
    user = ctx.store.update("users", user["id"], {"failed_logins": 0, "locked_until": None})
    return _pair(ctx, user)


def authenticate_access(ctx, token):
    claims = ctx.tokens.decode(token, "access", ctx.now)
    user = ctx.store.get("users", int(claims["sub"]))
    if not user or not user["is_active"] or user["token_version"] != claims["ver"]:
        raise Unauthenticated("Token is no longer valid.", code="token_invalid")
    return user


def _refresh_row(ctx, token):
    claims = ctx.tokens.decode(token, "refresh", ctx.now)
    rows = ctx.store.select("refresh_tokens", jti=claims["jti"])
    if not rows:
        raise Unauthenticated("Refresh token is not recognised.", code="token_invalid")
    return claims, ctx.store.get("refresh_tokens", rows[0]["id"], for_update=True)


def refresh(ctx, *, refresh):
    """Rotates the refresh token. Reuse of a rotated token revokes every session of that user.

    Runs its own transaction so that the revocation is committed before the error is raised.
    """
    result = None
    with ctx.store.atomic():
        claims, row = _refresh_row(ctx, refresh)
        user = ctx.store.get("users", int(claims["sub"]))
        if row["revoked_at"] is not None:
            if user:
                _revoke_sessions(ctx, user)
        elif not user or not user["is_active"] or user["token_version"] != claims["ver"]:
            raise Unauthenticated("Token is no longer valid.", code="token_invalid")
        else:
            ctx.store.update("refresh_tokens", row["id"], {"revoked_at": ctx.now})
            result = _pair(ctx, user)
    if result is None:
        raise Unauthenticated("Refresh token was already used.", code="token_reused")
    return result


def logout(ctx, *, refresh):
    claims, row = _refresh_row(ctx, refresh)
    if int(claims["sub"]) != ctx.actor["id"]:
        raise Unauthenticated("Token belongs to another user.", code="token_invalid")
    if row["revoked_at"] is None:
        ctx.store.update("refresh_tokens", row["id"], {"revoked_at": ctx.now})


def _revoke_sessions(ctx, user):
    ctx.store.update("users", user["id"], {"token_version": user["token_version"] + 1})
    for row in ctx.store.select("refresh_tokens", user_id=user["id"], revoked_at__isnull=True):
        ctx.store.update("refresh_tokens", row["id"], {"revoked_at": ctx.now})


def change_password(ctx, *, current_password, new_password):
    user = must_get(ctx, "users", ctx.actor["id"], "User", for_update=True)
    if not verify_password(current_password, user["password_hash"]):
        raise ValidationFailed("Current password is incorrect.", {"current_password": ["Incorrect."]})
    validate_password(new_password)
    ctx.store.update("users", user["id"], {"password_hash": hash_password(new_password)})
    _revoke_sessions(ctx, user)


def update_profile(ctx, *, full_name):
    return ctx.store.update("users", ctx.actor["id"], {"full_name": full_name.strip()})


def update_user(ctx, user_id, *, full_name=None, role=None, is_active=None):
    user = must_get(ctx, "users", user_id, "User", for_update=True)
    changes = {}
    if full_name is not None:
        changes["full_name"] = full_name.strip()
    if role is not None:
        if role not in ROLES:
            raise ValidationFailed("Unknown role.", {"role": ["Invalid."]})
        changes["role"] = role
    if is_active is not None:
        changes["is_active"] = is_active
    losing_admin = user["role"] == ADMIN and (changes.get("role", ADMIN) != ADMIN or is_active is False)
    if losing_admin:
        if user_id == ctx.actor["id"]:
            raise RuleViolation("Administrators cannot demote or deactivate themselves.")
        if len(ctx.store.select("users", role=ADMIN, is_active=True)) <= 1:
            raise Conflict("At least one active administrator is required.")
    updated = ctx.store.update("users", user_id, changes)
    if changes.get("is_active") is False or ("role" in changes and changes["role"] != user["role"]):
        _revoke_sessions(ctx, updated)
    return ctx.store.get("users", user_id)
