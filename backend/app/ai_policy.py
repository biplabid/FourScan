"""Which AI services may see a user's scan text, by the user's country.

Rules (see docs/ai-data-policy.md for the reasoning; this is not legal advice):

1. Cloud AI is offered only where Google makes the Gemini API available
   (https://ai.google.dev/gemini-api/docs/available-regions, checked 2026-12-08). Elsewhere,
   for example mainland China, Hong Kong, Russia, Belarus, Iran, North Korea, Cuba, Myanmar and
   Afghanistan, scans are named on the phone only (on-device AI or keywords), and FourScan does
   not keep their text.
2. In the EEA, the UK and Switzerland (GDPR) only providers with a data processing agreement
   in place may be used. Paid Gemini has one by default; the free tiers (Groq, Cerebras) are
   used there only if the operator has signed theirs (GROQ_DPA_SIGNED, CEREBRAS_DPA_SIGNED).
   Google's terms also forbid the Gemini free tier for users there, which FourScan never uses.
3. When the country is unknown, the strictest rules (2) apply.
4. Everywhere, AI is opt-in: nothing is sent until the user turns AI on.
"""

from dataclasses import dataclass

# ISO 3166-1 alpha-2 codes (plus XK, Kosovo) where the Gemini API is available.
GEMINI_COUNTRIES = frozenset(
    [
    "AD", "AE", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU", "AW", "AX", "AZ", "BA",
    "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS", "BT",
    "BW", "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CO", "CR", "CV", "CW",
    "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE", "EG", "EH", "ER", "ES", "ET",
    "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF", "GG", "GH", "GI", "GL", "GM",
    "GN", "GQ", "GR", "GS", "GT", "GU", "GW", "GY", "HM", "HN", "HR", "HT", "HU", "ID", "IE", "IL",
    "IM", "IN", "IO", "IQ", "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN",
    "KR", "KW", "KY", "KZ", "LA", "LB", "LC", "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA",
    "MC", "MD", "ME", "MG", "MH", "MK", "ML", "MN", "MP", "MR", "MS", "MT", "MU", "MV", "MW", "MX",
    "MY", "MZ", "NA", "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM", "PA",
    "PE", "PG", "PH", "PK", "PL", "PM", "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS",
    "RW", "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SK", "SL", "SM", "SN", "SO", "SR", "SS",
    "ST", "SV", "SY", "SZ", "TC", "TD", "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO", "TR", "TT",
    "TV", "TW", "TZ", "UA", "UG", "UM", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU",
    "WF", "WS", "XK", "YE", "ZA", "ZM", "ZW",
    ]
)  # fmt: skip

# GDPR: EU members (with outermost regions coded separately), EEA, UK and Switzerland.
GDPR_COUNTRIES = frozenset(
    "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE "
    "IS LI NO GB CH AX GF GP MQ RE YT MF".split()
)

# Providers that keep a data processing agreement on file by default (paid Gemini API terms).
DPA_BY_DEFAULT = frozenset({"gemini"})


@dataclass(frozen=True)
class Policy:
    country: str | None
    region: str  # "standard", "gdpr" or "unavailable"
    providers: tuple[str, ...]  # cloud providers allowed, in chain order

    @property
    def cloud_allowed(self) -> bool:
        return bool(self.providers)

    def describe(self) -> str:
        if self.region == "unavailable":
            return (
                "Cloud AI is not offered in your country. FourScan names and sorts scans on your "
                "phone instead."
            )
        names = ", ".join(PROVIDER_LABELS.get(p, p) for p in self.providers) or "none"
        if self.region == "gdpr":
            return f"Under GDPR rules, your scan text is processed only by: {names}."
        return f"Your scan text may be processed by: {names}."


PROVIDER_LABELS = {
    "gemini": "Google Gemini",
    "groq": "Groq",
    "cerebras": "Cerebras",
}


def normalise_country(value: str | None) -> str | None:
    if not value:
        return None
    code = value.strip().upper()[:2]
    if len(code) != 2 or not code.isalpha() or code in ("XX", "ZZ", "T1"):  # unknown / Tor
        return None
    return code


def policy_for(
    country: str | None, configured: list[str], dpa_signed: frozenset[str] = frozenset()
) -> Policy:
    """`configured` is the provider chain order; returns the subset this user may use."""
    code = normalise_country(country)
    if code is not None and code not in GEMINI_COUNTRIES:
        return Policy(code, "unavailable", ())
    strict = code is None or code in GDPR_COUNTRIES
    if strict:
        allowed = tuple(p for p in configured if p in DPA_BY_DEFAULT or p in dpa_signed)
        return Policy(code, "gdpr", allowed)
    return Policy(code, "standard", tuple(configured))
