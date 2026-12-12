"""REST routes for shopkeeper excess-stock resale quotes and unified cross-shop discovery."""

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
    utc_now,
)
from app.schemas.protocol import (
    ResaleQuoteCreateRequest,
    ResaleQuoteUpdateRequest,
    SupplierQuotesListResponse,
)
from app.services.firestore_client import DocumentNotFoundError, InsufficientStockError
from app.telemetry import traced_span
from app.tools import get_services

logger = get_logger(__name__)

router = APIRouter(tags=["quotes"])

_UNIT_SYNONYMS: dict[str, str] = {
    "kg": "kg",
    "kgs": "kg",
    "kilogram": "kg",
    "kilograms": "kg",
    "l": "L",
    "ltr": "L",
    "litre": "L",
    "litres": "L",
    "liter": "L",
    "liters": "L",
    "packet": "packet",
    "packets": "packet",
    "pack": "packet",
    "packs": "packet",
    "pkt": "packet",
    "pkts": "packet",
    "piece": "piece",
    "pieces": "piece",
    "pc": "piece",
    "pcs": "piece",
}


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
        shopkeeper_name="Shopkeeper",
        shop_name=shop_id,
        phone="",
        email="",
        city=settings.DEFAULT_SHOP_CITY,
    )


def _resolve_quote_unit(requested_unit: str | None, sku: SKU) -> str:
    """Resolve quote unit from inventory SKU and reject incompatible units."""
    if requested_unit is None or not requested_unit.strip():
        return sku.unit
    cleaned = requested_unit.strip()
    normalized = _UNIT_SYNONYMS.get(cleaned.lower(), cleaned)
    if normalized != sku.unit:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Unit '{cleaned}' does not match inventory SKU '{sku.sku_id}' "
                f"unit '{sku.unit}'"
            ),
        )
    return normalized


@router.get(
    "/api/v1/shops/{shop_id}/resale-quotes",
    response_model=SupplierQuotesListResponse,
)
async def list_shop_resale_quotes(shop_id: str) -> SupplierQuotesListResponse:
    """List all excess-stock resale quotes owned by a shop."""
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
    """Query excess-stock offers from other shops near a shopkeeper."""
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
    """List excess stock from the shop's inventory for sale to other shopkeepers."""
    firestore = get_services().firestore
    shop_meta = await _resolve_shop_context(shop_id)

    requested_sku = (payload.sku_id or payload.article_id or "").strip()
    sku: SKU | None = None
    if requested_sku:
        sku = await firestore.get_sku(shop_id, requested_sku)
        if sku is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Inventory SKU '{requested_sku}' not found in shop '{shop_id}'",
            )
    elif payload.item.strip():
        sku, _ = await firestore.resolve_sku(shop_id, payload.item)
        if sku is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"No matching inventory SKU found for '{payload.item.strip()}' in shop '{shop_id}'",
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Either sku_id/article_id or item must be provided",
        )

    unit = _resolve_quote_unit(payload.unit, sku)
    item_name = payload.item.strip() or sku.name
    supplier_price = (
        payload.supplier_price
        if payload.supplier_price is not None
        else (sku.last_cost_price if sku.last_cost_price > 0 else None)
    )

    city = (payload.city or shop_meta.city).strip()
    latitude = payload.latitude if payload.latitude is not None else shop_meta.latitude
    longitude = payload.longitude if payload.longitude is not None else shop_meta.longitude
    owner_id = shop_meta.owner_uid
    contact_target = (payload.contact_target or shop_meta.phone or "").strip()
    quote_id = (payload.quote_id or f"rq_{uuid.uuid4().hex[:12]}").strip()
    now = utc_now()

    quote = SupplierQuote(
        quote_id=quote_id,
        shop_id=shop_id,
        owner_id=owner_id,
        supplier_id=shop_id,
        supplier_name=shop_meta.shop_name,
        source_type="shop_resale",
        article_id=sku.sku_id,
        sku_id=sku.sku_id,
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
            user_id=owner_id,
            shop_id=shop_id,
            shop_name=shop_meta.shop_name,
            shopkeeper_name=shop_meta.shopkeeper_name,
            phone=shop_meta.phone,
            city=city,
        ),
        created_at=now,
        updated_at=now,
    )

    with traced_span(
        "quotes.resale.create",
        attributes={"shop_id": shop_id, "quote_id": quote_id, "sku_id": sku.sku_id},
    ):
        try:
            return await firestore.create_resale_quote_from_inventory_atomic(shop_id, quote)
        except DocumentNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
        except InsufficientStockError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.put(
    "/api/v1/shops/{shop_id}/resale-quotes/{quote_id}",
    response_model=SupplierQuote,
)
async def update_shop_resale_quote(
    shop_id: str,
    quote_id: str,
    payload: ResaleQuoteUpdateRequest,
) -> SupplierQuote:
    """Atomically update a shop's resale quote and sync inventory/supplier_quotes."""
    services = get_services()
    firestore = services.firestore

    existing = await firestore.get_resale_quote(shop_id, quote_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Resale quote '{quote_id}' not found in shop '{shop_id}'",
        )

    updates = payload.model_dump(exclude_unset=True)
    if "item" in updates and isinstance(updates["item"], str):
        updates["item"] = updates["item"].strip()
    if "note" in updates and isinstance(updates["note"], str):
        updates["note"] = updates["note"].strip()
    if "city" in updates and isinstance(updates["city"], str):
        updates["city"] = updates["city"].strip()

    target_sku_id = str(
        updates.get("sku_id") or updates.get("article_id") or existing.sku_id or existing.article_id
    ).strip()
    target_sku = await firestore.get_sku(shop_id, target_sku_id)
    if target_sku is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Inventory SKU '{target_sku_id}' not found in shop '{shop_id}'",
        )
    if "unit" in updates:
        updates["unit"] = _resolve_quote_unit(updates["unit"], target_sku)

    try:
        updated, changed_sku, stock_delta = await firestore.update_resale_quote_from_inventory_atomic(
            shop_id, quote_id, updates
        )
    except DocumentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except InsufficientStockError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    if stock_delta != 0.0 and changed_sku is not None:
        await services.pubsub.publish_event(
            "inventory.updated",
            shop_id,
            {
                "sku_id": changed_sku.sku_id,
                "sku_name": changed_sku.name,
                "qty_delta": stock_delta,
                "new_qty": changed_sku.current_qty,
                "unit": changed_sku.unit,
                "unit_price_inr": changed_sku.last_cost_price,
                "reason": f"resale_quote:{quote_id}",
            },
        )
    return updated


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


# --- Cross-Shop Read-Only Discovery Routes (Shopkeeper Offers Only) ---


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
    exclude_shop_id: str | None = None,
    min_price: float | None = Query(default=None, ge=0.0),
    max_price: float | None = Query(default=None, ge=0.0),
    sort_by: Literal["price", "distance", "updated_at"] | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> SupplierQuotesListResponse:
    """Query cross-shop excess-stock offers in top-level supplier_quotes."""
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
    """Find nearest active peer-shop offers around (lat, lng) using geohash + Haversine distance."""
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
    """Fetch a single shop resale quote from top-level supplier_quotes/{quote_id}."""
    quote = await get_services().firestore.get_supplier_quote(quote_id)
    if quote is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Supplier quote '{quote_id}' not found",
        )
    return quote
