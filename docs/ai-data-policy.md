# FourScan AI data policy by country

Checked 2026-12-08. This is an engineering review to build on, **not legal advice**. Have a
lawyer confirm it before launch, especially for the EU/UK and any country where you advertise.

## What data AI touches

- **Sent:** the OCR text of a scan, when the user has turned AI on. Never images, the user's
  name or email address.
- **Kept on the FourScan server:** for users with AI on, in countries where cloud AI is
  allowed: the scan text (for "Ask this document"), plus the AI's title, category, summary and
  key facts in the document index.
- **Deleted:** with the document, when the user turns AI off (text only), and with the account.
- **On-device AI** (Gemini Nano on supported Android phones) sends nothing anywhere; it is
  always tried first.

## Providers

| Provider | Used for | Data use (per provider, checked 2026-12-08) | Where | DPA |
|---|---|---|---|---|
| Gemini Nano (on the phone) | Naming, summary | Never leaves the phone | Phone | Not needed |
| Groq (free tier) | Naming, summary, questions | Does not retain inputs/outputs by default, except for reliability and abuse checks; Zero Data Retention can be switched on in Groq's console (Data Controls). No training without permission | USA | Groq offers a Data Processing Addendum; sign it before using Groq for EU/UK/CH users |
| Cerebras (free tier) | Same | Privacy policy: does not retain inputs and outputs of inference | USA | Ask Cerebras for a DPA before using it for EU/UK/CH users |
| Google Gemini API (paid tier) | Same; fallback | Paid tier: prompts not used to improve Google's products | Google | Covered by Google's paid-service data processing terms |
| Gemini API free tier | **Not used** | Used to improve Google's products; human review | | Google forbids it for apps serving EEA/UK/CH users |

**Before launch:** in the Groq console turn on Zero Data Retention; read and accept each
provider's current terms; re-check this table, because free-tier terms change.

## Rules by country (implemented in `backend/app/ai_policy.py`)

| Where the user is | Cloud AI | Providers | Why |
|---|---|---|---|
| Countries on Google's Gemini API list (most of the world, incl. India, USA, Brazil, Indonesia, Japan, Canada, Australia, Gulf states, most of Africa and Latin America) | Yes, after opt-in | Groq → Cerebras → Gemini | Consent-based laws (India DPDP Act 2023, Brazil LGPD, etc.) allow processing with clear notice and consent; the opt-in toggle and Settings text provide that |
| EEA (EU + Iceland, Liechtenstein, Norway), UK, Switzerland | Yes, after opt-in | Gemini only, until you sign Groq's/Cerebras' DPA (`GROQ_DPA_SIGNED=true`, `CEREBRAS_DPA_SIGNED=true`) | GDPR: processors need a written DPA (Art. 28) and safeguards for transfers to the USA (EU–US Data Privacy Framework certification or standard contractual clauses) |
| Not on Google's list: mainland China, Hong Kong, Macau, Russia, Belarus, Iran, North Korea, Cuba, Myanmar, Afghanistan, and a few territories | **No** | None; on-device AI and keyword naming only; the server keeps no scan text | Gemini is not offered there; US sanctions/export rules (Cuba, Iran, North Korea, Russia, Belarus); China's PIPL requires separate consent and approved contracts for sending personal data abroad |
| Unknown country | Yes, after opt-in | Gemini only (the strictest rules) | Safe default |

How the country is found: by default from the phone's region setting, which the app sends in
`X-FourScan-Country`. A user who changes the phone's region could pick other rules for
themselves; for an IP-based country put Cloudflare (free) or Google's load balancer in front
and set `COUNTRY_HEADER` (see `backend/DEPLOY.md`, step 5).

## Other obligations to cover

- **Privacy policy and Play Data safety form:** list scan text as "collected", shared with the
  processors above, encrypted in transit, deletable; name each AI provider and the countries
  where data is processed (USA).
- **Children:** FourScan does not check ages. India's DPDP Act needs verifiable parental consent
  under 18, GDPR 13–16 depending on the country, US COPPA under 13. Simplest: state in the
  terms and store listing that FourScan is for adults (18+), and rate the app accordingly.
- **Sensitive data:** medical, financial and ID documents are special categories under GDPR
  (Art. 9) and "sensitive" under many laws. The explicit opt-in is the legal basis; keep it
  off by default (it is) and keep the wording specific.
- **Access and deletion requests:** "Delete account" in the app removes everything on the server;
  Google Play also needs a web page for deletion requests.
- **Breach notification:** EU/UK 72 hours to the regulator; India's DPDP rules require notifying
  the Data Protection Board and affected users. Keep a contact and a short incident plan.
