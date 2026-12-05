"""Shared pytest fixtures for Parchi Backend tests."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
import pytest_asyncio

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

os.environ.setdefault("LOCAL_DEV", "true")
os.environ.setdefault("MOCK_EXTERNAL_COMMS", "true")

from app.config import Settings
from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient
from scripts.seed_demo_data import DEMO_SHOP_ID, seed_shop_demo_data


@pytest.fixture
def test_settings() -> Settings:
    """Return isolated Settings configured for local in-memory testing."""
    return Settings(
        GCP_PROJECT_ID="parchi-test",
        GCS_BILLS_BUCKET="parchi-bills-test",
        DEMO_SUPPLIER_EMAIL="demo.supplier@example.com",
        LOCAL_DEV=True,
        MOCK_EXTERNAL_COMMS=True,
    )


@pytest.fixture
def demo_shop_id() -> str:
    """Canonical seeded demo shop identifier."""
    return DEMO_SHOP_ID


@pytest_asyncio.fixture
async def seeded_services(test_settings: Settings) -> tuple[FirestoreClient, BigQueryClient]:
    """Return in-memory Firestore and BigQuery clients pre-seeded with shop_demo_01."""
    fs = FirestoreClient(settings=test_settings, use_in_memory=True)
    bq = BigQueryClient(settings=test_settings, use_in_memory=True)
    await seed_shop_demo_data(
        firestore_client=fs,
        bigquery_client=bq,
        shop_id=DEMO_SHOP_ID,
        demo_email=test_settings.DEMO_SUPPLIER_EMAIL,
        seed_bigquery=True,
    )
    return fs, bq


@pytest_asyncio.fixture
async def firestore_client(
    seeded_services: tuple[FirestoreClient, BigQueryClient],
) -> FirestoreClient:
    """Return pre-seeded in-memory FirestoreClient."""
    fs, _ = seeded_services
    return fs
