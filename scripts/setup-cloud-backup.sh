#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-garaz-sklad-2026}"
REGION="${REGION:-europe-west2}"
DATABASE_ID="${DATABASE_ID:-garaz-sklad-db}"
BUCKET_NAME="${BUCKET_NAME:-${PROJECT_ID}-firestore-backups}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "1) Creating backup bucket gs://${BUCKET_NAME} in ${REGION}..."
gcloud storage buckets create "gs://${BUCKET_NAME}" \
  --project="${PROJECT_ID}" \
  --location="${REGION}" \
  --uniform-bucket-level-access \
  --quiet

echo "2) Applying 90-day retention lifecycle policy..."
gcloud storage buckets update "gs://${BUCKET_NAME}" \
  --lifecycle-file="${SCRIPT_DIR}/backup-lifecycle-90d.json" \
  --quiet

echo "3) Granting Firestore service agent write access..."
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)' --quiet)"
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET_NAME}" \
  --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-firestore.iam.gserviceaccount.com" \
  --role="roles/storage.objectAdmin" \
  --quiet

echo "4) Creating weekly Cloud Scheduler job (Sundays 03:30 UTC)..."
gcloud services enable cloudscheduler.googleapis.com --project="${PROJECT_ID}" --quiet
gcloud scheduler jobs create http garaz-sklad-weekly-backup \
  --project="${PROJECT_ID}" \
  --location="${REGION}" \
  --schedule="30 3 * * 0" \
  --time-zone="Etc/UTC" \
  --uri="https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}:exportDocuments" \
  --http-method=POST \
  --headers="Content-Type=application/json" \
  --message-body="{\"outputUriPrefix\":\"gs://${BUCKET_NAME}/weekly\"}" \
  --oauth-service-account-email="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --oauth-token-scope="https://www.googleapis.com/auth/datastore" \
  --quiet
