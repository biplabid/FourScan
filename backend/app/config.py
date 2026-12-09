from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """FourScan API settings, read from environment variables or backend/.env."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # "development" or "production". Production refuses unsafe settings at start-up.
    environment: str = "development"

    # "mongo" (normal) or "memory" (no database; data is lost on restart — development only).
    store: str = "mongo"
    mongo_url: str = "mongodb://localhost:27017"
    mongo_db: str = "fourscan"
    # Connections per server instance. Keep instances × this under the Atlas tier's limit.
    mongo_max_pool: int = 50

    # Signs FourScan session tokens. Must be set to a long random value outside development.
    jwt_secret: str = "dev-only-insecure-secret-change-me-before-deploying"
    session_hours: int = 24

    # OAuth client IDs whose Google tokens are accepted (comma-separated):
    # the Web client (ID tokens from the phone + web access tokens), later Android/iOS.
    google_client_ids: str = ""

    cors_origins: str = "http://localhost:8081"

    # Requests per minute per signed-in user (and per IP address for sign-in).
    rate_limit_per_minute: int = 120
    auth_rate_limit_per_minute: int = 20

    # Header with the client's country set by a proxy in front of the API, e.g. "CF-IPCountry"
    # (Cloudflare) or "X-Client-Geo-Location" (Google load balancer). Empty = trust the
    # country the app reports from the phone's region settings.
    country_header: str = ""

    # Development only: accept fake sign-in tokens and use a fake AI, for load tests.
    loadtest_mode: bool = False

    ai_analyses_per_month: int = 30
    ai_chats_per_month: int = 50
    # Safety cap on all AI calls per day across every user (guards the bill).
    ai_calls_per_day: int = 5000

    # Gemini API key from Google AI Studio, on a project with billing on (paid tier: prompts
    # are not used to train Google's models). Empty = AI features are switched off.
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"

    # Free-first chain: providers tried in this order; those without a key are skipped.
    ai_providers: str = "groq,cerebras,gemini"
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    groq_max_chars: int = 12_000  # free tier allows few tokens per minute
    groq_dpa_signed: bool = False  # set true once Groq's DPA is signed: allows EU/UK/CH users
    cerebras_api_key: str = ""
    cerebras_model: str = "gpt-oss-120b"
    cerebras_max_chars: int = 24_000
    cerebras_dpa_signed: bool = False

    @property
    def provider_order(self) -> list[str]:
        return [p.strip().lower() for p in self.ai_providers.split(",") if p.strip()]

    @property
    def dpa_signed(self) -> frozenset[str]:
        signed = {"groq": self.groq_dpa_signed, "cerebras": self.cerebras_dpa_signed}
        return frozenset(name for name, ok in signed.items() if ok)

    def production_problems(self) -> list[str]:
        """Settings that must not reach production."""
        problems = []
        if self.jwt_secret.startswith("dev-only") or len(self.jwt_secret) < 32:
            problems.append("JWT_SECRET must be a long random value.")
        if self.store != "mongo":
            problems.append("STORE must be mongo.")
        if self.loadtest_mode:
            problems.append("LOADTEST_MODE must be off.")
        if not self.client_ids:
            problems.append("GOOGLE_CLIENT_IDS is empty.")
        if any("localhost" in o for o in self.cors_origin_list):
            problems.append("CORS_ORIGINS still lists localhost.")
        return problems

    @property
    def client_ids(self) -> list[str]:
        return [c.strip() for c in self.google_client_ids.split(",") if c.strip()]

    @property
    def cors_origin_list(self) -> list[str]:
        return [c.strip() for c in self.cors_origins.split(",") if c.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
