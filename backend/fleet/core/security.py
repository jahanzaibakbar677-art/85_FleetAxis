"""Password hashing (Django-compatible PBKDF2-SHA256) and JWT issue/verify (PyJWT)."""

import base64
import hashlib
import hmac
import secrets
import uuid
from datetime import timedelta

import jwt

from .errors import Unauthenticated, ValidationFailed

ITERATIONS = 600_000
ISSUER = "fleetaxis"


def validate_password(password):
    problems = []
    if len(password) < 10:
        problems.append("Must be at least 10 characters.")
    if len(password) > 128:
        problems.append("Must be at most 128 characters.")
    if not any(c.isalpha() for c in password) or not any(c.isdigit() for c in password):
        problems.append("Must contain letters and digits.")
    if problems:
        raise ValidationFailed("Password is too weak.", {"password": problems})


def hash_password(password, salt=None, iterations=ITERATIONS):
    salt = salt or secrets.token_hex(12)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), iterations)
    return f"pbkdf2_sha256${iterations}${salt}${base64.b64encode(digest).decode()}"


def verify_password(password, encoded):
    try:
        algorithm, iterations, salt, _ = encoded.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        return hmac.compare_digest(hash_password(password, salt, int(iterations)), encoded)
    except ValueError:
        return False


class Tokens:
    def __init__(self, secret, access_minutes=15, refresh_days=7):
        if len(secret) < 32:
            raise ValueError("JWT secret must be at least 32 characters.")
        self.secret = secret
        self.access_ttl = timedelta(minutes=access_minutes)
        self.refresh_ttl = timedelta(days=refresh_days)

    def issue(self, user, kind, now):
        ttl = self.access_ttl if kind == "access" else self.refresh_ttl
        claims = {
            "iss": ISSUER,
            "sub": str(user["id"]),
            "typ": kind,
            "ver": user["token_version"],
            "jti": uuid.uuid4().hex,
            "iat": int(now.timestamp()),
            "exp": int((now + ttl).timestamp()),
        }
        return jwt.encode(claims, self.secret, algorithm="HS256"), claims

    def decode(self, token, kind, now):
        """Expiry is checked against the caller's clock so behaviour is deterministic."""
        try:
            claims = jwt.decode(
                token,
                self.secret,
                algorithms=["HS256"],
                issuer=ISSUER,
                options={"require": ["exp", "sub", "typ", "jti", "ver"], "verify_exp": False, "verify_iat": False},
            )
        except jwt.PyJWTError as exc:
            raise Unauthenticated("Token is invalid or expired.", code="token_invalid") from exc
        if claims["exp"] <= now.timestamp():
            raise Unauthenticated("Token is invalid or expired.", code="token_invalid")
        if claims["typ"] != kind:
            raise Unauthenticated("Wrong token type.", code="token_invalid")
        return claims
