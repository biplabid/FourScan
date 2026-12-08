# FourScan

Document & photo scanner for Android/iOS that saves to the user's own Google Drive,
plus a read-only web companion. See `FourScan – Solution Architecture (v1.1).html`.

| Folder | What |
| --- | --- |
| `app/` | Expo SDK 58 app — Android, iOS and FourScan Web from one codebase |
| `backend/` | FastAPI + MongoDB API: profile, settings, document index, AI quotas |

The backend and the web app each keep their terminal busy: run them in **two separate
terminals**, starting from the `FourScan` folder.

## Run the backend (terminal 1)

```powershell
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt -r requirements-dev.txt
copy .env.example .env      # then fill in MONGO_URL, JWT_SECRET, GOOGLE_CLIENT_IDS
.venv\Scripts\python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
.venv\Scripts\python -m pytest     # tests (no database needed)
```

`STORE=memory` in `.env` runs without MongoDB (data is lost on restart).

## Run the app (terminal 2)

While the Google consent screen is in **Testing**, only accounts listed under
Google Auth Platform → Audience → Test users can sign in (otherwise: `Error 403: access_denied`).

```powershell
cd app
npm install
copy .env.example .env.local   # Web client ID + API URL
npx expo start --web           # FourScan Web on http://localhost:8081
npx expo start                 # Expo Go preview (no Google sign-in in Expo Go)
```

Google sign-in on a phone needs a development build:
`npx eas-cli@latest build --profile development --platform android`.
For a phone to reach the API, set `EXPO_PUBLIC_API_URL` to your PC's LAN IP
(for example `http://192.168.1.20:8000`) and start uvicorn with `--host 0.0.0.0`.

Checks: `npx tsc --noEmit` and `npx expo lint` in `app/`.
