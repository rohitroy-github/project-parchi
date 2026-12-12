"""Idempotent demo data seeder for shop_demo_01 (28 SKUs, Khata, Invoices, Quotes, 30d BigQuery sales)."""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

# Allow direct execution via `python scripts/seed_demo_data.py`
_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from app.config import get_logger, get_settings
from app.schemas.domain import (
    Invoice,
    InvoiceItem,
    KhataUser,
    QuoteSellerInfo,
    SKU,
    SalesDailyRow,
    ShopMetadata,
    SupplierQuote,
    slugify_identifier,
)
from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient
from app.services.geo import normalize_city

logger = get_logger(__name__)

DEMO_SHOP_ID = "shop_demo_01"


def get_demo_skus(now: datetime | None = None) -> list[SKU]:
    """Return 28 authentic Indian kirana SKUs including the 4 mandatory demo records."""
    ts = now or datetime.now(timezone.utc)
    return [
        # --- 4 Mandatory Demo SKUs (exact values per docs/BACKEND_SPEC.md Section 3.3) ---
        SKU(
            sku_id="atta_5kg",
            name="Aashirvaad Atta 5 kg",
            aliases=["atta", "aata", "5kg atta", "aashirvaad atta"],
            unit="packet",
            pack_size=5.0,
            current_qty=6.0,
            reorder_threshold=8.0,
            avg_daily_burn=2.0,
            days_left=3.0,
            last_cost_price=235.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="mustard_oil_1l",
            name="Fortune Mustard Oil 1L",
            aliases=["tel", "oil", "sarson tel", "mustard oil", "sarso tel"],
            unit="L",
            pack_size=1.0,
            current_qty=7.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.5,
            days_left=2.8,
            last_cost_price=148.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="cheeni_1kg",
            name="Sugar / Cheeni",
            aliases=["cheeni", "chini", "sugar", "shakkar"],
            unit="kg",
            pack_size=1.0,
            current_qty=18.0,
            reorder_threshold=20.0,
            avg_daily_burn=4.0,
            days_left=4.5,
            last_cost_price=44.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="chana_dal_1kg",
            name="Chana Dal 1 kg",
            aliases=["chana dal", "dal"],
            unit="kg",
            pack_size=1.0,
            current_qty=14.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.0,
            days_left=7.0,
            last_cost_price=82.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        # --- 24 Additional Realistic Indian Kirana SKUs (28 total) ---
        SKU(
            sku_id="toor_dal_1kg",
            name="Arhar / Toor Dal 1 kg",
            aliases=["toor dal", "arhar dal", "tuar dal", "peeli dal"],
            unit="kg",
            pack_size=1.0,
            current_qty=12.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.5,
            days_left=4.8,
            last_cost_price=138.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="moong_dal_1kg",
            name="Moong Dal Dhuli 1 kg",
            aliases=["moong dal", "mung dal", "hari dal"],
            unit="kg",
            pack_size=1.0,
            current_qty=9.0,
            reorder_threshold=8.0,
            avg_daily_burn=1.5,
            days_left=6.0,
            last_cost_price=112.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="basmati_rice_5kg",
            name="India Gate Basmati Rice 5 kg",
            aliases=["chawal", "basmati", "basmati rice", "rice", "5kg chawal"],
            unit="packet",
            pack_size=5.0,
            current_qty=10.0,
            reorder_threshold=6.0,
            avg_daily_burn=1.2,
            days_left=8.33,
            last_cost_price=460.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="miniket_rice_1kg",
            name="Miniket Rice 1 kg",
            aliases=["miniket", "miniket chawal", "daily rice", "sada chawal"],
            unit="kg",
            pack_size=1.0,
            current_qty=35.0,
            reorder_threshold=25.0,
            avg_daily_burn=5.0,
            days_left=7.0,
            last_cost_price=52.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="refined_oil_1l",
            name="Fortune Sunlite Refined Oil 1L",
            aliases=["refined oil", "refined", "sunflower oil", "fortune refined"],
            unit="L",
            pack_size=1.0,
            current_qty=11.0,
            reorder_threshold=8.0,
            avg_daily_burn=2.0,
            days_left=5.5,
            last_cost_price=132.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="tata_salt_1kg",
            name="Tata Salt 1 kg",
            aliases=["namak", "salt", "tata namak", "tata salt"],
            unit="packet",
            pack_size=1.0,
            current_qty=22.0,
            reorder_threshold=15.0,
            avg_daily_burn=3.0,
            days_left=7.33,
            last_cost_price=24.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="besan_500g",
            name="Rajdhani Besan 500g",
            aliases=["besan", "gram flour", "chana besan"],
            unit="packet",
            pack_size=0.5,
            current_qty=14.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.0,
            days_left=7.0,
            last_cost_price=48.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="suji_500g",
            name="Sooji / Rava 500g",
            aliases=["suji", "sooji", "rava"],
            unit="packet",
            pack_size=0.5,
            current_qty=12.0,
            reorder_threshold=8.0,
            avg_daily_burn=1.5,
            days_left=8.0,
            last_cost_price=30.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="poha_500g",
            name="Thick Poha 500g",
            aliases=["poha", "chivda", "chura"],
            unit="packet",
            pack_size=0.5,
            current_qty=16.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.0,
            days_left=8.0,
            last_cost_price=34.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="rajma_1kg",
            name="Red Rajma 1 kg",
            aliases=["rajma", "chitra rajma", "kidney beans"],
            unit="kg",
            pack_size=1.0,
            current_qty=8.0,
            reorder_threshold=6.0,
            avg_daily_burn=1.0,
            days_left=8.0,
            last_cost_price=128.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="kabuli_chana_1kg",
            name="Kabuli Chana 1 kg",
            aliases=["kabuli chana", "chole", "safed chana"],
            unit="kg",
            pack_size=1.0,
            current_qty=10.0,
            reorder_threshold=6.0,
            avg_daily_burn=1.0,
            days_left=10.0,
            last_cost_price=135.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="chai_patti_250g",
            name="Tata Tea Gold 250g",
            aliases=["chai", "chai patti", "tea", "tata tea", "chay patti"],
            unit="packet",
            pack_size=0.25,
            current_qty=9.0,
            reorder_threshold=12.0,
            avg_daily_burn=2.5,
            days_left=3.6,
            last_cost_price=130.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="amul_butter_100g",
            name="Amul Butter 100g",
            aliases=["butter", "makkhan", "amul butter"],
            unit="packet",
            pack_size=0.1,
            current_qty=14.0,
            reorder_threshold=10.0,
            avg_daily_burn=3.0,
            days_left=4.67,
            last_cost_price=54.0,
            last_supplier_id="metro_dairy",
            last_supplier_name="Metro Dairy Distributors",
            updated_at=ts,
        ),
        SKU(
            sku_id="amul_milk_1l",
            name="Amul Taaza Toned Milk 1L",
            aliases=["doodh", "dudh", "milk", "amul milk", "taaza"],
            unit="L",
            pack_size=1.0,
            current_qty=12.0,
            reorder_threshold=15.0,
            avg_daily_burn=6.0,
            days_left=2.0,
            last_cost_price=52.0,
            last_supplier_id="metro_dairy",
            last_supplier_name="Metro Dairy Distributors",
            updated_at=ts,
        ),
        SKU(
            sku_id="amul_ghee_500ml",
            name="Amul Pure Ghee 500ml",
            aliases=["ghee", "desi ghee", "amul ghee"],
            unit="packet",
            pack_size=0.5,
            current_qty=6.0,
            reorder_threshold=5.0,
            avg_daily_burn=1.0,
            days_left=6.0,
            last_cost_price=295.0,
            last_supplier_id="metro_dairy",
            last_supplier_name="Metro Dairy Distributors",
            updated_at=ts,
        ),
        SKU(
            sku_id="maggi_70g",
            name="Maggi Masala Noodles 70g",
            aliases=["maggi", "noodles", "maggie"],
            unit="packet",
            pack_size=1.0,
            current_qty=36.0,
            reorder_threshold=24.0,
            avg_daily_burn=8.0,
            days_left=4.5,
            last_cost_price=12.5,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="parle_g_pack",
            name="Parle-G Gold Biscuit 100g",
            aliases=["parle g", "parleg", "biscuit", "biskut"],
            unit="packet",
            pack_size=1.0,
            current_qty=40.0,
            reorder_threshold=25.0,
            avg_daily_burn=7.0,
            days_left=5.71,
            last_cost_price=8.5,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="haldi_powder_100g",
            name="Everest Turmeric / Haldi 100g",
            aliases=["haldi", "turmeric", "haldi powder"],
            unit="packet",
            pack_size=0.1,
            current_qty=15.0,
            reorder_threshold=10.0,
            avg_daily_burn=1.5,
            days_left=10.0,
            last_cost_price=32.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="lal_mirch_100g",
            name="Everest Tikhalal Chilli Powder 100g",
            aliases=["mirch", "lal mirch", "mirchi", "chilli powder"],
            unit="packet",
            pack_size=0.1,
            current_qty=12.0,
            reorder_threshold=10.0,
            avg_daily_burn=1.5,
            days_left=8.0,
            last_cost_price=38.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="jeera_100g",
            name="Whole Jeera / Cumin 100g",
            aliases=["jeera", "jira", "cumin"],
            unit="packet",
            pack_size=0.1,
            current_qty=10.0,
            reorder_threshold=8.0,
            avg_daily_burn=1.2,
            days_left=8.33,
            last_cost_price=58.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
        SKU(
            sku_id="surf_excel_1kg",
            name="Surf Excel Easy Wash 1 kg",
            aliases=["surf", "surf excel", "detergent", "washing powder"],
            unit="packet",
            pack_size=1.0,
            current_qty=9.0,
            reorder_threshold=8.0,
            avg_daily_burn=1.5,
            days_left=6.0,
            last_cost_price=124.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="lifebuoy_soap",
            name="Lifebuoy Total Soap 125g",
            aliases=["sabun", "soap", "lifebuoy", "nahane ka sabun"],
            unit="piece",
            pack_size=1.0,
            current_qty=24.0,
            reorder_threshold=18.0,
            avg_daily_burn=3.0,
            days_left=8.0,
            last_cost_price=31.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="colgate_100g",
            name="Colgate Strong Teeth 100g",
            aliases=["colgate", "toothpaste", "manjan", "paste"],
            unit="piece",
            pack_size=1.0,
            current_qty=14.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.0,
            days_left=7.0,
            last_cost_price=56.0,
            last_supplier_id="sharma_wholesale",
            last_supplier_name="Sharma Wholesale",
            updated_at=ts,
        ),
        SKU(
            sku_id="agarbatti_pack",
            name="Mangaldeep Agarbatti Pack",
            aliases=["agarbatti", "incense", "dhoop", "pooja agarbatti"],
            unit="packet",
            pack_size=1.0,
            current_qty=8.0,
            reorder_threshold=12.0,
            avg_daily_burn=2.0,
            days_left=4.0,
            last_cost_price=22.0,
            last_supplier_id="gupta_traders",
            last_supplier_name="Gupta Traders",
            updated_at=ts,
        ),
    ]


def get_demo_khata_users(now: datetime | None = None) -> list[KhataUser]:
    """Return seeded payable khata accounts (debt owed to suppliers & fellow shopkeepers)."""
    ts = now or datetime.now(timezone.utc)
    return [
        KhataUser(
            user_id="gupta_traders",
            user_name="Gupta Traders",
            aliases=["gupta", "gupta traders", "gupta ji", "rajesh gupta"],
            phone="+919831000001",
            party_type="shopkeeper",
            shop_id="shop_gupta_traders",
            balance_due_inr=4500.0,
            updated_at=ts,
        ),
        KhataUser(
            user_id="sharma_wholesale",
            user_name="Sharma Wholesale",
            aliases=["sharma", "sharma wholesale", "sharma ji", "sharmaji", "mahesh sharma"],
            phone="+919831000002",
            party_type="shopkeeper",
            shop_id="shop_sharma_wholesale",
            balance_due_inr=2800.0,
            updated_at=ts,
        ),
        KhataUser(
            user_id="metro_dairy",
            user_name="Metro Dairy Distributors",
            aliases=["metro", "metro dairy", "dairy", "vikram singh"],
            phone="+919831000003",
            party_type="shopkeeper",
            shop_id="shop_metro_dairy",
            balance_due_inr=1250.0,
            updated_at=ts,
        ),
        KhataUser(
            user_id="kolkata_oil_mill",
            user_name="Kolkata Oil Mill",
            aliases=["oil mill", "kolkata oil mill", "mill"],
            phone="+919831000099",
            party_type="supplier",
            shop_id=None,
            balance_due_inr=3200.0,
            updated_at=ts,
        ),
    ]


def _city_coords(city: str, shop_slug: str) -> tuple[float | None, float | None]:
    """Return deterministic coordinates for seeded Kolkata demo peer shops."""
    if normalize_city(city) != "kolkata":
        return None, None
    coords = {
        "gupta_traders": (22.5890, 88.3740),
        "sharma_wholesale": (22.5550, 88.3520),
        "metro_dairy": (22.5665, 88.3810),
    }
    return coords.get(shop_slug, (22.5726, 88.3639))


def get_demo_peer_shops(
    demo_email: str | None = None,
    *,
    city: str = "Kolkata",
    now: datetime | None = None,
) -> list[tuple[ShopMetadata, list[SKU]]]:
    """Return peer kirana shops with excess inventory available for inter-shop resale."""
    ts = now or datetime.now(timezone.utc)
    ts_iso = ts.isoformat()
    supplier_email = demo_email or "demo.supplier@example.com"
    norm_city = normalize_city(city)
    suffix = "" if norm_city in ("", "kolkata") else f"_{slugify_identifier(norm_city)}"

    base_skus_by_id = {sku.sku_id: sku for sku in get_demo_skus(ts)}

    def _excess_skus(sku_ids: list[str], qty: float = 200.0) -> list[SKU]:
        items: list[SKU] = []
        for sid in sku_ids:
            template = base_skus_by_id[sid]
            items.append(
                template.model_copy(
                    update={
                        "current_qty": qty,
                        "days_left": round(qty / max(template.avg_daily_burn, 0.5), 2),
                        "updated_at": ts,
                    }
                )
            )
        return items

    def _peer(
        base_slug: str,
        shop_name: str,
        owner_name: str,
        phone: str,
        sku_ids: list[str],
    ) -> tuple[ShopMetadata, list[SKU]]:
        lat, lng = _city_coords(city, base_slug)
        shop_id = f"shop_{base_slug}{suffix}"
        meta = ShopMetadata(
            shop_id=shop_id,
            owner_uid=f"owner_{base_slug}{suffix}",
            shopkeeper_name=owner_name,
            shop_name=shop_name,
            phone=phone,
            email=supplier_email,
            city=city,
            latitude=lat,
            longitude=lng,
            created_at=ts_iso,
        )
        return meta, _excess_skus(sku_ids)

    return [
        _peer(
            "gupta_traders",
            "Gupta Traders",
            "Rajesh Gupta",
            "+919831000001",
            ["mustard_oil_1l", "cheeni_1kg", "atta_5kg", "chana_dal_1kg"],
        ),
        _peer(
            "sharma_wholesale",
            "Sharma Wholesale",
            "Mahesh Sharma",
            "+919831000002",
            ["mustard_oil_1l", "cheeni_1kg", "atta_5kg", "chana_dal_1kg"],
        ),
        _peer(
            "metro_dairy",
            "Metro Dairy Distributors",
            "Vikram Singh",
            "+919831000003",
            ["amul_butter_100g", "amul_milk_1l", "amul_ghee_500ml"],
        ),
    ]


def get_demo_invoices(now: datetime | None = None) -> list[Invoice]:
    """Return past supplier invoices including Gupta Traders mustard oil at 148 INR."""
    ts = now or datetime.now(timezone.utc)
    past_date = (date.today() - timedelta(days=9)).isoformat()
    return [
        Invoice(
            invoice_id="inv_demo_gupta_01",
            supplier_id="gupta_traders",
            supplier_name="Gupta Traders",
            invoice_date=past_date,
            gcs_image_uri=None,
            items=[
                InvoiceItem(
                    sku_id="mustard_oil_1l",
                    sku_name="Fortune Mustard Oil 1L",
                    qty=20.0,
                    unit="L",
                    unit_price_inr=148.0,
                ),
                InvoiceItem(
                    sku_id="cheeni_1kg",
                    sku_name="Sugar / Cheeni",
                    qty=30.0,
                    unit="kg",
                    unit_price_inr=44.0,
                ),
                InvoiceItem(
                    sku_id="atta_5kg",
                    sku_name="Aashirvaad Atta 5 kg",
                    qty=10.0,
                    unit="packet",
                    unit_price_inr=235.0,
                ),
            ],
            total_inr=20 * 148.0 + 30 * 44.0 + 10 * 235.0,
            created_at=ts - timedelta(days=9),
        )
    ]


def get_demo_quotes(
    demo_email: str | None = None,
    *,
    city: str = "Kolkata",
) -> list[SupplierQuote]:
    """Return today's peer-shop excess-stock resale quotes matching docs/BACKEND_SPEC.md Section 3.3."""
    today_iso = date.today().isoformat()
    supplier_email = demo_email or "demo.supplier@example.com"
    norm_city = normalize_city(city)
    suffix = "" if norm_city in ("", "kolkata") else f"_{slugify_identifier(norm_city)}"

    def _quote(
        quote_id: str,
        shop_slug: str,
        supplier_name: str,
        owner_name: str,
        channel: str,
        contact_target: str,
        sku_id: str,
        item: str,
        unit: str,
        price: float,
        eta: int,
        credit_days: int,
    ) -> SupplierQuote:
        lat, lng = _city_coords(city, shop_slug)
        phone = "+919831000001" if shop_slug == "gupta_traders" else "+919831000002"
        peer_shop_id = f"shop_{shop_slug}{suffix}"
        peer_owner_uid = f"owner_{shop_slug}{suffix}"
        return SupplierQuote(
            quote_id=f"{quote_id}{suffix}",
            shop_id=peer_shop_id,
            owner_id=peer_owner_uid,
            supplier_id=peer_shop_id,
            supplier_name=supplier_name,
            source_type="shop_resale",
            article_id=sku_id,
            sku_id=sku_id,
            item=item,
            qty=50.0,
            unit=unit,
            price=price,
            unit_price_inr=price,
            status="active",
            city=city,
            latitude=lat,
            longitude=lng,
            preferred_channel=channel,  # type: ignore[arg-type]
            contact_target=contact_target,
            delivery_eta_days=eta,
            credit_days=credit_days,
            valid_date=today_iso,
            seller=QuoteSellerInfo(
                user_id=peer_owner_uid,
                shop_id=peer_shop_id,
                shop_name=supplier_name,
                shopkeeper_name=owner_name,
                phone=phone,
                city=city,
            ),
        )

    return [
        # Mustard Oil quotes: Sharma Wholesale (141.0, whatsapp, 1d) beats Gupta Traders (147.0, call)
        _quote(
            "quote_mustard_gupta",
            "gupta_traders",
            "Gupta Traders",
            "Rajesh Gupta",
            "call",
            "+919831000001",
            "mustard_oil_1l",
            "Fortune Mustard Oil 1L",
            "L",
            147.0,
            2,
            7,
        ),
        _quote(
            "quote_mustard_sharma",
            "sharma_wholesale",
            "Sharma Wholesale",
            "Mahesh Sharma",
            "whatsapp",
            "+919831000002",
            "mustard_oil_1l",
            "Fortune Mustard Oil 1L",
            "L",
            141.0,
            1,
            7,
        ),
        # Cheeni quotes: Gupta Traders (42.0, call, 1d) beats Sharma Wholesale (45.0, whatsapp)
        _quote(
            "quote_cheeni_gupta",
            "gupta_traders",
            "Gupta Traders",
            "Rajesh Gupta",
            "call",
            "+919831000001",
            "cheeni_1kg",
            "Sugar / Cheeni",
            "kg",
            42.0,
            1,
            7,
        ),
        _quote(
            "quote_cheeni_sharma",
            "sharma_wholesale",
            "Sharma Wholesale",
            "Mahesh Sharma",
            "whatsapp",
            "+919831000002",
            "cheeni_1kg",
            "Sugar / Cheeni",
            "kg",
            45.0,
            1,
            7,
        ),
        # Atta quotes
        _quote(
            "quote_atta_sharma",
            "sharma_wholesale",
            "Sharma Wholesale",
            "Mahesh Sharma",
            "whatsapp",
            "+919831000002",
            "atta_5kg",
            "Aashirvaad Atta 5 kg",
            "packet",
            226.0,
            1,
            7,
        ),
        _quote(
            "quote_atta_gupta",
            "gupta_traders",
            "Gupta Traders",
            "Rajesh Gupta",
            "gmail",
            supplier_email,
            "atta_5kg",
            "Aashirvaad Atta 5 kg",
            "packet",
            232.0,
            2,
            14,
        ),
        # Chana Dal quotes
        _quote(
            "quote_dal_gupta",
            "gupta_traders",
            "Gupta Traders",
            "Rajesh Gupta",
            "call",
            "+919831000001",
            "chana_dal_1kg",
            "Chana Dal 1 kg",
            "kg",
            79.0,
            1,
            7,
        ),
        _quote(
            "quote_dal_sharma",
            "sharma_wholesale",
            "Sharma Wholesale",
            "Mahesh Sharma",
            "whatsapp",
            "+919831000002",
            "chana_dal_1kg",
            "Chana Dal 1 kg",
            "kg",
            81.0,
            1,
            7,
        ),
    ]


def build_30d_sales_rows(
    shop_id: str,
    skus: list[SKU],
    days: int = 30,
) -> list[SalesDailyRow]:
    """Generate 30 days of deterministic sales_daily rows matching SKU burn rates."""
    today = date.today()
    rows: list[SalesDailyRow] = []
    for day_offset in range(days, 0, -1):
        sale_dt = today - timedelta(days=day_offset)
        # Slight recent 7-day acceleration on key festival staples (atta, mustard_oil, cheeni)
        recent_factor = 1.2 if day_offset <= 7 else 0.92
        for idx, sku in enumerate(skus):
            base_burn = max(0.5, sku.avg_daily_burn)
            # Deterministic daily variation around burn rate
            jitter = 0.9 + ((day_offset + idx) % 3) * 0.1
            factor = recent_factor if sku.sku_id in {"atta_5kg", "mustard_oil_1l", "cheeni_1kg"} else 1.0
            qty = round(base_burn * jitter * factor, 2)
            unit_sell_price = round(sku.last_cost_price * 1.15, 2)
            rows.append(
                SalesDailyRow(
                    shop_id=shop_id,
                    sale_date=sale_dt.isoformat(),
                    sku_id=sku.sku_id,
                    sku_name=sku.name,
                    qty_sold=qty,
                    revenue_inr=round(qty * unit_sell_price, 2),
                )
            )
    return rows


async def seed_shop_demo_data(
    firestore_client: FirestoreClient,
    bigquery_client: BigQueryClient | None = None,
    shop_id: str = DEMO_SHOP_ID,
    demo_email: str | None = None,
    seed_bigquery: bool = True,
    city: str = "Kolkata",
    seed_shop_meta: bool = True,
    seed_peer_shops: bool = True,
) -> dict[str, int]:
    """Idempotently seed Firestore, peer kirana shops, resale quotes, and BigQuery."""
    now = datetime.now(timezone.utc)
    skus = get_demo_skus(now)
    khata_users = get_demo_khata_users(now)
    invoices = get_demo_invoices(now)

    if seed_shop_meta and shop_id == DEMO_SHOP_ID:
        existing_meta = await firestore_client.get_shop_metadata(shop_id)
        if existing_meta is None:
            supplier_email = demo_email or "demo.supplier@example.com"
            await firestore_client.create_shop_metadata(
                ShopMetadata(
                    shop_id=shop_id,
                    owner_uid="demo_owner",
                    shopkeeper_name="Demo Shopkeeper",
                    shop_name="Parchi Demo Kirana",
                    phone="9830011223",
                    email=supplier_email,
                    city=city,
                    latitude=22.5726 if normalize_city(city) == "kolkata" else None,
                    longitude=88.3639 if normalize_city(city) == "kolkata" else None,
                    created_at=now.isoformat(),
                )
            )

    for sku in skus:
        await firestore_client.upsert_sku(shop_id, sku)
    for khata_user in khata_users:
        await firestore_client.upsert_khata_user(shop_id, khata_user)
    for invoice in invoices:
        await firestore_client.save_invoice(shop_id, invoice)

    peer_shops_count = 0
    quotes_count = 0
    if seed_peer_shops:
        peer_shops = get_demo_peer_shops(demo_email=demo_email, city=city, now=now)
        quotes = get_demo_quotes(demo_email=demo_email, city=city)
        for peer_meta, peer_skus in peer_shops:
            await firestore_client.create_shop_metadata(peer_meta)
            for peer_sku in peer_skus:
                await firestore_client.upsert_sku(peer_meta.shop_id, peer_sku)
        for quote in quotes:
            await firestore_client.create_resale_quote_atomic(quote.shop_id, quote)
        peer_shops_count = len(peer_shops)
        quotes_count = len(quotes)

    bq_rows_count = 0
    if seed_bigquery and bigquery_client is not None:
        sales_rows = build_30d_sales_rows(shop_id, skus, days=30)
        bq_rows_count = await bigquery_client.load_sales_rows_batch(sales_rows)

    summary = {
        "skus": len(skus),
        "khata_users": len(khata_users),
        "invoices": len(invoices),
        "peer_shops": peer_shops_count,
        "quotes": quotes_count,
        "bigquery_sales_rows": bq_rows_count,
    }
    logger.info("Seeded demo data", extra={"shop_id": shop_id, **summary})
    return summary


async def _main() -> None:
    parser = argparse.ArgumentParser(description="Seed Parchi demo shop data.")
    parser.add_argument("--shop-id", default=DEMO_SHOP_ID)
    parser.add_argument("--local", action="store_true", help="Force in-memory dry-run validation")
    parser.add_argument("--skip-bq", action="store_true", help="Skip BigQuery 30-day sales load")
    args = parser.parse_args()

    if args.local:
        os.environ["LOCAL_DEV"] = "true"
        get_settings.cache_clear()

    settings = get_settings()
    fs = FirestoreClient(settings=settings, use_in_memory=True if args.local else None)
    bq = BigQueryClient(settings=settings, use_in_memory=True if args.local else None)
    summary = await seed_shop_demo_data(
        firestore_client=fs,
        bigquery_client=bq,
        shop_id=args.shop_id,
        demo_email=settings.DEMO_SUPPLIER_EMAIL,
        seed_bigquery=not args.skip_bq,
    )
    print(f"Seeded {args.shop_id}: {summary}")


if __name__ == "__main__":
    asyncio.run(_main())
