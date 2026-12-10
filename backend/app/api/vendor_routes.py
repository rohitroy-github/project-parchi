"""REST routes for shopkeeper-vendors and independent vendors."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException, Query, status

from app.schemas.domain import Vendor, VendorType, slugify_identifier, utc_now
from app.schemas.protocol import (
    VendorCreateRequest,
    VendorResponse,
    VendorUpdateRequest,
    VendorsListResponse,
)
from app.tools import get_services

router = APIRouter(tags=["vendors"])


@router.post(
    "/api/v1/vendors",
    response_model=VendorResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_vendor(payload: VendorCreateRequest) -> VendorResponse:
    """Create a standalone vendor (independent without a shop, or linked to a shop)."""
    firestore = get_services().firestore
    vendor_id = (
        payload.vendor_id.strip()
        if payload.vendor_id and payload.vendor_id.strip()
        else f"vnd_{slugify_identifier(payload.vendor_name, fallback='vendor')[:20]}_{uuid.uuid4().hex[:6]}"
    )
    now_iso = utc_now().isoformat()
    vendor = Vendor(
        vendor_id=vendor_id,
        user_id=payload.user_id,
        shop_id=payload.shop_id,
        vendor_type="shopkeeper" if payload.shop_id else payload.vendor_type,
        vendor_name=payload.vendor_name.strip(),
        owner_name=payload.owner_name.strip(),
        phone=payload.phone.strip(),
        email=payload.email.strip(),
        gst_no=payload.gst_no,
        city=payload.city.strip(),
        latitude=payload.latitude,
        longitude=payload.longitude,
        preferred_channel=payload.preferred_channel,
        contact_target=payload.contact_target.strip() or payload.phone.strip() or payload.email.strip(),
        active=True,
        created_at=now_iso,
        updated_at=now_iso,
    )
    saved = await firestore.upsert_vendor(vendor)
    return VendorResponse(vendor=saved)


@router.get("/api/v1/vendors", response_model=VendorsListResponse)
async def list_vendors(
    city: str | None = None,
    vendor_type: VendorType | None = None,
    lat: float | None = Query(default=None, ge=-90.0, le=90.0),
    lng: float | None = Query(default=None, ge=-180.0, le=180.0),
    radius_km: float | None = Query(default=None, gt=0.0, le=500.0),
) -> VendorsListResponse:
    """List shopkeeper-vendors and independent vendors filtered by city, type, or location."""
    if (lat is None) != (lng is None):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both lat and lng query parameters must be provided together",
        )
    vendors = await get_services().firestore.list_vendors(
        city=city,
        vendor_type=vendor_type,
        latitude=lat,
        longitude=lng,
        radius_km=radius_km,
    )
    return VendorsListResponse(vendors=vendors, total_count=len(vendors))


@router.get("/api/v1/vendors/{vendor_id}", response_model=VendorResponse)
async def get_vendor(vendor_id: str) -> VendorResponse:
    """Fetch a vendor profile by vendor_id."""
    vendor = await get_services().firestore.get_vendor(vendor_id)
    if vendor is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Vendor '{vendor_id}' not found",
        )
    return VendorResponse(vendor=vendor)


@router.put("/api/v1/vendors/{vendor_id}", response_model=VendorResponse)
async def update_vendor(vendor_id: str, payload: VendorUpdateRequest) -> VendorResponse:
    """Update a vendor profile and recompute normalized_city/geopoint/geohash."""
    firestore = get_services().firestore
    existing = await firestore.get_vendor(vendor_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Vendor '{vendor_id}' not found",
        )
    updates = payload.model_dump(exclude_unset=True)
    updates["updated_at"] = utc_now().isoformat()
    merged = {**existing.model_dump(mode="python"), **updates}
    if "latitude" in updates or "longitude" in updates:
        merged.pop("geopoint", None)
        merged.pop("geohash", None)
    updated = Vendor.model_validate(merged)
    saved = await firestore.upsert_vendor(updated)
    return VendorResponse(vendor=saved)
