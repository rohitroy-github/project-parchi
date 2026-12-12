"""REST routes for shopkeeper payable khata accounts (suppliers & peer shopkeepers)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response, status

from app.config import get_logger
from app.schemas.domain import KhataPartyType, KhataUser, slugify_identifier, utc_now
from app.schemas.protocol import (
    KhataEntriesListResponse,
    KhataEntryCreateRequest,
    KhataEntryResponse,
    KhataUserUpsertRequest,
    KhataUsersListResponse,
)
from app.services.firestore_client import DocumentNotFoundError
from app.telemetry import traced_span
from app.tools import get_services

logger = get_logger(__name__)

router = APIRouter(tags=["khata"])


@router.get("/api/v1/shops/{shop_id}/khata", response_model=KhataUsersListResponse)
async def list_khata_users(
    shop_id: str,
    party_type: KhataPartyType | None = None,
) -> KhataUsersListResponse:
    """List all supplier/shopkeeper debt accounts owed by a shop."""
    users = await get_services().firestore.list_khata_users(shop_id, party_type=party_type)
    users.sort(key=lambda u: u.user_id)
    total_payable = round(sum(u.balance_due_inr for u in users), 2)
    return KhataUsersListResponse(
        shop_id=shop_id,
        users=users,
        total_count=len(users),
        total_payable_inr=total_payable,
    )


@router.post(
    "/api/v1/shops/{shop_id}/khata",
    response_model=KhataUser,
    status_code=status.HTTP_201_CREATED,
)
async def upsert_khata_user(
    shop_id: str,
    payload: KhataUserUpsertRequest,
) -> KhataUser:
    """Create or update a supplier/shopkeeper debt account under shops/{shop_id}/khata/{user_id}."""
    firestore = get_services().firestore
    user_id = (
        payload.user_id.strip()
        if payload.user_id and payload.user_id.strip()
        else slugify_identifier(payload.user_name, fallback="supplier")
    )
    aliases = list(
        dict.fromkeys(
            [
                payload.user_name.strip().lower(),
                *(a.strip().lower() for a in payload.aliases if a.strip()),
            ]
        )
    )
    user = KhataUser(
        user_id=user_id,
        user_name=payload.user_name.strip(),
        aliases=aliases,
        phone=payload.phone.strip(),
        party_type=payload.party_type,
        shop_id=payload.shop_id,
        balance_due_inr=round(float(payload.balance_due_inr), 2),
        updated_at=utc_now(),
    )
    return await firestore.upsert_khata_user(shop_id, user)


@router.get("/api/v1/shops/{shop_id}/khata/{user_id}", response_model=KhataUser)
async def get_khata_user(shop_id: str, user_id: str) -> KhataUser:
    """Fetch a single supplier/shopkeeper debt account."""
    khata_user = await get_services().firestore.get_khata_user(shop_id, user_id)
    if khata_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Khata account '{user_id}' not found in shop '{shop_id}'",
        )
    return khata_user


@router.delete(
    "/api/v1/shops/{shop_id}/khata/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_khata_user(shop_id: str, user_id: str) -> Response:
    """Delete a supplier/shopkeeper debt account and its ledger entries."""
    deleted = await get_services().firestore.delete_khata_user(shop_id, user_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Khata account '{user_id}' not found in shop '{shop_id}'",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/api/v1/shops/{shop_id}/khata/{user_id}/entries",
    response_model=KhataEntriesListResponse,
)
async def list_khata_entries(shop_id: str, user_id: str) -> KhataEntriesListResponse:
    """List debt/repayment entries under shops/{shop_id}/khata/{user_id}/entries."""
    firestore = get_services().firestore
    khata_user = await firestore.get_khata_user(shop_id, user_id)
    if khata_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Khata account '{user_id}' not found in shop '{shop_id}'",
        )
    entries = await firestore.list_khata_entries(shop_id, user_id)
    return KhataEntriesListResponse(
        shop_id=shop_id,
        user_id=user_id,
        entries=entries,
        total_count=len(entries),
    )


@router.post(
    "/api/v1/shops/{shop_id}/khata/{user_id}/entries",
    response_model=KhataEntryResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_khata_entry(
    shop_id: str,
    user_id: str,
    payload: KhataEntryCreateRequest,
) -> KhataEntryResponse:
    """Atomically record debt taken ('credit') or repaid ('payment') to a supplier/shopkeeper."""
    services = get_services()
    with traced_span(
        "khata.create_entry",
        attributes={"shop_id": shop_id, "user_id": user_id, "entry_type": payload.entry_type},
    ):
        try:
            updated_user, entry = await services.firestore.record_khata_entry_atomic(
                shop_id=shop_id,
                user_id=user_id,
                amount_inr=payload.amount_inr,
                entry_type=payload.entry_type,
                note=payload.note.strip(),
            )
        except DocumentNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

        await services.pubsub.publish_event(
            "khata.updated",
            shop_id,
            {
                "user_id": updated_user.user_id,
                "user_name": updated_user.user_name,
                "party_type": updated_user.party_type,
                "entry_id": entry.entry_id,
                "entry_type": entry.entry_type,
                "amount_inr": entry.amount_inr,
                "balance_due_inr": updated_user.balance_due_inr,
                "note": entry.note,
            },
        )
        return KhataEntryResponse(shop_id=shop_id, user=updated_user, entry=entry)
