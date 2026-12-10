"""Shopkeeper & independent vendor authentication, hashing, token issuance, and onboarding."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
import uuid

from app.config import Settings, get_logger, get_settings
from app.schemas.domain import (
    AuthAccountRecord,
    AuthUser,
    ShopMetadata,
    ShopProfile,
    UserRole,
    Vendor,
    utc_now,
)
from app.schemas.protocol import (
    AuthSessionResponse,
    CreateShopRequest,
    LoginRequest,
    SignUpRequest,
    VendorSignUpRequest,
)
from app.services.firestore_client import EmailAlreadyExistsError, FirestoreClient

logger = get_logger(__name__)

_PBKDF2_ITERATIONS = 200_000


class InvalidCredentialsError(ValueError):
    """Raised when email or password does not match."""


class InvalidTokenError(ValueError):
    """Raised when a bearer token is malformed, expired, or has an invalid signature."""


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def hash_password(password: str, salt_hex: str | None = None) -> tuple[str, str]:
    """Hash a password with PBKDF2-HMAC-SHA256 and a random 16-byte salt."""
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt,
        _PBKDF2_ITERATIONS,
    )
    return salt.hex(), digest.hex()


def verify_password(password: str, salt_hex: str, expected_hash_hex: str) -> bool:
    """Verify a plaintext password in constant time."""
    _, computed = hash_password(password, salt_hex=salt_hex)
    return hmac.compare_digest(computed, expected_hash_hex)


def create_access_token(
    *,
    uid: str,
    shop_id: str | None,
    email: str,
    vendor_id: str | None = None,
    role: UserRole = "shopkeeper",
    settings: Settings | None = None,
) -> str:
    """Issue an HMAC-SHA256 signed compact bearer token."""
    cfg = settings or get_settings()
    now = int(time.time())
    header = _b64url_encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode("utf-8"))
    payload = _b64url_encode(
        json.dumps(
            {
                "sub": uid,
                "shop_id": shop_id,
                "vendor_id": vendor_id or uid,
                "role": role,
                "email": email,
                "iat": now,
                "exp": now + cfg.AUTH_TOKEN_TTL_SECONDS,
            }
        ).encode("utf-8")
    )
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = hmac.new(
        cfg.AUTH_SECRET_KEY.encode("utf-8"),
        signing_input,
        hashlib.sha256,
    ).digest()
    return f"{header}.{payload}.{_b64url_encode(sig)}"


def verify_access_token(token: str, settings: Settings | None = None) -> dict[str, object]:
    """Validate and decode an HMAC-SHA256 bearer token."""
    cfg = settings or get_settings()
    parts = token.strip().split(".")
    if len(parts) != 3:
        raise InvalidTokenError("Malformed access token")

    header_b64, payload_b64, sig_b64 = parts
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(
        cfg.AUTH_SECRET_KEY.encode("utf-8"),
        signing_input,
        hashlib.sha256,
    ).digest()
    try:
        actual_sig = _b64url_decode(sig_b64)
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception as exc:
        raise InvalidTokenError("Unable to decode access token") from exc

    if not hmac.compare_digest(actual_sig, expected_sig):
        raise InvalidTokenError("Invalid token signature")

    exp = payload.get("exp")
    if not isinstance(exp, int) or exp < int(time.time()):
        raise InvalidTokenError("Access token expired")

    return payload


def generate_shop_id(shop_name: str) -> str:
    """Generate a URL-safe unique shop_id from the shop name."""
    slug = re.sub(r"[^a-z0-9]+", "_", shop_name.strip().lower()).strip("_")
    slug = (slug[:24] or "kirana").strip("_")
    return f"shop_{slug}_{uuid.uuid4().hex[:6]}"


async def _seed_starter_shop_catalog(
    firestore: FirestoreClient,
    shop_id: str,
    *,
    city: str = "Kolkata",
) -> int:
    """Seed starter kirana SKUs, city quotes, and sample khata for a new shop_id."""
    from scripts.seed_demo_data import seed_shop_demo_data

    summary = await seed_shop_demo_data(
        firestore_client=firestore,
        bigquery_client=None,
        shop_id=shop_id,
        seed_bigquery=False,
        city=city,
        seed_shop_meta=False,
    )
    return int(summary.get("skus", 0))


async def signup_shopkeeper(
    firestore: FirestoreClient,
    request: SignUpRequest,
    settings: Settings | None = None,
) -> AuthSessionResponse:
    """Register a new shopkeeper (who is also a vendor to other shops) and issue a session token."""
    cfg = settings or get_settings()
    uid = f"usr_{uuid.uuid4().hex[:12]}"
    shop_id = generate_shop_id(request.shop_name)
    now_iso = utc_now().isoformat()
    salt_hex, hash_hex = hash_password(request.password)

    account = AuthAccountRecord(
        uid=uid,
        email=request.email,
        password_salt=salt_hex,
        password_hash=hash_hex,
        shop_id=shop_id,
        vendor_id=uid,
        role="shopkeeper",
        display_name=request.shopkeeper_name,
        provider="password",
        created_at=now_iso,
    )
    profile = ShopProfile(
        uid=uid,
        role="shopkeeper",
        is_vendor=True,
        has_shop=True,
        vendor_id=uid,
        shopkeeper_name=request.shopkeeper_name,
        shop_name=request.shop_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        preferred_language=request.preferred_language,
        voice_rate=request.voice_rate,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_channel=request.preferred_channel,
        contact_target=request.phone,
        shop_id=shop_id,
        auth_provider="password",
        onboarded=True,
        created_at=now_iso,
    )
    shop_meta = ShopMetadata(
        shop_id=shop_id,
        owner_uid=uid,
        vendor_id=uid,
        shopkeeper_name=request.shopkeeper_name,
        shop_name=request.shop_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_language=request.preferred_language,
        created_at=now_iso,
    )
    vendor = Vendor(
        vendor_id=uid,
        user_id=uid,
        shop_id=shop_id,
        vendor_type="shopkeeper",
        vendor_name=request.shop_name,
        owner_name=request.shopkeeper_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_channel=request.preferred_channel,
        contact_target=request.phone,
        active=True,
        created_at=now_iso,
        updated_at=now_iso,
    )

    try:
        await firestore.create_auth_account_atomic(account, profile, shop_meta, vendor=vendor)
    except EmailAlreadyExistsError:
        raise

    if request.seed_starter_inventory:
        await _seed_starter_shop_catalog(firestore, shop_id, city=request.city)

    token = create_access_token(
        uid=uid,
        shop_id=shop_id,
        vendor_id=uid,
        role="shopkeeper",
        email=request.email,
        settings=cfg,
    )
    user = AuthUser(
        uid=uid,
        email=request.email,
        displayName=request.shopkeeper_name,
        provider="password",
    )
    logger.info(
        "Registered new shopkeeper-vendor",
        extra={"uid": uid, "shop_id": shop_id, "vendor_id": uid, "city": request.city},
    )
    return AuthSessionResponse(
        user=user,
        profile=profile,
        shop_id=shop_id,
        vendor_id=uid,
        role="shopkeeper",
        access_token=token,
    )


async def signup_vendor(
    firestore: FirestoreClient,
    request: VendorSignUpRequest,
    settings: Settings | None = None,
) -> AuthSessionResponse:
    """Register an independent vendor (no shop opened) and issue a session token."""
    cfg = settings or get_settings()
    uid = f"usr_{uuid.uuid4().hex[:12]}"
    now_iso = utc_now().isoformat()
    salt_hex, hash_hex = hash_password(request.password)
    contact_target = (request.contact_target or "").strip() or request.phone

    account = AuthAccountRecord(
        uid=uid,
        email=request.email,
        password_salt=salt_hex,
        password_hash=hash_hex,
        shop_id=None,
        vendor_id=uid,
        role="vendor",
        display_name=request.owner_name,
        provider="password",
        created_at=now_iso,
    )
    profile = ShopProfile(
        uid=uid,
        role="vendor",
        is_vendor=True,
        has_shop=False,
        vendor_id=uid,
        shopkeeper_name=request.owner_name,
        shop_name=request.vendor_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        preferred_language=request.preferred_language,
        voice_rate=request.voice_rate,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_channel=request.preferred_channel,
        contact_target=contact_target,
        shop_id=None,
        auth_provider="password",
        onboarded=True,
        created_at=now_iso,
    )
    vendor = Vendor(
        vendor_id=uid,
        user_id=uid,
        shop_id=None,
        vendor_type="independent",
        vendor_name=request.vendor_name,
        owner_name=request.owner_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_channel=request.preferred_channel,
        contact_target=contact_target,
        active=True,
        created_at=now_iso,
        updated_at=now_iso,
    )

    try:
        await firestore.create_auth_account_atomic(account, profile, shop_meta=None, vendor=vendor)
    except EmailAlreadyExistsError:
        raise

    token = create_access_token(
        uid=uid,
        shop_id=None,
        vendor_id=uid,
        role="vendor",
        email=request.email,
        settings=cfg,
    )
    user = AuthUser(
        uid=uid,
        email=request.email,
        displayName=request.owner_name,
        provider="password",
    )
    logger.info(
        "Registered independent vendor",
        extra={"uid": uid, "vendor_id": uid, "city": request.city},
    )
    return AuthSessionResponse(
        user=user,
        profile=profile,
        shop_id=None,
        vendor_id=uid,
        role="vendor",
        access_token=token,
    )


async def login_shopkeeper(
    firestore: FirestoreClient,
    request: LoginRequest,
    settings: Settings | None = None,
) -> AuthSessionResponse:
    """Authenticate an existing shopkeeper-vendor or independent vendor by email + password."""
    cfg = settings or get_settings()
    account = await firestore.get_auth_account_by_email(request.email)
    if account is None or not verify_password(
        request.password, account.password_salt, account.password_hash
    ):
        raise InvalidCredentialsError("Invalid email or password")

    profile = await firestore.get_user_profile(account.uid)
    if profile is None:
        has_shop = bool(account.shop_id)
        profile = ShopProfile(
            uid=account.uid,
            role=account.role,
            is_vendor=True,
            has_shop=has_shop,
            vendor_id=account.vendor_id or account.uid,
            shopkeeper_name=account.display_name or "Shopkeeper",
            shop_name=account.shop_id or account.display_name or "Vendor",
            phone="9999999999",
            email=account.email,
            gst_no=None,
            preferred_language="hinglish",
            voice_rate=1.0,
            city=cfg.DEFAULT_SHOP_CITY,
            shop_id=account.shop_id,
            auth_provider=account.provider,
            onboarded=True,
            created_at=account.created_at,
        )

    vendor_id = profile.vendor_id or account.vendor_id or account.uid
    shop_id = profile.shop_id
    role: UserRole = profile.role
    token = create_access_token(
        uid=account.uid,
        shop_id=shop_id,
        vendor_id=vendor_id,
        role=role,
        email=account.email,
        settings=cfg,
    )
    user = AuthUser(
        uid=account.uid,
        email=account.email,
        displayName=profile.shopkeeper_name,
        provider=account.provider,
    )
    logger.info(
        "Authenticated user",
        extra={"uid": account.uid, "shop_id": shop_id, "vendor_id": vendor_id, "role": role},
    )
    return AuthSessionResponse(
        user=user,
        profile=profile,
        shop_id=shop_id,
        vendor_id=vendor_id,
        role=role,
        access_token=token,
    )


async def create_shop_for_owner(
    firestore: FirestoreClient,
    request: CreateShopRequest,
) -> tuple[ShopMetadata, int]:
    """Create a standalone shop tenant (and linked shopkeeper-vendor record)."""
    shop_id = request.shop_id.strip() if request.shop_id else generate_shop_id(request.shop_name)
    owner_uid = request.owner_uid or f"usr_{uuid.uuid4().hex[:12]}"
    now_iso = utc_now().isoformat()
    shop_meta = ShopMetadata(
        shop_id=shop_id,
        owner_uid=owner_uid,
        vendor_id=owner_uid,
        shopkeeper_name=request.shopkeeper_name,
        shop_name=request.shop_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_language=request.preferred_language,
        created_at=now_iso,
    )
    await firestore.create_shop_metadata(shop_meta)

    vendor = Vendor(
        vendor_id=owner_uid,
        user_id=owner_uid,
        shop_id=shop_id,
        vendor_type="shopkeeper",
        vendor_name=request.shop_name,
        owner_name=request.shopkeeper_name,
        phone=request.phone,
        email=request.email,
        gst_no=request.gst_no,
        city=request.city,
        latitude=request.latitude,
        longitude=request.longitude,
        preferred_channel="whatsapp",
        contact_target=request.phone,
        active=True,
        created_at=now_iso,
        updated_at=now_iso,
    )
    await firestore.upsert_vendor(vendor)

    seeded = 0
    if request.seed_starter_inventory:
        seeded = await _seed_starter_shop_catalog(firestore, shop_id, city=request.city)
    logger.info(
        "Created shop tenant",
        extra={"shop_id": shop_id, "owner_uid": owner_uid, "seeded_skus": seeded},
    )
    return shop_meta, seeded
