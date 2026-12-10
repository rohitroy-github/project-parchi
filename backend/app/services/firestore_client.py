"""Cloud Firestore repository with Hinglish alias matching, unified quotes, and atomic transactions."""

from __future__ import annotations

import asyncio
import copy
import difflib
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable, Literal

from app.config import Settings, get_logger, get_settings
from app.schemas.domain import (
    AuthAccountRecord,
    ConfirmedOrder,
    Invoice,
    KhataEntry,
    KhataEntryType,
    KhataUser,
    OrderDraft,
    SKU,
    ShopMetadata,
    ShopProfile,
    SupplierQuote,
    Vendor,
)
from app.services.geo import geohash_query_prefixes, haversine_km, normalize_city

logger = get_logger(__name__)

try:
    from rapidfuzz import fuzz as _rapidfuzz_fuzz

    _HAS_RAPIDFUZZ = True
except ImportError:  # pragma: no cover - fallback when rapidfuzz is absent
    _rapidfuzz_fuzz = None
    _HAS_RAPIDFUZZ = False

try:
    from google.api_core import exceptions as gcp_exceptions
    from google.cloud import firestore as gcp_firestore

    _HAS_FIRESTORE = True
except ImportError:  # pragma: no cover - fallback for local unit testing
    gcp_exceptions = None  # type: ignore[assignment]
    gcp_firestore = None  # type: ignore[assignment]
    _HAS_FIRESTORE = False


class DocumentNotFoundError(LookupError):
    """Raised when a requested Firestore document does not exist."""


class DraftStateError(ValueError):
    """Raised when an order draft cannot transition from its current state."""


class DraftExpiredError(DraftStateError):
    """Raised when attempting to confirm an expired order draft."""


class EmailAlreadyExistsError(ValueError):
    """Raised when registering an email that already has an account."""


def normalize_hinglish_text(text: str) -> str:
    """Normalize Hinglish/English query text for alias matching."""
    cleaned = text.strip().lower()
    cleaned = re.sub(r"(\d+)\s+(kg|g|gm|l|ltr|litre|liter|ml|pc|pcs|packet|pkt)\b", r"\1\2", cleaned)
    cleaned = re.sub(r"[^a-z0-9\s]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def phonetic_normalize_hinglish(text: str) -> str:
    """Collapse common Hindi-to-Latin transliteration variations (aa->a, ee->i, oo->u)."""
    norm = normalize_hinglish_text(text)
    if not norm:
        return ""
    tokens: list[str] = []
    for tok in norm.split():
        tok = re.sub(r"aa+", "a", tok)
        tok = re.sub(r"ee+", "i", tok)
        tok = re.sub(r"oo+", "u", tok)
        tok = tok.replace("ph", "f")
        tok = re.sub(r"(.)\1+", r"\1", tok)
        tokens.append(tok)
    return " ".join(tokens)


def _fuzzy_similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    if _HAS_RAPIDFUZZ and _rapidfuzz_fuzz is not None:
        return float(
            max(
                _rapidfuzz_fuzz.WRatio(a, b),
                _rapidfuzz_fuzz.token_set_ratio(a, b),
            )
        )
    return difflib.SequenceMatcher(None, a, b).ratio() * 100.0


def _score_candidate(query: str, item_id: str, primary_name: str, aliases: list[str]) -> float:
    """Compute best Hinglish match score (0..100) for a candidate item."""
    q_norm = normalize_hinglish_text(query)
    if not q_norm:
        return 0.0
    q_phon = phonetic_normalize_hinglish(q_norm)

    id_norm = normalize_hinglish_text(item_id)
    name_norm = normalize_hinglish_text(primary_name)
    alias_norms = [normalize_hinglish_text(a) for a in aliases if a and a.strip()]

    # Tier 1: Exact normalized matches
    if q_norm == id_norm or q_norm in alias_norms:
        return 100.0
    if q_norm == name_norm:
        return 99.0

    # Tier 2: Exact phonetic transliteration matches (e.g., chini <-> cheeni, aata <-> atta)
    name_phon = phonetic_normalize_hinglish(name_norm)
    alias_phons = [phonetic_normalize_hinglish(a) for a in alias_norms]
    if q_phon and (q_phon in alias_phons or q_phon == name_phon):
        return 95.0

    # Tier 3: Substring token containment for multi-word names/aliases (avoid tiny <3 char noise)
    best = 0.0
    q_tokens = set(q_norm.split())
    for cand in [name_norm, *alias_norms]:
        if not cand:
            continue
        cand_tokens = set(cand.split())
        if q_tokens and q_tokens.issubset(cand_tokens):
            coverage = len(q_tokens) / max(len(cand_tokens), 1)
            best = max(best, 85.0 + 10.0 * coverage)
        if cand_tokens and cand_tokens.issubset(q_tokens) and len(cand) >= 3:
            coverage = len(cand_tokens) / max(len(q_tokens), 1)
            best = max(best, 82.0 + 10.0 * coverage)

    # Tier 4: Fuzzy similarity on both raw normalized and phonetic forms
    for cand in [name_norm, *alias_norms]:
        score = _fuzzy_similarity(q_norm, cand)
        if len(q_norm) >= 3:
            best = max(best, score * 0.92)

    for cand_phon in [name_phon, *alias_phons]:
        if cand_phon and len(q_phon) >= 3:
            score = _fuzzy_similarity(q_phon, cand_phon)
            best = max(best, score * 0.90)

    return min(best, 100.0)


def match_sku_from_list(
    query: str,
    skus: Iterable[SKU],
    min_score: float = 72.0,
) -> tuple[SKU | None, float]:
    """Match a Hinglish/English item query against a list of SKUs."""
    best_sku: SKU | None = None
    best_score = 0.0
    for sku in skus:
        score = _score_candidate(query, sku.sku_id, sku.name, sku.aliases)
        if score > best_score or (
            score == best_score and best_sku is not None and sku.sku_id < best_sku.sku_id
        ):
            best_score = score
            best_sku = sku
    if best_sku is None or best_score < min_score:
        return None, 0.0
    return best_sku, round(best_score, 2)


def match_khata_user_from_list(
    query: str,
    users: Iterable[KhataUser],
    min_score: float = 72.0,
) -> tuple[KhataUser | None, float]:
    """Match a Hinglish/English counterparty name query against a list of KhataUsers."""
    best_user: KhataUser | None = None
    best_score = 0.0
    for user in users:
        score = _score_candidate(
            query,
            user.user_id,
            user.user_name,
            user.aliases,
        )
        if score > best_score or (
            score == best_score
            and best_user is not None
            and user.user_id < best_user.user_id
        ):
            best_score = score
            best_user = user
    if best_user is None or best_score < min_score:
        return None, 0.0
    return best_user, round(best_score, 2)


match_customer_from_list = match_khata_user_from_list


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _to_firestore_geo_payload(data: dict[str, Any]) -> dict[str, Any]:
    """Convert a serialized dict's `geopoint` into native Firestore GeoPoint when available."""
    payload = dict(data)
    gp = payload.get("geopoint")
    if isinstance(gp, dict) and _HAS_FIRESTORE and gcp_firestore is not None:
        lat = gp.get("latitude")
        lng = gp.get("longitude")
        if lat is not None and lng is not None:
            payload["geopoint"] = gcp_firestore.GeoPoint(float(lat), float(lng))
    return payload


def _is_failed_precondition(exc: Exception) -> bool:
    return bool(
        gcp_exceptions is not None
        and isinstance(exc, gcp_exceptions.FailedPrecondition)
    )


class _InMemoryShopStore:
    """Thread/async-safe in-memory Firestore emulator for LOCAL_DEV and unit tests."""

    def __init__(self) -> None:
        self.shops: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
        self.khata_entries: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
        self.supplier_quotes: dict[str, dict[str, Any]] = {}
        self.vendors: dict[str, dict[str, Any]] = {}
        self.auth_accounts: dict[str, dict[str, Any]] = {}
        self.users: dict[str, dict[str, Any]] = {}
        self.shop_metadata: dict[str, dict[str, Any]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def lock_for(self, key: str) -> asyncio.Lock:
        if key not in self._locks:
            self._locks[key] = asyncio.Lock()
        return self._locks[key]

    def collection(self, shop_id: str, name: str) -> dict[str, dict[str, Any]]:
        shop = self.shops.setdefault(shop_id, {})
        return shop.setdefault(name, {})

    def entries_collection(self, shop_id: str, user_id: str) -> dict[str, dict[str, Any]]:
        shop_entries = self.khata_entries.setdefault(shop_id, {})
        return shop_entries.setdefault(user_id, {})


class FirestoreClient:
    """Async repository for Parchi Firestore collections and atomic transactions."""

    def __init__(
        self,
        settings: Settings | None = None,
        use_in_memory: bool | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        if use_in_memory is None:
            self.use_in_memory = self.settings.LOCAL_DEV or not _HAS_FIRESTORE
        else:
            self.use_in_memory = use_in_memory

        self._memory = _InMemoryShopStore() if self.use_in_memory else None
        self._db: Any | None = None

    def _get_db(self) -> Any:
        if self._db is None:
            if not _HAS_FIRESTORE or gcp_firestore is None:
                raise RuntimeError("google-cloud-firestore is not installed")
            self._db = gcp_firestore.AsyncClient(
                project=self.settings.GCP_PROJECT_ID,
                database=self.settings.FIRESTORE_DATABASE,
            )
        return self._db

    def _shop_ref(self, shop_id: str) -> Any:
        return self._get_db().collection("shops").document(shop_id)

    def _supplier_quotes_col(self) -> Any:
        return self._get_db().collection("supplier_quotes")

    def _vendors_col(self) -> Any:
        return self._get_db().collection("vendors")

    # --- Inventory Operations ---

    async def upsert_sku(self, shop_id: str, sku: SKU) -> SKU:
        """Create or overwrite an inventory SKU document idempotently."""
        data = sku.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "inventory")[sku.sku_id] = data
            return sku

        await self._shop_ref(shop_id).collection("inventory").document(sku.sku_id).set(data)
        return sku

    async def get_sku(self, shop_id: str, sku_id: str) -> SKU | None:
        """Fetch a single SKU by exact sku_id."""
        if self._memory is not None:
            raw = self._memory.collection(shop_id, "inventory").get(sku_id)
            return SKU.model_validate(raw) if raw else None

        snap = await self._shop_ref(shop_id).collection("inventory").document(sku_id).get()
        if not snap.exists:
            return None
        return SKU.model_validate(snap.to_dict())

    async def list_inventory(self, shop_id: str) -> list[SKU]:
        """List all SKUs for a shop."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "inventory").values()
            return [SKU.model_validate(doc) for doc in docs]

        snaps = self._shop_ref(shop_id).collection("inventory").stream()
        return [SKU.model_validate(snap.to_dict()) async for snap in snaps]

    async def resolve_sku(
        self,
        shop_id: str,
        item_query: str,
        min_score: float = 72.0,
    ) -> tuple[SKU | None, float]:
        """Resolve a Hinglish or English query to the best-matching SKU."""
        skus = await self.list_inventory(shop_id)
        return match_sku_from_list(item_query, skus, min_score=min_score)

    async def update_stock_atomic(
        self,
        shop_id: str,
        sku_id: str,
        qty_delta: float,
        reason: str = "",
        last_cost_price: float | None = None,
        last_supplier_id: str | None = None,
        last_supplier_name: str | None = None,
    ) -> SKU:
        """Atomically update SKU quantity and recompute days_left in a transaction."""
        now = datetime.now(timezone.utc)

        def _apply_update(raw: dict[str, Any]) -> dict[str, Any]:
            sku = SKU.model_validate(raw)
            new_qty = max(0.0, round(sku.current_qty + qty_delta, 4))
            if sku.avg_daily_burn > 0:
                days_left = round(new_qty / sku.avg_daily_burn, 2)
            else:
                days_left = sku.days_left

            updates: dict[str, Any] = {
                "current_qty": new_qty,
                "days_left": days_left,
                "updated_at": now,
            }
            if last_cost_price is not None:
                updates["last_cost_price"] = float(last_cost_price)
            if last_supplier_id is not None:
                updates["last_supplier_id"] = last_supplier_id
            if last_supplier_name is not None:
                updates["last_supplier_name"] = last_supplier_name

            updated = sku.model_copy(update=updates)
            return updated.model_dump(mode="python")

        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                inv = self._memory.collection(shop_id, "inventory")
                if sku_id not in inv:
                    raise DocumentNotFoundError(f"SKU '{sku_id}' not found in shop '{shop_id}'")
                updated_data = _apply_update(inv[sku_id])
                inv[sku_id] = updated_data
                logger.info(
                    "Stock updated atomically (in-memory)",
                    extra={
                        "shop_id": shop_id,
                        "sku_id": sku_id,
                        "qty_delta": qty_delta,
                        "reason": reason,
                        "new_qty": updated_data["current_qty"],
                    },
                )
                return SKU.model_validate(updated_data)

        db = self._get_db()
        doc_ref = self._shop_ref(shop_id).collection("inventory").document(sku_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> dict[str, Any]:
            snap = await doc_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(f"SKU '{sku_id}' not found in shop '{shop_id}'")
            updated_data = _apply_update(snap.to_dict())
            txn.set(doc_ref, updated_data)
            return updated_data

        updated_data = await _txn(transaction)
        logger.info(
            "Stock updated atomically",
            extra={
                "shop_id": shop_id,
                "sku_id": sku_id,
                "qty_delta": qty_delta,
                "reason": reason,
                "new_qty": updated_data["current_qty"],
            },
        )
        return SKU.model_validate(updated_data)

    # --- Handwritten notes (parchi photos) ---

    async def save_note(self, shop_id: str, note_id: str, data: dict[str, Any]) -> None:
        """Store a read handwritten list so it can be added to stock once, later."""
        record = {**data, "note_id": note_id, "stocked": False}
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "notes")[note_id] = record
            return
        await self._shop_ref(shop_id).collection("notes").document(note_id).set(record)

    async def get_note(self, shop_id: str, note_id: str) -> dict[str, Any] | None:
        """A saved handwritten list, or None if there is no such note."""
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                note = self._memory.collection(shop_id, "notes").get(note_id)
                return dict(note) if note is not None else None
        snap = await self._shop_ref(shop_id).collection("notes").document(note_id).get()
        return snap.to_dict() if snap.exists else None

    async def claim_note_for_stock(self, shop_id: str, note_id: str) -> dict[str, Any] | None:
        """Atomically mark a note as added to stock."""
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                notes = self._memory.collection(shop_id, "notes")
                if note_id not in notes:
                    raise DocumentNotFoundError(f"Note '{note_id}' not found in shop '{shop_id}'")
                if notes[note_id].get("stocked"):
                    return None
                notes[note_id] = {
                    **notes[note_id],
                    "stocked": True,
                    "stocked_at": datetime.now(timezone.utc),
                }
                return dict(notes[note_id])

        db = self._get_db()
        doc_ref = self._shop_ref(shop_id).collection("notes").document(note_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> dict[str, Any] | None:
            snap = await doc_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(f"Note '{note_id}' not found in shop '{shop_id}'")
            data = snap.to_dict()
            if data.get("stocked"):
                return None
            stocked_at = datetime.now(timezone.utc)
            txn.update(doc_ref, {"stocked": True, "stocked_at": stocked_at})
            return {**data, "stocked": True, "stocked_at": stocked_at}

        return await _txn(transaction)

    async def list_notes_stocked_since(
        self, shop_id: str, since: datetime
    ) -> list[dict[str, Any]]:
        """Notes (handwritten lists) added to stock at or after `since`."""
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                notes = self._memory.collection(shop_id, "notes").values()
                return [
                    dict(note)
                    for note in notes
                    if note.get("stocked_at") is not None and note["stocked_at"] >= since
                ]
        col = self._shop_ref(shop_id).collection("notes")
        return [snap.to_dict() async for snap in col.where("stocked_at", ">=", since).stream()]

    # --- Khata Operations (shops/{shop_id}/khata/{user_id}/entries/{entry_id}) ---

    async def upsert_khata_user(self, shop_id: str, user: KhataUser) -> KhataUser:
        """Create or overwrite a khata counterparty document under shops/{shop_id}/khata/{user_id}."""
        data = user.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "khata")[user.user_id] = data
            return user

        await (
            self._shop_ref(shop_id)
            .collection("khata")
            .document(user.user_id)
            .set(data)
        )
        return user

    async def get_khata_user(self, shop_id: str, user_id: str) -> KhataUser | None:
        """Fetch a khata counterparty under shops/{shop_id}/khata/{user_id}."""
        if self._memory is not None:
            raw = self._memory.collection(shop_id, "khata").get(user_id)
            return KhataUser.model_validate(raw) if raw else None

        snap = await self._shop_ref(shop_id).collection("khata").document(user_id).get()
        if not snap.exists:
            return None
        return KhataUser.model_validate(snap.to_dict())

    async def list_khata_users(self, shop_id: str) -> list[KhataUser]:
        """List all khata counterparty accounts for a shop."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "khata").values()
            return [KhataUser.model_validate(doc) for doc in docs]

        snaps = self._shop_ref(shop_id).collection("khata").stream()
        return [KhataUser.model_validate(snap.to_dict()) async for snap in snaps]

    async def resolve_khata_user(
        self,
        shop_id: str,
        user_query: str,
        min_score: float = 72.0,
    ) -> tuple[KhataUser | None, float]:
        """Resolve a Hinglish counterparty name query to a KhataUser."""
        users = await self.list_khata_users(shop_id)
        return match_khata_user_from_list(user_query, users, min_score=min_score)

    async def list_khata_entries(self, shop_id: str, user_id: str) -> list[KhataEntry]:
        """List ledger entries under shops/{shop_id}/khata/{user_id}/entries sorted newest first."""
        if self._memory is not None:
            docs = self._memory.entries_collection(shop_id, user_id).values()
            entries = [KhataEntry.model_validate(doc) for doc in docs]
            entries.sort(key=lambda e: _ensure_utc(e.created_at), reverse=True)
            return entries

        snaps = (
            self._shop_ref(shop_id)
            .collection("khata")
            .document(user_id)
            .collection("entries")
            .stream()
        )
        entries = [KhataEntry.model_validate(snap.to_dict()) async for snap in snaps]
        entries.sort(key=lambda e: _ensure_utc(e.created_at), reverse=True)
        return entries

    async def record_khata_entry_atomic(
        self,
        shop_id: str,
        user_id: str | None = None,
        amount_inr: float = 0.0,
        entry_type: KhataEntryType = "credit",
        note: str = "",
        *,
        customer_id: str | None = None,
    ) -> tuple[KhataUser, KhataEntry]:
        """Atomically update khata/{user_id} balance and write khata/{user_id}/entries/{entry_id}."""
        resolved_user_id = (user_id or customer_id or "").strip()
        if not resolved_user_id:
            raise ValueError("user_id is required")
        if amount_inr <= 0:
            raise ValueError("Khata entry amount_inr must be positive")

        now = datetime.now(timezone.utc)
        entry = KhataEntry(
            entry_id=f"entry_{uuid.uuid4().hex[:12]}",
            user_id=resolved_user_id,
            amount_inr=round(float(amount_inr), 2),
            entry_type=entry_type,
            note=note,
            created_at=now,
        )
        entry_data = entry.model_dump(mode="python")

        def _apply_balance(raw: dict[str, Any]) -> dict[str, Any]:
            khata_user = KhataUser.model_validate(raw)
            delta = entry.amount_inr if entry_type == "credit" else -entry.amount_inr
            updated = khata_user.model_copy(
                update={
                    "balance_due_inr": round(khata_user.balance_due_inr + delta, 2),
                    "updated_at": now,
                }
            )
            return updated.model_dump(mode="python")

        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                khata_col = self._memory.collection(shop_id, "khata")
                if resolved_user_id not in khata_col:
                    raise DocumentNotFoundError(
                        f"Khata user '{resolved_user_id}' not found in shop '{shop_id}'"
                    )
                updated_data = _apply_balance(khata_col[resolved_user_id])
                khata_col[resolved_user_id] = updated_data
                self._memory.entries_collection(shop_id, resolved_user_id)[
                    entry.entry_id
                ] = entry_data
                return KhataUser.model_validate(updated_data), entry

        db = self._get_db()
        user_ref = self._shop_ref(shop_id).collection("khata").document(resolved_user_id)
        entry_ref = user_ref.collection("entries").document(entry.entry_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> dict[str, Any]:
            snap = await user_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(
                    f"Khata user '{resolved_user_id}' not found in shop '{shop_id}'"
                )
            updated_data = _apply_balance(snap.to_dict())
            txn.set(user_ref, updated_data)
            txn.set(entry_ref, entry_data)
            return updated_data

        updated_data = await _txn(transaction)
        return KhataUser.model_validate(updated_data), entry

    # Backward-compatible aliases for khata customer helpers
    async def upsert_customer(self, shop_id: str, customer: KhataUser) -> KhataUser:
        return await self.upsert_khata_user(shop_id, customer)

    async def get_customer(self, shop_id: str, customer_id: str) -> KhataUser | None:
        return await self.get_khata_user(shop_id, customer_id)

    async def list_khata_customers(self, shop_id: str) -> list[KhataUser]:
        return await self.list_khata_users(shop_id)

    async def resolve_customer(
        self,
        shop_id: str,
        customer_query: str,
        min_score: float = 72.0,
    ) -> tuple[KhataUser | None, float]:
        return await self.resolve_khata_user(shop_id, customer_query, min_score=min_score)

    # --- Invoices ---

    async def save_invoice(self, shop_id: str, invoice: Invoice) -> Invoice:
        """Persist or overwrite an invoice document."""
        data = invoice.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "invoices")[invoice.invoice_id] = data
            return invoice

        await (
            self._shop_ref(shop_id)
            .collection("invoices")
            .document(invoice.invoice_id)
            .set(data)
        )
        return invoice

    async def list_invoices(self, shop_id: str) -> list[Invoice]:
        """List all supplier invoices for a shop."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "invoices").values()
            return [Invoice.model_validate(doc) for doc in docs]

        snaps = self._shop_ref(shop_id).collection("invoices").stream()
        return [Invoice.model_validate(snap.to_dict()) async for snap in snaps]

    # --- Vendors (Shopkeeper-Vendors & Independent Vendors) ---

    async def upsert_vendor(self, vendor: Vendor) -> Vendor:
        """Create or update a vendor document under top-level vendors/{vendor_id}."""
        data = vendor.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for("__vendors__"):
                self._memory.vendors[vendor.vendor_id] = data
            return vendor

        await self._vendors_col().document(vendor.vendor_id).set(_to_firestore_geo_payload(data))
        return vendor

    async def get_vendor(self, vendor_id: str) -> Vendor | None:
        """Fetch a vendor by vendor_id from top-level vendors/{vendor_id}."""
        if self._memory is not None:
            raw = self._memory.vendors.get(vendor_id)
            return Vendor.model_validate(raw) if raw else None

        snap = await self._vendors_col().document(vendor_id).get()
        if not snap.exists:
            return None
        return Vendor.model_validate(snap.to_dict())

    async def list_vendors(
        self,
        *,
        city: str | None = None,
        vendor_type: str | None = None,
        latitude: float | None = None,
        longitude: float | None = None,
        radius_km: float | None = None,
    ) -> list[Vendor]:
        """List vendors optionally filtered by city, vendor_type, or distance."""
        norm_city = normalize_city(city)
        if self._memory is not None:
            vendors = [Vendor.model_validate(doc) for doc in self._memory.vendors.values()]
        else:
            query: Any = self._vendors_col()
            if norm_city:
                query = query.where("normalized_city", "==", norm_city)
            if vendor_type:
                query = query.where("vendor_type", "==", vendor_type)
            vendors = [Vendor.model_validate(snap.to_dict()) async for snap in query.stream()]

        filtered: list[Vendor] = []
        for vendor in vendors:
            if norm_city and vendor.normalized_city != norm_city:
                continue
            if vendor_type and vendor.vendor_type != vendor_type:
                continue
            if latitude is not None and longitude is not None:
                if vendor.latitude is None or vendor.longitude is None:
                    continue
                dist = haversine_km(latitude, longitude, vendor.latitude, vendor.longitude)
                if radius_km is not None and dist > radius_km:
                    continue
            filtered.append(vendor)

        if latitude is not None and longitude is not None:
            filtered.sort(
                key=lambda v: (
                    haversine_km(latitude, longitude, v.latitude or 0.0, v.longitude or 0.0),
                    v.vendor_id,
                )
            )
        else:
            filtered.sort(key=lambda v: v.vendor_id)
        return filtered

    # --- Unified Supplier Quotes & Atomic Resale Quotes Sync ---

    def _quote_storage_payload(self, quote: SupplierQuote) -> dict[str, Any]:
        """Build canonical storage dict (excluding runtime-only distance_km)."""
        return quote.model_dump(mode="python", exclude={"distance_km"})

    def _merge_quote_updates(
        self, existing_raw: dict[str, Any], updates: dict[str, Any]
    ) -> SupplierQuote:
        """Apply partial updates onto an existing quote while keeping paired fields synced."""
        merged = dict(existing_raw)
        clean_updates = {k: v for k, v in updates.items() if k != "quote_id"}
        if "price" in clean_updates and "unit_price_inr" not in clean_updates:
            clean_updates["unit_price_inr"] = clean_updates["price"]
        if "unit_price_inr" in clean_updates and "price" not in clean_updates:
            clean_updates["price"] = clean_updates["unit_price_inr"]
        if "article_id" in clean_updates and "sku_id" not in clean_updates:
            clean_updates["sku_id"] = clean_updates["article_id"]
        if "sku_id" in clean_updates and "article_id" not in clean_updates:
            clean_updates["article_id"] = clean_updates["sku_id"]
        if "latitude" in clean_updates or "longitude" in clean_updates:
            merged.pop("geopoint", None)
            merged.pop("geohash", None)
        merged.update(clean_updates)
        merged["updated_at"] = datetime.now(timezone.utc)
        return SupplierQuote.model_validate(merged)

    async def create_resale_quote_atomic(
        self,
        shop_id: str,
        quote: SupplierQuote,
    ) -> SupplierQuote:
        """Atomically write the exact same quote to shops/{shop_id}/resale_quotes/{quote_id} and supplier_quotes/{quote_id}."""
        normalized = SupplierQuote.model_validate(
            {
                **self._quote_storage_payload(quote),
                "shop_id": shop_id,
                "source_type": "shop_resale",
            }
        )
        data = self._quote_storage_payload(normalized)

        if self._memory is not None:
            async with self._memory.lock_for("__quotes__"):
                self._memory.collection(shop_id, "resale_quotes")[normalized.quote_id] = copy.deepcopy(data)
                self._memory.supplier_quotes[normalized.quote_id] = copy.deepcopy(data)
            return normalized

        db = self._get_db()
        resale_ref = self._shop_ref(shop_id).collection("resale_quotes").document(normalized.quote_id)
        supplier_ref = self._supplier_quotes_col().document(normalized.quote_id)
        firestore_data = _to_firestore_geo_payload(data)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> None:
            txn.set(resale_ref, firestore_data)
            txn.set(supplier_ref, firestore_data)

        await _txn(transaction)
        return normalized

    async def update_resale_quote_atomic(
        self,
        shop_id: str,
        quote_id: str,
        updates: dict[str, Any],
    ) -> SupplierQuote:
        """Atomically update an identical quote entry in both shops/{shop_id}/resale_quotes and supplier_quotes."""
        if self._memory is not None:
            async with self._memory.lock_for("__quotes__"):
                resale_col = self._memory.collection(shop_id, "resale_quotes")
                existing_raw = resale_col.get(quote_id)
                if existing_raw is None:
                    sup_raw = self._memory.supplier_quotes.get(quote_id)
                    if sup_raw is not None and sup_raw.get("shop_id") == shop_id:
                        existing_raw = sup_raw
                if existing_raw is None:
                    raise DocumentNotFoundError(
                        f"Resale quote '{quote_id}' not found in shop '{shop_id}'"
                    )
                updated = self._merge_quote_updates(existing_raw, updates)
                data = self._quote_storage_payload(updated)
                resale_col[quote_id] = copy.deepcopy(data)
                self._memory.supplier_quotes[quote_id] = copy.deepcopy(data)
                return updated

        db = self._get_db()
        resale_ref = self._shop_ref(shop_id).collection("resale_quotes").document(quote_id)
        supplier_ref = self._supplier_quotes_col().document(quote_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> SupplierQuote:
            resale_snap = await resale_ref.get(transaction=txn)
            existing_raw = resale_snap.to_dict() if resale_snap.exists else None
            if existing_raw is None:
                sup_snap = await supplier_ref.get(transaction=txn)
                sup_raw = sup_snap.to_dict() if sup_snap.exists else None
                if sup_raw is not None and sup_raw.get("shop_id") == shop_id:
                    existing_raw = sup_raw
            if existing_raw is None:
                raise DocumentNotFoundError(
                    f"Resale quote '{quote_id}' not found in shop '{shop_id}'"
                )
            updated = self._merge_quote_updates(existing_raw, updates)
            firestore_data = _to_firestore_geo_payload(self._quote_storage_payload(updated))
            txn.set(resale_ref, firestore_data)
            txn.set(supplier_ref, firestore_data)
            return updated

        return await _txn(transaction)

    async def delete_resale_quote_atomic(self, shop_id: str, quote_id: str) -> bool:
        """Atomically delete a quote from both shops/{shop_id}/resale_quotes and supplier_quotes."""
        if self._memory is not None:
            async with self._memory.lock_for("__quotes__"):
                resale_col = self._memory.collection(shop_id, "resale_quotes")
                existed_resale = resale_col.pop(quote_id, None) is not None
                sup_raw = self._memory.supplier_quotes.get(quote_id)
                existed_sup = False
                if sup_raw is not None and (sup_raw.get("shop_id") == shop_id or existed_resale):
                    self._memory.supplier_quotes.pop(quote_id, None)
                    existed_sup = True
                return existed_resale or existed_sup

        db = self._get_db()
        resale_ref = self._shop_ref(shop_id).collection("resale_quotes").document(quote_id)
        supplier_ref = self._supplier_quotes_col().document(quote_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> bool:
            resale_snap = await resale_ref.get(transaction=txn)
            sup_snap = await supplier_ref.get(transaction=txn)
            sup_raw = sup_snap.to_dict() if sup_snap.exists else None
            if not resale_snap.exists and not (
                sup_raw is not None and sup_raw.get("shop_id") == shop_id
            ):
                return False
            if resale_snap.exists:
                txn.delete(resale_ref)
            if sup_snap.exists and (resale_snap.exists or (sup_raw or {}).get("shop_id") == shop_id):
                txn.delete(supplier_ref)
            return True

        return await _txn(transaction)

    async def get_resale_quote(self, shop_id: str, quote_id: str) -> SupplierQuote | None:
        """Fetch a quote from shops/{shop_id}/resale_quotes/{quote_id}."""
        if self._memory is not None:
            raw = self._memory.collection(shop_id, "resale_quotes").get(quote_id)
            return SupplierQuote.model_validate(raw) if raw else None

        snap = await self._shop_ref(shop_id).collection("resale_quotes").document(quote_id).get()
        if not snap.exists:
            return None
        return SupplierQuote.model_validate(snap.to_dict())

    async def list_shop_resale_quotes(self, shop_id: str) -> list[SupplierQuote]:
        """List all resale quotes created by a shop under shops/{shop_id}/resale_quotes."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "resale_quotes").values()
            quotes = [SupplierQuote.model_validate(doc) for doc in docs]
        else:
            snaps = self._shop_ref(shop_id).collection("resale_quotes").stream()
            quotes = [SupplierQuote.model_validate(snap.to_dict()) async for snap in snaps]
        quotes.sort(key=lambda q: _ensure_utc(q.updated_at), reverse=True)
        return quotes

    async def upsert_supplier_quote(self, quote: SupplierQuote) -> SupplierQuote:
        """Create or update a quote in top-level supplier_quotes (syncing resale_quotes if shop-owned)."""
        if quote.shop_id and quote.source_type == "shop_resale":
            return await self.create_resale_quote_atomic(quote.shop_id, quote)

        data = self._quote_storage_payload(quote)
        if self._memory is not None:
            async with self._memory.lock_for("__quotes__"):
                self._memory.supplier_quotes[quote.quote_id] = copy.deepcopy(data)
            return quote

        await self._supplier_quotes_col().document(quote.quote_id).set(
            _to_firestore_geo_payload(data)
        )
        return quote

    async def update_supplier_quote_atomic(
        self,
        quote_id: str,
        updates: dict[str, Any],
    ) -> SupplierQuote:
        """Update a top-level supplier_quote and keep shops/{shop_id}/resale_quotes in sync."""
        existing = await self.get_supplier_quote(quote_id)
        if existing is None:
            raise DocumentNotFoundError(f"Supplier quote '{quote_id}' not found")

        if existing.shop_id and existing.source_type == "shop_resale":
            return await self.update_resale_quote_atomic(existing.shop_id, quote_id, updates)

        if self._memory is not None:
            async with self._memory.lock_for("__quotes__"):
                raw = self._memory.supplier_quotes.get(quote_id)
                if raw is None:
                    raise DocumentNotFoundError(f"Supplier quote '{quote_id}' not found")
                updated = self._merge_quote_updates(raw, updates)
                self._memory.supplier_quotes[quote_id] = copy.deepcopy(
                    self._quote_storage_payload(updated)
                )
                return updated

        db = self._get_db()
        doc_ref = self._supplier_quotes_col().document(quote_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> SupplierQuote:
            snap = await doc_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(f"Supplier quote '{quote_id}' not found")
            updated = self._merge_quote_updates(snap.to_dict(), updates)
            txn.set(doc_ref, _to_firestore_geo_payload(self._quote_storage_payload(updated)))
            return updated

        return await _txn(transaction)

    async def delete_supplier_quote_atomic(self, quote_id: str) -> bool:
        """Delete a quote from supplier_quotes and sync deletion to shops/{shop_id}/resale_quotes."""
        existing = await self.get_supplier_quote(quote_id)
        if existing is None:
            return False
        if existing.shop_id and existing.source_type == "shop_resale":
            return await self.delete_resale_quote_atomic(existing.shop_id, quote_id)

        if self._memory is not None:
            async with self._memory.lock_for("__quotes__"):
                return self._memory.supplier_quotes.pop(quote_id, None) is not None

        doc_ref = self._supplier_quotes_col().document(quote_id)
        snap = await doc_ref.get()
        if not snap.exists:
            return False
        await doc_ref.delete()
        return True

    async def get_supplier_quote(self, quote_id: str) -> SupplierQuote | None:
        """Fetch a quote by quote_id from top-level supplier_quotes/{quote_id}."""
        if self._memory is not None:
            raw = self._memory.supplier_quotes.get(quote_id)
            return SupplierQuote.model_validate(raw) if raw else None

        snap = await self._supplier_quotes_col().document(quote_id).get()
        if not snap.exists:
            return None
        return SupplierQuote.model_validate(snap.to_dict())

    async def _stream_firestore_quotes(
        self,
        *,
        norm_city: str,
        status_filter: str | None,
        article_id: str | None,
        latitude: float | None,
        longitude: float | None,
        radius_km: float | None,
    ) -> list[SupplierQuote]:
        col = self._supplier_quotes_col()

        if latitude is not None and longitude is not None:
            effective_radius = radius_km if radius_km is not None else 25.0
            prefixes = geohash_query_prefixes(latitude, longitude, effective_radius)

            async def _run_prefix(prefix: str) -> list[SupplierQuote]:
                q: Any = col
                if status_filter:
                    q = q.where("status", "==", status_filter)
                if article_id:
                    q = q.where("article_id", "==", article_id)
                q = (
                    q.where("geohash", ">=", prefix)
                    .where("geohash", "<=", f"{prefix}\uf8ff")
                    .order_by("geohash")
                )
                return [SupplierQuote.model_validate(s.to_dict()) async for s in q.stream()]

            try:
                batches = await asyncio.gather(*(_run_prefix(p) for p in prefixes))
                dedup: dict[str, SupplierQuote] = {}
                for batch in batches:
                    for item in batch:
                        dedup[item.quote_id] = item
                return list(dedup.values())
            except Exception as exc:
                if not _is_failed_precondition(exc):
                    raise
                logger.warning(
                    "Falling back from geohash composite query (index building/missing)",
                    extra={"error": str(exc)},
                )
                fallback_q: Any = col
                if status_filter:
                    fallback_q = fallback_q.where("status", "==", status_filter)
                if article_id:
                    fallback_q = fallback_q.where("article_id", "==", article_id)
                return [
                    SupplierQuote.model_validate(s.to_dict())
                    async for s in fallback_q.stream()
                ]

        q: Any = col
        if norm_city:
            q = q.where("normalized_city", "==", norm_city)
        if status_filter:
            q = q.where("status", "==", status_filter)
        if article_id:
            q = q.where("article_id", "==", article_id)
        try:
            ordered_q = q.order_by("price")
            return [
                SupplierQuote.model_validate(s.to_dict()) async for s in ordered_q.stream()
            ]
        except Exception as exc:
            if not _is_failed_precondition(exc):
                raise
            logger.warning(
                "Falling back from ordered supplier_quotes query (index building/missing)",
                extra={"error": str(exc)},
            )
            return [SupplierQuote.model_validate(s.to_dict()) async for s in q.stream()]

    async def query_supplier_quotes(
        self,
        *,
        city: str | None = None,
        latitude: float | None = None,
        longitude: float | None = None,
        radius_km: float | None = None,
        status: str | None = "active",
        article_id: str | None = None,
        source_type: str | None = None,
        exclude_shop_id: str | None = None,
        min_price: float | None = None,
        max_price: float | None = None,
        sort_by: Literal["price", "distance", "updated_at"] = "price",
        limit: int = 50,
    ) -> list[SupplierQuote]:
        """Query top-level supplier_quotes across shops and independent vendors."""
        norm_city = normalize_city(city)
        status_filter = None if status in (None, "", "all") else status
        article_filter = article_id.strip() if article_id and article_id.strip() else None

        if self._memory is not None:
            raw_docs = list(self._memory.supplier_quotes.values())
            candidates = [SupplierQuote.model_validate(doc) for doc in raw_docs]
        else:
            candidates = await self._stream_firestore_quotes(
                norm_city=norm_city,
                status_filter=status_filter,
                article_id=article_filter,
                latitude=latitude,
                longitude=longitude,
                radius_km=radius_km,
            )

        prefixes = (
            tuple(
                geohash_query_prefixes(
                    latitude,
                    longitude,
                    radius_km if radius_km is not None else 25.0,
                )
            )
            if (latitude is not None and longitude is not None)
            else None
        )
        effective_radius = radius_km if radius_km is not None else 25.0

        results: list[SupplierQuote] = []
        for quote in candidates:
            if norm_city and quote.normalized_city != norm_city:
                continue
            if status_filter and quote.status != status_filter:
                continue
            if article_filter and quote.article_id != article_filter:
                continue
            if source_type and quote.source_type != source_type:
                continue
            if exclude_shop_id and quote.shop_id == exclude_shop_id:
                continue
            if min_price is not None and quote.price < min_price:
                continue
            if max_price is not None and quote.price > max_price:
                continue

            if latitude is not None and longitude is not None:
                if quote.latitude is None or quote.longitude is None:
                    continue
                if prefixes and quote.geohash and not quote.geohash.startswith(prefixes):
                    # Prefix mismatch check ensures parity between in-memory and Firestore
                    dist_check = haversine_km(latitude, longitude, quote.latitude, quote.longitude)
                    if dist_check > effective_radius:
                        continue
                dist = haversine_km(latitude, longitude, quote.latitude, quote.longitude)
                if dist > effective_radius:
                    continue
                quote = quote.model_copy(update={"distance_km": dist})

            results.append(quote)

        if sort_by == "distance" and latitude is not None and longitude is not None:
            results.sort(
                key=lambda q: (
                    q.distance_km if q.distance_km is not None else float("inf"),
                    q.price,
                    q.quote_id,
                )
            )
        elif sort_by == "updated_at":
            results.sort(key=lambda q: (_ensure_utc(q.updated_at), q.quote_id), reverse=True)
        else:
            results.sort(
                key=lambda q: (
                    q.price,
                    q.distance_km if q.distance_km is not None else 0.0,
                    q.quote_id,
                )
            )

        return results[:limit]

    async def upsert_quote(self, shop_id: str, quote: SupplierQuote) -> SupplierQuote:
        """Persist a quote (top-level supplier_quotes, plus resale_quotes if shop resale)."""
        if quote.source_type == "shop_resale":
            return await self.create_resale_quote_atomic(shop_id, quote)
        return await self.upsert_supplier_quote(quote)

    async def list_quotes_for_sku(
        self,
        shop_id: str,
        sku_id: str,
        *,
        city: str | None = None,
    ) -> list[SupplierQuote]:
        """Fetch active supplier_quotes matching an article_id/sku_id (plus any shop-local legacy quotes)."""
        resolved_city = city
        if not resolved_city:
            shop_meta = await self.get_shop_metadata(shop_id)
            if shop_meta is not None and shop_meta.city:
                resolved_city = shop_meta.city

        quotes = await self.query_supplier_quotes(
            city=resolved_city,
            article_id=sku_id,
            status="active",
            exclude_shop_id=shop_id,
            sort_by="price",
            limit=200,
        )
        if not quotes and resolved_city:
            # Fallback to independent vendor quotes if no city-specific quotes are present
            quotes = await self.query_supplier_quotes(
                article_id=sku_id,
                status="active",
                source_type="independent_vendor",
                exclude_shop_id=shop_id,
                sort_by="price",
                limit=200,
            )

        # Include any legacy shop-scoped supplier_quotes if present, deduplicated by quote_id
        by_id = {q.quote_id: q for q in quotes}
        if self._memory is not None:
            for doc in self._memory.collection(shop_id, "supplier_quotes").values():
                if doc.get("sku_id") == sku_id or doc.get("article_id") == sku_id:
                    q_obj = SupplierQuote.model_validate(doc)
                    by_id.setdefault(q_obj.quote_id, q_obj)
        else:
            legacy_q = (
                self._shop_ref(shop_id)
                .collection("supplier_quotes")
                .where("sku_id", "==", sku_id)
            )
            async for snap in legacy_q.stream():
                q_obj = SupplierQuote.model_validate(snap.to_dict())
                by_id.setdefault(q_obj.quote_id, q_obj)

        result = list(by_id.values())
        result.sort(key=lambda q: (q.price, q.delivery_eta_days, -q.credit_days, q.quote_id))
        return result

    async def list_all_quotes(self, shop_id: str) -> list[SupplierQuote]:
        """List active supplier quotes visible to a shop (city-scoped + own resale quotes)."""
        shop_meta = await self.get_shop_metadata(shop_id)
        city = shop_meta.city if shop_meta is not None else None
        unified = await self.query_supplier_quotes(city=city, status="active", limit=200)
        by_id = {q.quote_id: q for q in unified}
        for own_q in await self.list_shop_resale_quotes(shop_id):
            by_id.setdefault(own_q.quote_id, own_q)
        return list(by_id.values())

    # --- Two-Phase Procurement Order Drafts & Confirmed Orders ---

    async def create_order_draft(self, shop_id: str, draft: OrderDraft) -> OrderDraft:
        """Persist a staged procurement order draft in AWAITING_CONFIRMATION state."""
        data = draft.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "pending_confirmations")[draft.draft_id] = data
            return draft

        await (
            self._shop_ref(shop_id)
            .collection("pending_confirmations")
            .document(draft.draft_id)
            .set(data)
        )
        return draft

    async def get_order_draft(self, shop_id: str, draft_id: str) -> OrderDraft | None:
        """Fetch an order draft by draft_id."""
        if self._memory is not None:
            raw = self._memory.collection(shop_id, "pending_confirmations").get(draft_id)
            return OrderDraft.model_validate(raw) if raw else None

        snap = (
            await self._shop_ref(shop_id)
            .collection("pending_confirmations")
            .document(draft_id)
            .get()
        )
        if not snap.exists:
            return None
        return OrderDraft.model_validate(snap.to_dict())

    async def confirm_order_draft_atomic(
        self,
        shop_id: str,
        draft_id: str,
    ) -> tuple[OrderDraft, bool]:
        """Atomically transition pending draft AWAITING_CONFIRMATION -> CONFIRMED."""
        now = datetime.now(timezone.utc)

        def _validate_and_transition(raw: dict[str, Any]) -> tuple[dict[str, Any], bool, str | None]:
            draft = OrderDraft.model_validate(raw)
            if draft.status == "CONFIRMED":
                return raw, True, None
            if draft.status == "CANCELLED":
                return raw, False, "cancelled"
            if draft.status == "EXPIRED" or _ensure_utc(draft.expires_at) < now:
                expired_data = draft.model_copy(update={"status": "EXPIRED"}).model_dump(
                    mode="python"
                )
                return expired_data, False, "expired"
            confirmed = draft.model_copy(update={"status": "CONFIRMED"}).model_dump(
                mode="python"
            )
            return confirmed, False, None

        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                pending = self._memory.collection(shop_id, "pending_confirmations")
                if draft_id not in pending:
                    raise DocumentNotFoundError(
                        f"Order draft '{draft_id}' not found in shop '{shop_id}'"
                    )
                new_data, already_confirmed, err = _validate_and_transition(pending[draft_id])
                if err == "cancelled":
                    raise DraftStateError(f"Order draft '{draft_id}' was already cancelled")
                if err == "expired":
                    pending[draft_id] = new_data
                    raise DraftExpiredError(f"Order draft '{draft_id}' has expired")
                if not already_confirmed:
                    pending[draft_id] = new_data
                return OrderDraft.model_validate(new_data), already_confirmed

        db = self._get_db()
        doc_ref = self._shop_ref(shop_id).collection("pending_confirmations").document(draft_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> tuple[dict[str, Any], bool, str | None]:
            snap = await doc_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(
                    f"Order draft '{draft_id}' not found in shop '{shop_id}'"
                )
            new_data, already_confirmed, err = _validate_and_transition(snap.to_dict())
            if err == "expired":
                txn.set(doc_ref, new_data)
            elif err is None and not already_confirmed:
                txn.set(doc_ref, new_data)
            return new_data, already_confirmed, err

        new_data, already_confirmed, err = await _txn(transaction)
        if err == "cancelled":
            raise DraftStateError(f"Order draft '{draft_id}' was already cancelled")
        if err == "expired":
            raise DraftExpiredError(f"Order draft '{draft_id}' has expired")
        return OrderDraft.model_validate(new_data), already_confirmed

    async def cancel_order_draft_atomic(self, shop_id: str, draft_id: str) -> OrderDraft:
        """Atomically transition a pending draft to CANCELLED."""

        def _apply_cancel(raw: dict[str, Any]) -> dict[str, Any]:
            draft = OrderDraft.model_validate(raw)
            if draft.status == "CONFIRMED":
                raise DraftStateError(f"Order draft '{draft_id}' is already CONFIRMED")
            if draft.status == "CANCELLED":
                return raw
            return draft.model_copy(update={"status": "CANCELLED"}).model_dump(mode="python")

        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                pending = self._memory.collection(shop_id, "pending_confirmations")
                if draft_id not in pending:
                    raise DocumentNotFoundError(
                        f"Order draft '{draft_id}' not found in shop '{shop_id}'"
                    )
                new_data = _apply_cancel(pending[draft_id])
                pending[draft_id] = new_data
                return OrderDraft.model_validate(new_data)

        db = self._get_db()
        doc_ref = self._shop_ref(shop_id).collection("pending_confirmations").document(draft_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> dict[str, Any]:
            snap = await doc_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(
                    f"Order draft '{draft_id}' not found in shop '{shop_id}'"
                )
            new_data = _apply_cancel(snap.to_dict())
            txn.set(doc_ref, new_data)
            return new_data

        new_data = await _txn(transaction)
        return OrderDraft.model_validate(new_data)

    async def save_confirmed_order(self, shop_id: str, order: ConfirmedOrder) -> ConfirmedOrder:
        """Persist a confirmed supplier purchase order."""
        data = order.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "orders")[order.order_id] = data
            return order

        await (
            self._shop_ref(shop_id)
            .collection("orders")
            .document(order.order_id)
            .set(data)
        )
        return order

    async def list_confirmed_orders(
        self,
        shop_id: str,
        draft_id: str | None = None,
    ) -> list[ConfirmedOrder]:
        """List confirmed orders, optionally filtered by draft_id."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "orders").values()
            orders = [ConfirmedOrder.model_validate(doc) for doc in docs]
            if draft_id is not None:
                return [o for o in orders if o.draft_id == draft_id]
            return orders

        col = self._shop_ref(shop_id).collection("orders")
        query = col.where("draft_id", "==", draft_id) if draft_id is not None else col
        return [ConfirmedOrder.model_validate(snap.to_dict()) async for snap in query.stream()]

    async def delete_sku(self, shop_id: str, sku_id: str) -> bool:
        """Delete an inventory SKU document. Returns True if it existed."""
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                inv = self._memory.collection(shop_id, "inventory")
                return inv.pop(sku_id, None) is not None

        doc_ref = self._shop_ref(shop_id).collection("inventory").document(sku_id)
        snap = await doc_ref.get()
        if not snap.exists:
            return False
        await doc_ref.delete()
        return True

    # --- Shopkeeper / Independent Vendor Auth, Profiles & Shop Tenant Metadata ---

    async def create_auth_account_atomic(
        self,
        account: AuthAccountRecord,
        profile: ShopProfile,
        shop_meta: ShopMetadata | None = None,
        vendor: Vendor | None = None,
    ) -> tuple[AuthAccountRecord, ShopProfile, ShopMetadata | None]:
        """Atomically create auth account, users/{uid}, optional shops/{shop_id}, and vendors/{vendor_id}."""
        email_key = account.email.strip().lower()
        account_data = account.model_dump(mode="python")
        profile_data = profile.model_dump(mode="python")
        shop_data = shop_meta.model_dump(mode="python") if shop_meta is not None else None
        vendor_data = vendor.model_dump(mode="python") if vendor is not None else None

        if self._memory is not None:
            async with self._memory.lock_for("__auth__"):
                if email_key in self._memory.auth_accounts:
                    raise EmailAlreadyExistsError(f"Email '{email_key}' is already registered")
                self._memory.auth_accounts[email_key] = account_data
                self._memory.users[account.uid] = profile_data
                if shop_meta is not None and shop_data is not None:
                    self._memory.shop_metadata[shop_meta.shop_id] = shop_data
                if vendor is not None and vendor_data is not None:
                    self._memory.vendors[vendor.vendor_id] = vendor_data
                return account, profile, shop_meta

        db = self._get_db()
        acc_ref = db.collection("auth_accounts").document(email_key)
        user_ref = db.collection("users").document(account.uid)
        shop_ref = (
            db.collection("shops").document(shop_meta.shop_id)
            if shop_meta is not None
            else None
        )
        vendor_ref = (
            self._vendors_col().document(vendor.vendor_id)
            if vendor is not None
            else None
        )
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> None:
            acc_snap = await acc_ref.get(transaction=txn)
            if acc_snap.exists:
                raise EmailAlreadyExistsError(f"Email '{email_key}' is already registered")
            txn.set(acc_ref, account_data)
            txn.set(user_ref, _to_firestore_geo_payload(profile_data))
            if shop_ref is not None and shop_data is not None:
                txn.set(shop_ref, _to_firestore_geo_payload(shop_data), merge=True)
            if vendor_ref is not None and vendor_data is not None:
                txn.set(vendor_ref, _to_firestore_geo_payload(vendor_data), merge=True)

        await _txn(transaction)
        return account, profile, shop_meta

    async def get_auth_account_by_email(self, email: str) -> AuthAccountRecord | None:
        """Fetch credential record by normalized email."""
        email_key = email.strip().lower()
        if self._memory is not None:
            raw = self._memory.auth_accounts.get(email_key)
            return AuthAccountRecord.model_validate(raw) if raw else None

        snap = await self._get_db().collection("auth_accounts").document(email_key).get()
        if not snap.exists:
            return None
        return AuthAccountRecord.model_validate(snap.to_dict())

    async def get_user_profile(self, uid: str) -> ShopProfile | None:
        """Fetch users/{uid} profile."""
        if self._memory is not None:
            raw = self._memory.users.get(uid)
            return ShopProfile.model_validate(raw) if raw else None

        snap = await self._get_db().collection("users").document(uid).get()
        if not snap.exists:
            return None
        return ShopProfile.model_validate(snap.to_dict())

    async def save_user_profile(self, uid: str, profile: ShopProfile) -> ShopProfile:
        """Persist or update users/{uid} profile."""
        data = profile.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for("__auth__"):
                self._memory.users[uid] = data
            return profile

        await self._get_db().collection("users").document(uid).set(
            _to_firestore_geo_payload(data), merge=True
        )
        return profile

    async def create_shop_metadata(self, shop_meta: ShopMetadata) -> ShopMetadata:
        """Create or merge shops/{shop_id} metadata document."""
        data = shop_meta.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for("__auth__"):
                self._memory.shop_metadata[shop_meta.shop_id] = data
            return shop_meta

        await (
            self._get_db()
            .collection("shops")
            .document(shop_meta.shop_id)
            .set(_to_firestore_geo_payload(data), merge=True)
        )
        return shop_meta

    async def get_shop_metadata(self, shop_id: str) -> ShopMetadata | None:
        """Fetch shops/{shop_id} metadata document."""
        if self._memory is not None:
            raw = self._memory.shop_metadata.get(shop_id)
            return ShopMetadata.model_validate(raw) if raw else None

        snap = await self._get_db().collection("shops").document(shop_id).get()
        if not snap.exists:
            return None
        raw = snap.to_dict() or {}
        if "shop_id" not in raw:
            return None
        return ShopMetadata.model_validate(raw)
