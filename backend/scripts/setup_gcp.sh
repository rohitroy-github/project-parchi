#!/usr/bin/env bash
set -euo pipefail

# Parchi Backend — Idempotent GCP Resource Provisioning Script
# Usage:
#   GCP_PROJECT_ID=my-project GCP_REGION=asia-south1 ./scripts/setup_gcp.sh

PROJECT_ID="${GCP_PROJECT_ID:-parchi-kirana-prod}"
REGION="${GCP_REGION:-asia-south1}"
FIRESTORE_LOCATION="${FIRESTORE_LOCATION:-asia-south1}"
BIGQUERY_DATASET="${BIGQUERY_DATASET:-parchi_analytics}"
BILLS_BUCKET="${GCS_BILLS_BUCKET:-parchi-bills-${PROJECT_ID}}"
PUBSUB_TOPIC="${PUBSUB_TOPIC_EVENTS:-parchi-events}"
PUBSUB_SUB="${PUBSUB_SUB_EVENTS:-parchi-events-sub}"
AR_REPO="${AR_REPO:-parchi-repo}"
SA_NAME="${SERVICE_ACCOUNT_NAME:-parchi-backend-sa}"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=== Configuring gcloud project: ${PROJECT_ID} (${REGION}) ==="
gcloud config set project "${PROJECT_ID}"

echo "=== Enabling required Google Cloud APIs ==="
gcloud services enable \
  aiplatform.googleapis.com \
  run.googleapis.com \
  firestore.googleapis.com \
  bigquery.googleapis.com \
  pubsub.googleapis.com \
  storage.googleapis.com \
  secretmanager.googleapis.com \
  cloudtrace.googleapis.com \
  sheets.googleapis.com \
  gmail.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com \
  --project="${PROJECT_ID}"

echo "=== Ensuring Cloud Firestore (Native Mode) database ==="
if ! gcloud firestore databases describe --database="(default)" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud firestore databases create \
    --database="(default)" \
    --location="${FIRESTORE_LOCATION}" \
    --type=firestore-native \
    --project="${PROJECT_ID}"
else
  echo "Firestore (default) database already exists."
fi

echo "=== Ensuring Firestore composite indexes on supplier_quotes ==="
create_supplier_quote_index() {
  gcloud firestore indexes composite create \
    --collection-group="supplier_quotes" \
    --query-scope="COLLECTION" \
    --database="(default)" \
    --project="${PROJECT_ID}" \
    --async \
    "$@" >/dev/null 2>&1 || true
}

create_supplier_quote_index \
  --field-config=field-path=normalized_city,order=ascending \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=price,order=ascending

create_supplier_quote_index \
  --field-config=field-path=normalized_city,order=ascending \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=article_id,order=ascending \
  --field-config=field-path=price,order=ascending

create_supplier_quote_index \
  --field-config=field-path=normalized_city,order=ascending \
  --field-config=field-path=article_id,order=ascending \
  --field-config=field-path=price,order=ascending

create_supplier_quote_index \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=geohash,order=ascending

create_supplier_quote_index \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=article_id,order=ascending \
  --field-config=field-path=geohash,order=ascending

create_supplier_quote_index \
  --field-config=field-path=geohash,order=ascending \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=price,order=ascending

create_supplier_quote_index \
  --field-config=field-path=geohash,order=ascending \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=article_id,order=ascending \
  --field-config=field-path=price,order=ascending

create_supplier_quote_index \
  --field-config=field-path=article_id,order=ascending \
  --field-config=field-path=status,order=ascending \
  --field-config=field-path=price,order=ascending

echo "=== Creating BigQuery dataset, table, and views ==="
bq --project_id="${PROJECT_ID}" --location="${REGION}" query \
  --use_legacy_sql=false < "${SCRIPT_DIR}/create_bq_views.sql"

echo "=== Ensuring GCS bucket for supplier bill snapshots: gs://${BILLS_BUCKET} ==="
if ! gcloud storage buckets describe "gs://${BILLS_BUCKET}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${BILLS_BUCKET}" \
    --project="${PROJECT_ID}" \
    --location="${REGION}" \
    --uniform-bucket-level-access
else
  echo "Bucket gs://${BILLS_BUCKET} already exists."
fi

echo "=== Ensuring Cloud Pub/Sub topic & subscription ==="
if ! gcloud pubsub topics describe "${PUBSUB_TOPIC}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud pubsub topics create "${PUBSUB_TOPIC}" --project="${PROJECT_ID}"
fi
if ! gcloud pubsub subscriptions describe "${PUBSUB_SUB}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud pubsub subscriptions create "${PUBSUB_SUB}" \
    --topic="${PUBSUB_TOPIC}" \
    --ack-deadline=60 \
    --project="${PROJECT_ID}"
fi

echo "=== Ensuring Artifact Registry Docker repository: ${AR_REPO} ==="
if ! gcloud artifacts repositories describe "${AR_REPO}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${AR_REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="Parchi backend container images" \
    --project="${PROJECT_ID}"
fi

echo "=== Ensuring Service Account & IAM bindings: ${SA_EMAIL} ==="
if ! gcloud iam service-accounts describe "${SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SA_NAME}" \
    --display-name="Parchi Backend Cloud Run SA" \
    --project="${PROJECT_ID}"
fi

for ROLE in \
  roles/datastore.user \
  roles/bigquery.dataEditor \
  roles/bigquery.jobUser \
  roles/storage.objectAdmin \
  roles/pubsub.publisher \
  roles/secretmanager.secretAccessor \
  roles/cloudtrace.agent \
  roles/aiplatform.user; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="${ROLE}" \
    --condition=None \
    >/dev/null
done

echo "=== Ensuring Secret Manager placeholders ==="
for SECRET_NAME in parchi-google-api-key parchi-gmail-credentials; do
  if ! gcloud secrets describe "${SECRET_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    gcloud secrets create "${SECRET_NAME}" \
      --replication-policy="automatic" \
      --project="${PROJECT_ID}"
    echo "Created empty secret placeholder: ${SECRET_NAME} (add version before production deploy)"
  fi
done

echo "=== GCP setup complete for ${PROJECT_ID} ==="
