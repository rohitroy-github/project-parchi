"""Cloud Firestore repository with Hinglish alias matching and atomic transactions."""

from __future__ import annotations

import asyncio
import difflib
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable

from app.config import Settings, get_logger, get_settings
from app.schemas.domain import (
    AuthAccountRecord,
    ConfirmedOrder,
    Invoice,
    KhataCustomer,
    KhataEntry,
    KhataEntryType,
    OrderDraft,
    SKU,
    ShopMetadata,
    ShopProfile,
    SupplierQuote,
)

logger = get_logger(__name__)

try:
    from rapidfuzz import fuzz as _rapidfuzz_fuzz

    _HAS_RAPIDFUZZ = True
except ImportError:  # pragma: no cover - fallback when rapidfuzz is absent
    _rapidfuzz_fuzz = None
    _HAS_RAPIDFUZZ = False

try:
    from google.cloud import firestore as gcp_firestore

    _HAS_FIRESTORE = True
except ImportError:  # pragma: no cover - fallback for local unit testing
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
        # Common vowel/consonant transliteration equivalences
        tok = re.sub(r"aa+", "a", tok)
        tok = re.sub(r"ee+", "i", tok)
        tok = re.sub(r"oo+", "u", tok)
        tok = tok.replace("sh", "s")
        tok = re.sub(r"([bcdfghjklmnpqrstvwxyz])\1+", r"\1", tok)
        if tok.endswith("on") and len(tok) > 3:
            tok = tok[:-1]
        tokens.append(tok)
    return " ".join(tokens)


def _fuzzy_similarity(a: str, b: str) -> float:
    """Return 0..100 similarity score between two normalized strings."""
    if not a or not b:
        return 0.0
    if a == b:
        return 100.0
    if _HAS_RAPIDFUZZ and _rapidfuzz_fuzz is not None:
        return float(
            max(
                _rapidfuzz_fuzz.WRatio(a, b),
                _rapidfuzz_fuzz.token_set_ratio(a, b),
            )
        )
    seq_score = difflib.SequenceMatcher(None, a, b).ratio() * 100.0
    a_tokens = set(a.split())
    b_tokens = set(b.split())
    token_score = 0.0
    if a_tokens and b_tokens:
        overlap = len(a_tokens & b_tokens)
        if overlap:
            token_score = (overlap / min(len(a_tokens), len(b_tokens))) * 90.0
    return max(seq_score, token_score)


def _score_candidate(
    query: str,
    item_id: str,
    primary_name: str,
    aliases: Iterable[str],
) -> float:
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
        # Penalize if query is much shorter than candidate and no shared tokens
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


def match_customer_from_list(
    query: str,
    customers: Iterable[KhataCustomer],
    min_score: float = 72.0,
) -> tuple[KhataCustomer | None, float]:
    """Match a Hinglish customer name query against a list of KhataCustomers."""
    best_customer: KhataCustomer | None = None
    best_score = 0.0
    for customer in customers:
        score = _score_candidate(
            query,
            customer.customer_id,
            customer.customer_name,
            customer.aliases,
        )
        if score > best_score or (
            score == best_score
            and best_customer is not None
            and customer.customer_id < best_customer.customer_id
        ):
            best_score = score
            best_customer = customer
    if best_customer is None or best_score < min_score:
        return None, 0.0
    return best_customer, round(best_score, 2)


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class _InMemoryShopStore:
    """Thread/async-safe in-memory Firestore emulator for LOCAL_DEV and unit tests."""

    def __init__(self) -> None:
        self.shops: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
        self.khata_entries: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
        self.auth_accounts: dict[str, dict[str, Any]] = {}
        self.users: dict[str, dict[str, Any]] = {}
        self.shop_metadata: dict[str, dict[str, Any]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def lock_for(self, shop_id: str) -> asyncio.Lock:
        if shop_id not in self._locks:
            self._locks[shop_id] = asyncio.Lock()
        return self._locks[shop_id]

    def collection(self, shop_id: str, name: str) -> dict[str, dict[str, Any]]:
        shop = self.shops.setdefault(shop_id, {})
        return shop.setdefault(name, {})

    def entries_collection(self, shop_id: str, customer_id: str) -> dict[str, dict[str, Any]]:
        shop_entries = self.khata_entries.setdefault(shop_id, {})
        return shop_entries.setdefault(customer_id, {})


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
        """Atomically mark a note as added to stock.

        Returns the note the first time; None if it was already added (so a repeated
        tool call never adds the same list twice). Raises DocumentNotFoundError if unknown.
        """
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

    # --- Khata Operations ---

    async def upsert_customer(self, shop_id: str, customer: KhataCustomer) -> KhataCustomer:
        """Create or overwrite a khata customer document idempotently."""
        data = customer.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "khata")[customer.customer_id] = data
            return customer

        await (
            self._shop_ref(shop_id)
            .collection("khata")
            .document(customer.customer_id)
            .set(data)
        )
        return customer

    async def get_customer(self, shop_id: str, customer_id: str) -> KhataCustomer | None:
        """Fetch a khata customer by exact ID."""
        if self._memory is not None:
            raw = self._memory.collection(shop_id, "khata").get(customer_id)
            return KhataCustomer.model_validate(raw) if raw else None

        snap = await self._shop_ref(shop_id).collection("khata").document(customer_id).get()
        if not snap.exists:
            return None
        return KhataCustomer.model_validate(snap.to_dict())

    async def list_khata_customers(self, shop_id: str) -> list[KhataCustomer]:
        """List all khata customers for a shop."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "khata").values()
            return [KhataCustomer.model_validate(doc) for doc in docs]

        snaps = self._shop_ref(shop_id).collection("khata").stream()
        return [KhataCustomer.model_validate(snap.to_dict()) async for snap in snaps]

    async def resolve_customer(
        self,
        shop_id: str,
        customer_query: str,
        min_score: float = 72.0,
    ) -> tuple[KhataCustomer | None, float]:
        """Resolve a Hinglish customer name query to a KhataCustomer."""
        customers = await self.list_khata_customers(shop_id)
        return match_customer_from_list(customer_query, customers, min_score=min_score)

    async def record_khata_entry_atomic(
        self,
        shop_id: str,
        customer_id: str,
        amount_inr: float,
        entry_type: KhataEntryType,
        note: str = "",
    ) -> tuple[KhataCustomer, KhataEntry]:
        """Atomically update customer balance_due_inr and write subcollection entry."""
        if amount_inr <= 0:
            raise ValueError("Khata entry amount_inr must be positive")

        now = datetime.now(timezone.utc)
        entry = KhataEntry(
            entry_id=f"entry_{uuid.uuid4().hex[:12]}",
            amount_inr=round(float(amount_inr), 2),
            entry_type=entry_type,
            note=note,
            created_at=now,
        )
        entry_data = entry.model_dump(mode="python")

        def _apply_balance(raw: dict[str, Any]) -> dict[str, Any]:
            customer = KhataCustomer.model_validate(raw)
            delta = entry.amount_inr if entry_type == "credit" else -entry.amount_inr
            updated = customer.model_copy(
                update={
                    "balance_due_inr": round(customer.balance_due_inr + delta, 2),
                    "updated_at": now,
                }
            )
            return updated.model_dump(mode="python")

        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                khata_col = self._memory.collection(shop_id, "khata")
                if customer_id not in khata_col:
                    raise DocumentNotFoundError(
                        f"Customer '{customer_id}' not found in shop '{shop_id}'"
                    )
                updated_data = _apply_balance(khata_col[customer_id])
                khata_col[customer_id] = updated_data
                self._memory.entries_collection(shop_id, customer_id)[entry.entry_id] = entry_data
                return KhataCustomer.model_validate(updated_data), entry

        db = self._get_db()
        cust_ref = self._shop_ref(shop_id).collection("khata").document(customer_id)
        entry_ref = cust_ref.collection("entries").document(entry.entry_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> dict[str, Any]:
            snap = await cust_ref.get(transaction=txn)
            if not snap.exists:
                raise DocumentNotFoundError(
                    f"Customer '{customer_id}' not found in shop '{shop_id}'"
                )
            updated_data = _apply_balance(snap.to_dict())
            txn.set(cust_ref, updated_data)
            txn.set(entry_ref, entry_data)
            return updated_data

        updated_data = await _txn(transaction)
        return KhataCustomer.model_validate(updated_data), entry

    # --- Invoices & Supplier Quotes ---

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

    async def upsert_quote(self, shop_id: str, quote: SupplierQuote) -> SupplierQuote:
        """Create or update a supplier quote."""
        data = quote.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for(shop_id):
                self._memory.collection(shop_id, "supplier_quotes")[quote.quote_id] = data
            return quote

        await (
            self._shop_ref(shop_id)
            .collection("supplier_quotes")
            .document(quote.quote_id)
            .set(data)
        )
        return quote

    async def list_quotes_for_sku(self, shop_id: str, sku_id: str) -> list[SupplierQuote]:
        """Fetch all supplier quotes matching a given SKU."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "supplier_quotes").values()
            return [
                SupplierQuote.model_validate(doc)
                for doc in docs
                if doc.get("sku_id") == sku_id
            ]

        query = (
            self._shop_ref(shop_id)
            .collection("supplier_quotes")
            .where("sku_id", "==", sku_id)
        )
        return [SupplierQuote.model_validate(snap.to_dict()) async for snap in query.stream()]

    async def list_all_quotes(self, shop_id: str) -> list[SupplierQuote]:
        """List all supplier quotes for a shop."""
        if self._memory is not None:
            docs = self._memory.collection(shop_id, "supplier_quotes").values()
            return [SupplierQuote.model_validate(doc) for doc in docs]

        snaps = self._shop_ref(shop_id).collection("supplier_quotes").stream()
        return [SupplierQuote.model_validate(snap.to_dict()) async for snap in snaps]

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
        """Atomically transition pending draft AWAITING_CONFIRMATION -> CONFIRMED.

        Returns (draft, already_confirmed). If already CONFIRMED, returns (draft, True)
        idempotently without mutating or re-dispatching.
        """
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

    # --- Shopkeeper Auth, Profiles & Shop Tenant Metadata ---

    async def create_auth_account_atomic(
        self,
        account: AuthAccountRecord,
        profile: ShopProfile,
        shop_meta: ShopMetadata,
    ) -> tuple[AuthAccountRecord, ShopProfile, ShopMetadata]:
        """Atomically create auth account, users/{uid} profile, and shops/{shop_id} metadata."""
        email_key = account.email.strip().lower()
        account_data = account.model_dump(mode="python")
        profile_data = profile.model_dump(mode="python")
        shop_data = shop_meta.model_dump(mode="python")

        if self._memory is not None:
            async with self._memory.lock_for("__auth__"):
                if email_key in self._memory.auth_accounts:
                    raise EmailAlreadyExistsError(f"Email '{email_key}' is already registered")
                self._memory.auth_accounts[email_key] = account_data
                self._memory.users[account.uid] = profile_data
                self._memory.shop_metadata[shop_meta.shop_id] = shop_data
                return account, profile, shop_meta

        db = self._get_db()
        acc_ref = db.collection("auth_accounts").document(email_key)
        user_ref = db.collection("users").document(account.uid)
        shop_ref = db.collection("shops").document(shop_meta.shop_id)
        transaction = db.transaction()

        @gcp_firestore.async_transactional
        async def _txn(txn: Any) -> None:
            acc_snap = await acc_ref.get(transaction=txn)
            if acc_snap.exists:
                raise EmailAlreadyExistsError(f"Email '{email_key}' is already registered")
            txn.set(acc_ref, account_data)
            txn.set(user_ref, profile_data)
            txn.set(shop_ref, shop_data, merge=True)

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
        """Fetch users/{uid} ShopProfile."""
        if self._memory is not None:
            raw = self._memory.users.get(uid)
            return ShopProfile.model_validate(raw) if raw else None

        snap = await self._get_db().collection("users").document(uid).get()
        if not snap.exists:
            return None
        return ShopProfile.model_validate(snap.to_dict())

    async def save_user_profile(self, uid: str, profile: ShopProfile) -> ShopProfile:
        """Persist or update users/{uid} ShopProfile."""
        data = profile.model_dump(mode="python")
        if self._memory is not None:
            async with self._memory.lock_for("__auth__"):
                self._memory.users[uid] = data
            return profile

        await self._get_db().collection("users").document(uid).set(data, merge=True)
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
            .set(data, merge=True)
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
