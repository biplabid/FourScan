# Deploying the FourScan API (Google Cloud Run)

Cloud Run runs the container in `Dockerfile`, gives it HTTPS, and adds instances as traffic
grows (and removes them when it falls). Files never pass through the API, so it stays small:
one instance with 1 vCPU served about 170 requests/s for 500 simultaneous users in the local load
test (see "Load test").

Commands are for PowerShell on Windows; run them in `backend/`. Replace `fourscan-prod` with your
Google Cloud project ID (the FourScan project that holds the OAuth clients).

## 1. One-time setup

```powershell
gcloud auth login
gcloud config set project fourscan-prod
gcloud config set run/region asia-south1          # Mumbai; pick the region nearest most users
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

MongoDB Atlas: create (or move) the cluster in the matching cloud region (GCP Mumbai), turn on
backups, and create a database user for the API. Cloud Run has no fixed outgoing IP address, so
either allow `0.0.0.0/0` in Atlas Network Access (the database password still protects it) or
set up a Serverless VPC connector with Cloud NAT and allow only its static IP (recommended once
you have users; about US$ 7–10 a month).

## 2. Secrets (never in the image or in Git)

```powershell
# A new random sign-in secret:
python -c "import secrets; print(secrets.token_urlsafe(48))" | gcloud secrets create fourscan-jwt-secret --data-file=-
"mongodb+srv://USER:PASSWORD@CLUSTER/?retryWrites=true&w=majority" | gcloud secrets create fourscan-mongo-url --data-file=-
"YOUR_GEMINI_KEY"   | gcloud secrets create fourscan-gemini-key --data-file=-
"YOUR_GROQ_KEY"     | gcloud secrets create fourscan-groq-key --data-file=-
"YOUR_CEREBRAS_KEY" | gcloud secrets create fourscan-cerebras-key --data-file=-

# Let Cloud Run's service account read them:
$sa = "$(gcloud projects describe fourscan-prod --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
foreach ($s in "fourscan-jwt-secret","fourscan-mongo-url","fourscan-gemini-key","fourscan-groq-key","fourscan-cerebras-key") {
  gcloud secrets add-iam-policy-binding $s --member="serviceAccount:$sa" --role="roles/secretmanager.secretAccessor"
}
```

To change a key later: `"NEW" | gcloud secrets versions add fourscan-groq-key --data-file=-`,
then redeploy (step 3).

## 3. Deploy

```powershell
gcloud run deploy fourscan-api --source . `
  --allow-unauthenticated `
  --cpu 1 --memory 512Mi `
  --concurrency 80 --min-instances 1 --max-instances 20 `
  --set-env-vars "ENVIRONMENT=production,STORE=mongo,MONGO_DB=fourscan,MONGO_MAX_POOL=20,GOOGLE_CLIENT_IDS=WEB_CLIENT_ID,ANDROID_CLIENT_ID,CORS_ORIGINS=https://YOUR_WEB_DOMAIN" `
  --set-secrets "JWT_SECRET=fourscan-jwt-secret:latest,MONGO_URL=fourscan-mongo-url:latest,GEMINI_API_KEY=fourscan-gemini-key:latest,GROQ_API_KEY=fourscan-groq-key:latest,CEREBRAS_API_KEY=fourscan-cerebras-key:latest"
```

- `--allow-unauthenticated` is right: the API checks FourScan sign-in itself.
- `ENVIRONMENT=production` makes the API refuse to start with unsafe settings (default sign-in
  secret, in-memory store, localhost in CORS, load-test mode).
- `--min-instances 1` avoids a slow first request after quiet periods (about US$ 10–15 a month);
  use 0 while you have few users.
- Connections: `max-instances × MONGO_MAX_POOL` (20 × 20 = 400) must stay under your Atlas tier's
  connection limit (M0/Flex: 500). Raise both together when you move to M10+.
- Commas inside `GOOGLE_CLIENT_IDS` work in `--set-env-vars` only with a custom delimiter; if
  gcloud complains, use `--set-env-vars "^@^ENVIRONMENT=production@GOOGLE_CLIENT_IDS=a,b@…"`.

The command prints the service URL (`https://fourscan-api-….run.app`). Check it:
`curl https://fourscan-api-….run.app/api/health`. A custom domain such as `api.fourscan.app` can be
mapped with `gcloud beta run domain-mappings create` (or through Cloudflare, below).

## 4. Point the apps at it

- `app/eas.json`, production (and preview) profile: `"env": { "EXPO_PUBLIC_API_URL": "https://…" }`,
  then build with `npx eas-cli@latest build -p android --profile production`.
- FourScan Web: set the same variable when building/hosting it, and add the web address to the
  Web OAuth client's authorised JavaScript origins.

## 5. Country detection (for the AI data policy)

The AI rules depend on the user's country (`app/ai_policy.py`). By default the API uses the
country the app reports from the phone's region setting (`X-FourScan-Country`). For an IP-based
country, put a proxy in front and name its header:

- **Cloudflare** (free): proxy your API domain through Cloudflare and set
  `COUNTRY_HEADER=CF-IPCountry`.
- **Google external HTTPS load balancer** (about US$ 18 a month): add the custom request header
  `X-Client-Geo-Location: {client_region}` and set `COUNTRY_HEADER=X-Client-Geo-Location`.

If you use a proxy, make sure clients cannot reach Cloud Run directly with a forged header
(Cloud Run ingress setting "internal and load balancing").

## 6. Load test

Run it against a **staging** service (a second Cloud Run service with its own empty database),
never against production. It needs load-test mode (fake Google sign-in, fake AI, so it is free):

```powershell
gcloud run deploy fourscan-api-staging --source . --allow-unauthenticated `
  --set-env-vars "STORE=memory,LOADTEST_MODE=true,AUTH_RATE_LIMIT_PER_MINUTE=1000000,AI_ANALYSES_PER_MONTH=1000000,AI_CHATS_PER_MONTH=1000000,AI_CALLS_PER_DAY=100000000,GOOGLE_CLIENT_IDS=x" `
  --max-instances 10
# From a different machine or several terminals (one generator process handles ~100 users well):
python loadtest/run.py --base-url https://fourscan-api-staging-….run.app --users 100 --duration 120 --id-offset 0
python loadtest/run.py --base-url https://fourscan-api-staging-….run.app --users 100 --duration 120 --id-offset 1000
# …
gcloud run services delete fourscan-api-staging   # afterwards
```

`STORE=memory` keeps one copy of the data per instance, which is fine for measuring the API but
not the database. For a full test, point staging at a separate Atlas cluster instead.

Local results (2026-12-08, one Uvicorn process on the development PC, memory store, fake AI
with 0.8–2.5 s delays):

| Simultaneous users | Requests/s | Typical request p95 | Errors |
|---|---|---|---|
| 100 (1 generator) | ~35 | 25–45 ms | 0 |
| 500 (5 generators) | ~170 | 46–52 ms | 0 |
| 1,000 (10 generators) | ~210 | 3.5–5 s | ~2% connection errors, no server errors |

At 1,000 users the single process was saturated while the same PC also ran ten load generators,
so this row says "one instance is full", not where the limit is; on Cloud Run, more instances
start at `--concurrency 80`. Confirm with the staging test above.

## 7. Operations checklist

- Billing alerts on the Google Cloud project; a monthly budget on the Gemini key.
- Cloud Run logs: AI provider failures are logged as `fourscan.ai` warnings (never document text).
- Uptime check on `/api/health` (Cloud Monitoring, free tier).
- Atlas: backups on; alerts for connections and storage.

## Current deployment (2026-12-09)

- Project `fourscan`, region `asia-south1`, service `fourscan-api`.
- URL: https://fourscan-api-364183213450.asia-south1.run.app (set in `app/eas.json` for the
  preview and production profiles).
- `--min-instances 0` for now (no idle cost; first request after a quiet spell is slower).
- `CORS_ORIGINS` is empty until FourScan Web has a public address.
- Atlas Network Access allows `0.0.0.0/0`.
