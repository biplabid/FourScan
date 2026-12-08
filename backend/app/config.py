from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """FourScan API settings, read from environment variables or backend/.env."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # "mongo" (normal) or "memory" (no database; data is lost on restart — development only).
    store: str = "mongo"
    mongo_url: str = "mongodb://localhost:27017"
    mongo_db: str = "fourscan"

    # Signs FourScan session tokens. Must be set to a long random value outside development.
    jwt_secret: str = "dev-only-insecure-secret-change-me-before-deploying"
    session_hours: int = 24

    # OAuth client IDs whose Google tokens are accepted (comma-separated):
    # the Web client (ID tokens from the phone + web access tokens), later Android/iOS.
    google_client_ids: str = ""

    cors_origins: str = "http://localhost:8081"

    ai_analyses_per_month: int = 30
    ai_chats_per_month: int = 50
    # Safety cap on all AI calls per day across every user (guards the bill).
    ai_calls_per_day: int = 5000

    # Gemini API key from Google AI Studio, on a project with billing on (paid tier: prompts
    # are not used to train Google's models). Empty = AI features are switched off.
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"

    @property
    def client_ids(self) -> list[str]:
        return [c.strip() for c in self.google_client_ids.split(",") if c.strip()]

    @property
    def cors_origin_list(self) -> list[str]:
        return [c.strip() for c in self.cors_origins.split(",") if c.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
