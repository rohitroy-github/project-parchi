"""REST routes for shop resale quotes and unified cross-shop/nearest supplier_quotes."""

from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, status

from app.config import get_logger, get_settings
from app.schemas.domain import (
    QuoteSellerInfo,
    SKU,
    ShopMetadata,
    SupplierQuote,
    slugify_identifier,
    utc_now,
)
from app.schemas.protocol import (
    ResaleQuoteCreateRequest,
    ResaleQuoteUpdateRequest,
    SupplierQuoteCreateRequest,
    SupplierQuotesListResponse,
)
from app.services.firestore_client import DocumentNotFoundError
from app.telemetry import traced_span
from app.tools import get_services

logger = get_logger(__name__)

router = APIRouter(tags=["quotes"])


async def _resolve_shop_context(shop_id: str) -> ShopMetadata:
    """Load ShopMetadata or provide a demo fallback for seeded shop_demo_01."""
    firestore = get_services().firestore
    shop_meta = await firestore.get_shop_metadata(shop_id)
    if shop_meta is not None:
        return shop_meta

    settings = get_settings()
    return ShopMetadata(
        shop_id=shop_id,
        owner_uid=f"owner_{shop_id}",
        vendor_id=f"owner_{shop_id}",
        shopkeeper_name="Shopkeeper",
        shop_name=shop_id,
        phone="",
        email="",
        city=settings.DEFAULT_SHOP_CITY,
    )


@router.get(
    "/api/v1/shops/{shop_id}/resale-quotes",
    response_model=SupplierQuotesListResponse,
)
async def list_shop_resale_quotes(shop_id: str) -> SupplierQuotesListResponse:
    """List all resale quotes owned by a shop (from shops/{shop_id}/resale_quotes)."""
    quotes = await get_services().firestore.list_shop_resale_quotes(shop_id)
    return SupplierQuotesListResponse(quotes=quotes, total_count=len(quotes))


@router.get(
    "/api/v1/shops/{shop_id}/resale-quotes/nearby",
    response_model=SupplierQuotesListResponse,
)
async def list_nearby_quotes_for_shop(
    shop_id: str,
    city: str | None = None,
    lat: float | None = Query(default=None, ge=-90.0, le=90.0),
    lng: float | None = Query(default=None, ge=-180.0, le=180.0),
    radius_km: float | None = Query(default=None, gt=0.0, le=500.0),
    article_id: str | None = None,
    sku_id: str | None = None,
    quote_status: str = Query(default="active", alias="status"),
    sort_by: Literal["price", "distance", "updated_at"] | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> SupplierQuotesListResponse:
    """Query cross-shop & independent-vendor quotes near a shop from unified supplier_quotes."""
    if (lat is None) != (lng is None):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both lat and lng query parameters must be provided together",
        )

    firestore = get_services().firestore
    shop_meta = await _resolve_shop_context(shop_id)

    resolved_lat = lat
    resolved_lng = lng
    if resolved_lat is None and radius_km is not None:
        resolved_lat = shop_meta.latitude
        resolved_lng = shop_meta.longitude

    resolved_city = city
    if resolved_city is None and resolved_lat is None:
        resolved_city = shop_meta.city

    resolved_sort: Literal["price", "distance", "updated_at"] = sort_by or (
        "distance" if resolved_lat is not None and resolved_lng is not None else "price"
    )
    resolved_article = article_id or sku_id

    with traced_span("quotes.nearby", attributes={"shop_id": shop_id, "city": resolved_city}):
        quotes = await firestore.query_supplier_quotes(
            city=resolved_city,
            latitude=resolved_lat,
            longitude=resolved_lng,
            radius_km=radius_km,
            status=quote_status,
            article_id=resolved_article,
            exclude_shop_id=shop_id,
            sort_by=resolved_sort,
            limit=limit,
        )
        return SupplierQuotesListResponse(quotes=quotes, total_count=len(quotes))


@router.post(
    "/api/v1/shops/{shop_id}/resale-quotes",
    response_model=SupplierQuote,
    status_code=status.HTTP_201_CREATED,
)
async def create_shop_resale_quote(
    shop_id: str,
    payload: ResaleQuoteCreateRequest,
) -> SupplierQuote:
    """Create a quote from an inventory article, atomically syncing resale_quotes and supplier_quotes."""
    firestore = get_services().firestore
    shop_meta = await _resolve_shop_context(shop_id)

    requested_article = (payload.article_id or payload.sku_id or "").strip()
    sku: SKU | None = None
    if requested_article:
        sku = await firestore.get_sku(shop_id, requested_article)
        if sku is None and payload.require_inventory_article:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Inventory article '{requested_article}' not found in shop '{shop_id}'",
            )
    elif payload.item.strip():
        sku, _ = await firestore.resolve_sku(shop_id, payload.item)

    if sku is not None:
        article_id = requested_article or sku.sku_id
        item_name = payload.item.strip() or sku.name
        unit = payload.unit.strip() or sku.unit
        supplier_price = (
            payload.supplier_price
            if payload.supplier_price is not None
            else (sku.last_cost_price if sku.last_cost_price > 0 else None)
        )
    else:
        article_id = requested_article or slugify_identifier(payload.item)
        item_name = payload.item.strip() or article_id
        unit = payload.unit.strip() or "unit"
        supplier_price = payload.supplier_price

    city = (payload.city or shop_meta.city).strip()
    latitude = payload.latitude if payload.latitude is not None else shop_meta.latitude
    longitude = payload.longitude if payload.longitude is not None else shop_meta.longitude
    owner_id = shop_meta.owner_uid
    vendor_id = shop_meta.vendor_id or shop_meta.owner_uid
    contact_target = (payload.contact_target or shop_meta.phone or "").strip()
    quote_id = (payload.quote_id or f"rq_{uuid.uuid4().hex[:12]}").strip()
    now = utc_now()

    quote = SupplierQuote(
        quote_id=quote_id,
        shop_id=shop_id,
        owner_id=owner_id,
        vendor_id=vendor_id,
        supplier_id=vendor_id,
        supplier_name=shop_meta.shop_name,
        source_type="shop_resale",
        article_id=article_id,
        sku_id=article_id,
        item=item_name,
        qty=payload.qty,
        unit=unit,
        price=payload.price,
        unit_price_inr=payload.price,
        supplier_price=supplier_price,
        note=payload.note.strip(),
        status=payload.status,
        city=city,
        latitude=latitude,
        longitude=longitude,
        preferred_channel=payload.preferred_channel,
        contact_target=contact_target,
        delivery_eta_days=payload.delivery_eta_days,
        credit_days=payload.credit_days,
        valid_date=payload.valid_date or now.date().isoformat(),
        seller=QuoteSellerInfo(
            vendor_id=vendor_id,
            user_id=owner_id,
            shop_id=shop_id,
            shop_name=shop_meta.shop_name,
            shopkeeper_name=shop_meta.shopkeeper_name,
            phone=shop_meta.phone,
            city=city,
            vendor_type="shopkeeper",
        ),
        created_at=now,
        updated_at=now,
    )

    with traced_span(
        "quotes.resale.create",
        attributes={"shop_id": shop_id, "quote_id": quote_id, "article_id": article_id},
    ):
        return await firestore.create_resale_quote_atomic(shop_id, quote)


@router.put(
    "/api/v1/shops/{shop_id}/resale-quotes/{quote_id}",
    response_model=SupplierQuote,
)
async def update_shop_resale_quote(
    shop_id: str,
    quote_id: str,
    payload: ResaleQuoteUpdateRequest,
) -> SupplierQuote:
    """Atomically update an existing quote in both shops/{shop_id}/resale_quotes and supplier_quotes."""
    updates = payload.model_dump(exclude_unset=True)
    if "item" in updates and isinstance(updates["item"], str):
        updates["item"] = updates["item"].strip()
    if "note" in updates and isinstance(updates["note"], str):
        updates["note"] = updates["note"].strip()
    if "city" in updates and isinstance(updates["city"], str):
        updates["city"] = updates["city"].strip()

    try:
        return await get_services().firestore.update_resale_quote_atomic(
            shop_id, quote_id, updates
        )
    except DocumentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.delete(
    "/api/v1/shops/{shop_id}/resale-quotes/{quote_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_shop_resale_quote(shop_id: str, quote_id: str) -> Response:
    """Atomically delete a quote from both shops/{shop_id}/resale_quotes and supplier_quotes."""
    deleted = await get_services().firestore.delete_resale_quote_atomic(shop_id, quote_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Resale quote '{quote_id}' not found in shop '{shop_id}'",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Top-Level Unified supplier_quotes Routes (No shop_id or owner_id required) ---


@router.get(
    "/api/v1/supplier-quotes",
    response_model=SupplierQuotesListResponse,
)
async def query_unified_supplier_quotes(
    city: str | None = None,
    lat: float | None = Query(default=None, ge=-90.0, le=90.0),
    lng: float | None = Query(default=None, ge=-180.0, le=180.0),
    radius_km: float | None = Query(default=None, gt=0.0, le=500.0),
    quote_status: str | None = Query(default="active", alias="status"),
    article_id: str | None = None,
    sku_id: str | None = None,
    source_type: Literal["shop_resale", "independent_vendor"] | None = None,
    exclude_shop_id: str | None = None,
    min_price: float | None = Query(default=None, ge=0.0),
    max_price: float | None = Query(default=None, ge=0.0),
    sort_by: Literal["price", "distance", "updated_at"] | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> SupplierQuotesListResponse:
    """Query top-level supplier_quotes across all shops and independent vendors."""
    if (lat is None) != (lng is None):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Both lat and lng query parameters must be provided together",
        )
    resolved_sort: Literal["price", "distance", "updated_at"] = sort_by or (
        "distance" if lat is not None and lng is not None else "price"
    )
    quotes = await get_services().firestore.query_supplier_quotes(
        city=city,
        latitude=lat,
        longitude=lng,
        radius_km=radius_km,
        status=quote_status,
        article_id=article_id or sku_id,
        source_type=source_type,
        exclude_shop_id=exclude_shop_id,
        min_price=min_price,
        max_price=max_price,
        sort_by=resolved_sort,
        limit=limit,
    )
    return SupplierQuotesListResponse(quotes=quotes, total_count=len(quotes))


@router.get(
    "/api/v1/supplier-quotes/nearest",
    response_model=SupplierQuotesListResponse,
)
async def query_nearest_supplier_quotes(
    lat: float = Query(ge=-90.0, le=90.0),
    lng: float = Query(ge=-180.0, le=180.0),
    radius_km: float = Query(default=25.0, gt=0.0, le=500.0),
    city: str | None = None,
    article_id: str | None = None,
    sku_id: str | None = None,
    quote_status: str | None = Query(default="active", alias="status"),
    exclude_shop_id: str | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> SupplierQuotesListResponse:
    """Find nearest active supplier_quotes around (lat, lng) using geohash + Haversine distance."""
    quotes = await get_services().firestore.query_supplier_quotes(
        city=city,
        latitude=lat,
        longitude=lng,
        radius_km=radius_km,
        status=quote_status,
        article_id=article_id or sku_id,
        exclude_shop_id=exclude_shop_id,
        sort_by="distance",
        limit=limit,
    )
    return SupplierQuotesListResponse(quotes=quotes, total_count=len(quotes))


@router.get("/api/v1/supplier-quotes/{quote_id}", response_model=SupplierQuote)
async def get_unified_supplier_quote(quote_id: str) -> SupplierQuote:
    """Fetch a single quote from top-level supplier_quotes/{quote_id}."""
    quote = await get_services().firestore.get_supplier_quote(quote_id)
    if quote is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Supplier quote '{quote_id}' not found",
        )
    return quote


@router.post(
    "/api/v1/supplier-quotes",
    response_model=SupplierQuote,
    status_code=status.HTTP_201_CREATED,
)
async def create_unified_supplier_quote(
    payload: SupplierQuoteCreateRequest,
) -> SupplierQuote:
    """Create a quote in top-level supplier_quotes (independent vendor or shop-synced)."""
    if payload.shop_id:
        resale_req = ResaleQuoteCreateRequest(
            quote_id=payload.quote_id,
            article_id=payload.article_id,
            sku_id=payload.sku_id,
            item=payload.item,
            qty=payload.qty,
            unit=payload.unit,
            price=payload.price,
            supplier_price=payload.supplier_price,
            note=payload.note,
            status=payload.status,
            city=payload.city or None,
            latitude=payload.latitude,
            longitude=payload.longitude,
            preferred_channel=payload.preferred_channel,
            contact_target=payload.contact_target or None,
            delivery_eta_days=payload.delivery_eta_days,
            credit_days=payload.credit_days,
            valid_date=payload.valid_date,
        )
        return await create_shop_resale_quote(payload.shop_id, resale_req)

    firestore = get_services().firestore
    vendor = await firestore.get_vendor(payload.vendor_id) if payload.vendor_id else None
    quote_id = (payload.quote_id or f"sq_{uuid.uuid4().hex[:12]}").strip()
    article_id = (
        payload.article_id or payload.sku_id or slugify_identifier(payload.item)
    ).strip()
    item_name = payload.item.strip() or article_id

    city = payload.city.strip() or (vendor.city if vendor else "")
    lat = payload.latitude if payload.latitude is not None else (vendor.latitude if vendor else None)
    lng = payload.longitude if payload.longitude is not None else (vendor.longitude if vendor else None)
    vendor_id = (payload.vendor_id or (vendor.vendor_id if vendor else "") or slugify_identifier(payload.supplier_name or "independent_vendor")).strip()
    supplier_name = payload.supplier_name.strip() or (vendor.vendor_name if vendor else vendor_id)
    contact_target = payload.contact_target.strip() or (vendor.contact_target if vendor else "")
    owner_id = payload.owner_id or (vendor.user_id if vendor else None)
    now = utc_now()

    quote = SupplierQuote(
        quote_id=quote_id,
        shop_id=None,
        owner_id=owner_id,
        vendor_id=vendor_id,
        supplier_id=vendor_id,
        supplier_name=supplier_name,
        source_type="independent_vendor",
        article_id=article_id,
        sku_id=article_id,
        item=item_name,
        qty=payload.qty,
        unit=payload.unit.strip() or "unit",
        price=payload.price,
        unit_price_inr=payload.price,
        supplier_price=payload.supplier_price,
        note=payload.note.strip(),
        status=payload.status,
        city=city,
        latitude=lat,
        longitude=lng,
        preferred_channel=payload.preferred_channel,
        contact_target=contact_target,
        delivery_eta_days=payload.delivery_eta_days,
        credit_days=payload.credit_days,
        valid_date=payload.valid_date or now.date().isoformat(),
        seller=QuoteSellerInfo(
            vendor_id=vendor_id,
            user_id=owner_id,
            shop_id=None,
            shop_name=supplier_name,
            shopkeeper_name=vendor.owner_name if vendor else "",
            phone=vendor.phone if vendor else contact_target,
            city=city,
            vendor_type="independent",
        ),
        created_at=now,
        updated_at=now,
    )
    return await firestore.upsert_supplier_quote(quote)


@router.put("/api/v1/supplier-quotes/{quote_id}", response_model=SupplierQuote)
async def update_unified_supplier_quote(
    quote_id: str,
    payload: ResaleQuoteUpdateRequest,
) -> SupplierQuote:
    """Update a quote in supplier_quotes (automatically syncing resale_quotes if shop-owned)."""
    updates = payload.model_dump(exclude_unset=True)
    try:
        return await get_services().firestore.update_supplier_quote_atomic(quote_id, updates)
    except DocumentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.delete(
    "/api/v1/supplier-quotes/{quote_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_unified_supplier_quote(quote_id: str) -> Response:
    """Delete a quote from supplier_quotes (automatically syncing resale_quotes if shop-owned)."""
    deleted = await get_services().firestore.delete_supplier_quote_atomic(quote_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Supplier quote '{quote_id}' not found",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
