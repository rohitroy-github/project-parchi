"""Authentication, shopkeeper/vendor profile, and multi-tenant shop onboarding routes."""

from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException, status
from fastapi.responses import JSONResponse

from app.config import get_logger, get_settings
from app.schemas.domain import AuthUser, ShopMetadata, ShopProfile, Vendor, utc_now
from app.schemas.protocol import (
    AuthSessionResponse,
    CreateShopRequest,
    LoginRequest,
    ProfileUpdateRequest,
    ShopResponse,
    SignUpRequest,
    VendorSignUpRequest,
)
from app.services.auth_service import (
    InvalidCredentialsError,
    InvalidTokenError,
    create_shop_for_owner,
    login_shopkeeper,
    signup_shopkeeper,
    signup_vendor,
    verify_access_token,
)
from app.services.firestore_client import EmailAlreadyExistsError
from app.telemetry import traced_span
from app.tools import get_services

logger = get_logger(__name__)

router = APIRouter(tags=["auth", "shops"])


def _auth_error(status_code: int, detail: str, message_key: str) -> JSONResponse:
    """Return frontend-friendly error JSON containing both detail and messageKey."""
    return JSONResponse(
        status_code=status_code,
        content={"detail": detail, "messageKey": message_key},
    )


def _extract_bearer_token(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization bearer header",
        )
    token = authorization[7:].strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Empty bearer token",
        )
    return token


@router.post(
    "/api/v1/auth/signup",
    response_model=AuthSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def auth_signup(payload: SignUpRequest):
    """Register a new shopkeeper-vendor account, assign a unique shop_id, and return session."""
    settings = get_settings()
    firestore = get_services().firestore
    with traced_span("auth.signup", attributes={"city": payload.city}):
        try:
            return await signup_shopkeeper(firestore, payload, settings=settings)
        except EmailAlreadyExistsError:
            return _auth_error(
                status.HTTP_409_CONFLICT,
                "Email is already registered",
                "auth.error.emailInUse",
            )


@router.post(
    "/api/v1/auth/signup-vendor",
    response_model=AuthSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def auth_signup_vendor(payload: VendorSignUpRequest):
    """Register an independent vendor (no shop opened) and return session."""
    settings = get_settings()
    firestore = get_services().firestore
    with traced_span("auth.signup_vendor", attributes={"city": payload.city}):
        try:
            return await signup_vendor(firestore, payload, settings=settings)
        except EmailAlreadyExistsError:
            return _auth_error(
                status.HTTP_409_CONFLICT,
                "Email is already registered",
                "auth.error.emailInUse",
            )


@router.post("/api/v1/auth/login", response_model=AuthSessionResponse)
async def auth_login(payload: LoginRequest):
    """Authenticate an existing shopkeeper-vendor or independent vendor."""
    settings = get_settings()
    firestore = get_services().firestore
    with traced_span("auth.login"):
        try:
            return await login_shopkeeper(firestore, payload, settings=settings)
        except InvalidCredentialsError:
            return _auth_error(
                status.HTTP_401_UNAUTHORIZED,
                "Invalid email or password",
                "auth.error.wrongCredentials",
            )


@router.get("/api/v1/auth/me", response_model=AuthSessionResponse)
async def auth_me(authorization: str | None = Header(default=None)):
    """Resolve current user session (shopkeeper-vendor or independent vendor) from Bearer token."""
    settings = get_settings()
    token = _extract_bearer_token(authorization)
    try:
        claims = verify_access_token(token, settings=settings)
    except InvalidTokenError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc

    uid = str(claims.get("sub", ""))
    claim_shop_id = claims.get("shop_id")
    claim_vendor_id = claims.get("vendor_id")
    email = str(claims.get("email", ""))
    firestore = get_services().firestore
    profile = await firestore.get_user_profile(uid)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User profile not found")

    user = AuthUser(
        uid=uid,
        email=email or profile.email,
        displayName=profile.shopkeeper_name,
        provider=profile.auth_provider,
    )
    resolved_shop_id = profile.shop_id if profile.shop_id is not None else (
        str(claim_shop_id) if claim_shop_id else None
    )
    resolved_vendor_id = profile.vendor_id or (str(claim_vendor_id) if claim_vendor_id else uid)
    return AuthSessionResponse(
        user=user,
        profile=profile,
        shop_id=resolved_shop_id,
        vendor_id=resolved_vendor_id,
        role=profile.role,
        access_token=token,
    )


@router.get("/api/v1/auth/profile/{uid}", response_model=ShopProfile)
async def get_profile(uid: str) -> ShopProfile:
    """Fetch a user's profile by UID."""
    profile = await get_services().firestore.get_user_profile(uid)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")
    return profile


@router.put("/api/v1/auth/profile/{uid}", response_model=ShopProfile)
async def update_profile(uid: str, payload: ProfileUpdateRequest) -> ShopProfile:
    """Update a user's profile and keep linked ShopMetadata and Vendor records in sync."""
    firestore = get_services().firestore
    existing = await firestore.get_user_profile(uid)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")

    updates = payload.model_dump(exclude_unset=True)
    merged_profile = {**existing.model_dump(mode="python"), **updates}
    if "latitude" in updates or "longitude" in updates:
        merged_profile.pop("geopoint", None)
        merged_profile.pop("geohash", None)
    updated = ShopProfile.model_validate(merged_profile)
    await firestore.save_user_profile(uid, updated)

    if updated.shop_id:
        shop_meta = await firestore.get_shop_metadata(updated.shop_id)
        if shop_meta is not None:
            shop_updates = {
                k: v
                for k, v in updates.items()
                if k
                in {
                    "shopkeeper_name",
                    "shop_name",
                    "phone",
                    "gst_no",
                    "city",
                    "latitude",
                    "longitude",
                    "preferred_language",
                }
            }
            if shop_updates:
                merged_shop = {**shop_meta.model_dump(mode="python"), **shop_updates}
                if "latitude" in shop_updates or "longitude" in shop_updates:
                    merged_shop.pop("geopoint", None)
                    merged_shop.pop("geohash", None)
                await firestore.create_shop_metadata(ShopMetadata.model_validate(merged_shop))

    vendor_id = updated.vendor_id or uid
    existing_vendor = await firestore.get_vendor(vendor_id)
    if existing_vendor is not None:
        vendor_updates: dict[str, object] = {"updated_at": utc_now().isoformat()}
        if "shopkeeper_name" in updates:
            vendor_updates["owner_name"] = updates["shopkeeper_name"]
        if "shop_name" in updates:
            vendor_updates["vendor_name"] = updates["shop_name"]
        for key in ("phone", "gst_no", "city", "latitude", "longitude", "preferred_channel", "contact_target"):
            if key in updates:
                vendor_updates[key] = updates[key]
        merged_vendor = {**existing_vendor.model_dump(mode="python"), **vendor_updates}
        if "latitude" in vendor_updates or "longitude" in vendor_updates:
            merged_vendor.pop("geopoint", None)
            merged_vendor.pop("geohash", None)
        await firestore.upsert_vendor(Vendor.model_validate(merged_vendor))

    return updated


@router.post(
    "/api/v1/shops",
    response_model=ShopResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_shop(payload: CreateShopRequest) -> ShopResponse:
    """Create a new shop tenant with a unique shop_id and optional starter inventory."""
    firestore = get_services().firestore
    with traced_span("shops.create", attributes={"city": payload.city}):
        if payload.shop_id:
            existing = await firestore.get_shop_metadata(payload.shop_id)
            if existing is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Shop '{payload.shop_id}' already exists",
                )
        shop_meta, seeded = await create_shop_for_owner(firestore, payload)
        return ShopResponse(shop=shop_meta, seeded_skus=seeded)


@router.get("/api/v1/shops/{shop_id}", response_model=ShopResponse)
async def get_shop(shop_id: str) -> ShopResponse:
    """Fetch shop tenant metadata (or default metadata for seeded demo shop)."""
    firestore = get_services().firestore
    shop_meta = await firestore.get_shop_metadata(shop_id)
    if shop_meta is not None:
        return ShopResponse(shop=shop_meta, seeded_skus=0)

    # Backwards compatibility for seeded shop_demo_01 without explicit shops/{id} metadata doc
    inventory = await firestore.list_inventory(shop_id)
    if inventory:
        settings = get_settings()
        return ShopResponse(
            shop=ShopMetadata(
                shop_id=shop_id,
                owner_uid="demo_owner",
                vendor_id="demo_owner",
                shopkeeper_name="Demo Shopkeeper",
                shop_name="Parchi Demo Kirana",
                phone="9830011223",
                email=settings.DEMO_SUPPLIER_EMAIL,
                gst_no=None,
                city=settings.DEFAULT_SHOP_CITY,
                preferred_language="hinglish",
                created_at=utc_now().isoformat(),
            ),
            seeded_skus=len(inventory),
        )

    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Shop '{shop_id}' not found")
