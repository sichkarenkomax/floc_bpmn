"""Пароли и сессионные токены (4.1).

Пароли хешируются стандартным `hashlib.scrypt` — без внешних зависимостей.
Сессионный токен существует в открытом виде только у клиента; в БД лежит его
SHA-256, поэтому утечка таблицы не даёт готовых токенов.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets

SCRYPT_N = 2**14
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 64
SALT_BYTES = 16


def hash_password(password: str) -> str:
    """Возвращает самодостаточную строку `scrypt$n$r$p$salt$hash`."""
    salt = secrets.token_bytes(SALT_BYTES)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    """Проверяет пароль; битый/неизвестный формат хеша считается несовпадением."""
    try:
        scheme, n, r, p, salt_hex, digest_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        digest = hashlib.scrypt(
            password.encode("utf-8"),
            salt=bytes.fromhex(salt_hex),
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(bytes.fromhex(digest_hex)),
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest.hex(), digest_hex)


def new_session_token() -> str:
    """Непрозрачный токен для клиента (URL-safe, 256 бит энтропии)."""
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


#: Префикс ключа доступа для внешних клиентов (MCP).
API_TOKEN_PREFIX = "floc_"
API_TOKEN_RANDOM_BYTES = 24


def new_api_token() -> str:
    """Новый ключ доступа: префикс `floc_` и 32+ символа энтропии."""
    return API_TOKEN_PREFIX + secrets.token_urlsafe(API_TOKEN_RANDOM_BYTES)
