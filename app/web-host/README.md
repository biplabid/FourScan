# FourScan Web hosting (Google Cloud Run)

FourScan Web is the Expo web export of this app, served by nginx as the Cloud Run service
`fourscan-web` in project `fourscan` (region `asia-south1`):
https://fourscan-web-364183213450.asia-south1.run.app

## Release a new version (PowerShell, in `app/`)

```powershell
$env:EXPO_PUBLIC_API_URL = "https://fourscan-api-364183213450.asia-south1.run.app"
$env:EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID = "364183213450-o43a5qgd8cu34aup36jjbp4npa2suc2k.apps.googleusercontent.com"
npx expo export -p web --output-dir web-host/dist
gcloud run deploy fourscan-web --source web-host --project fourscan --region asia-south1 `
  --allow-unauthenticated --cpu 1 --memory 128Mi --concurrency 200 --min-instances 0 --max-instances 5
```

Set the two variables in the same terminal: `.env.local` points at a local API and would be
used otherwise. `dist/` is not committed.

## One-time setup (done 2026-12-09)

- The web address is in the API's `CORS_ORIGINS` (Cloud Run service `fourscan-api`).
- The web address is an **Authorised JavaScript origin** of the Web OAuth client
  (Google Cloud console → Google Auth Platform → Clients → Web client).
- For a custom domain (for example `app.fourscan.example`), map it to `fourscan-web`, then
  add that origin to both lists above as well.
