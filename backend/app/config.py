"""Environment-driven configuration. Every value has a safe default so the app boots with zero secrets."""
from __future__ import annotations

from functools import lru_cache
import os
from pathlib import Path

from dotenv import load_dotenv
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="ignore", case_sensitive=False)

    app_env: str = Field("development", description="development | test | production")
    app_version: str = "0.1.0"
    log_level: str = "INFO"
    log_json: bool = True

    # Storage
    data_dir: Path = BACKEND_DIR / "data"
    db_path: Path | None = None          # defaults to <data_dir>/hospital.db
    audio_dir: Path | None = None        # defaults to <data_dir>/audio
    retention_days: int = 30
    orphan_audio_hours: int = 24
    retention_interval_s: int = 300      # 0 disables the background worker (tests)

    # Hospital / service day
    timezone: str = "Asia/Kolkata"
    service_day_end: str = "23:59"
    checkin_window_hours: float = 3.0    # pre-booked lapse after this many hours (capped at day end)
    hospital_name_hi: str = "SRN Aspatal"

    # AI box (private). Empty AI_BASE_URL => no AI, deterministic fallbacks only.
    demo_mode: bool = True
    ai_base_url: str = ""
    whisper_model: str = "base"
    ollama_model: str = "qwen2.5:3b"
    # Google Gemini multimodal STT (free tier via AI Studio, all Indian languages + English)
    gemini_api_key: str = ""
    gemini_stt_model: str = "gemini-3.8-flash"
    gemini_base_url: str = "https://generativelanguage.googleapis.com"
    # Sarvam AI Speech-to-Text (22 Indian languages + English)
    sarvam_api_key: str = ""
    sarvam_stt_model: str = "saaras:v4"
    sarvam_stt_language: str = "unknown"
    sarvam_stt_mode: str = "transcribe"
    sarvam_base_url: str = "https://api.sarvam.ai"
    # Groq Audio Transcription API (optional cloud STT)
    groq_api_key: str = ""
    groq_stt_model: str = "whisper-large-v3"
    groq_stt_language: str = ""
    groq_stt_prompt: str = ""
    groq_base_url: str = "https://api.groq.com/openai/v1"
    # Meta WhatsApp Cloud API (optional: sends real WhatsApp OTP + booking QR PNG & tracker link)
    whatsapp_token: str = ""
    whatsapp_phone_number_id: str = ""
    whatsapp_api_version: str = "v21.0"
    whatsapp_base_url: str = "https://graph.facebook.com"
    whatsapp_country_code: str = "91"
    whatsapp_otp_template: str = ""
    whatsapp_booking_template: str = ""
    whatsapp_timeout_s: float = 10.0
    llm_timeout_s: float = 8.0
    stt_timeout_s: float = 20.0
    tts_timeout_s: float = 8.0
    ai_health_timeout_s: float = 2.0
    ai_health_ttl_s: float = 30.0        # /api/config features re-probe the AI box at most this often
    max_audio_bytes: int = 5 * 1024 * 1024

    # Web / security
    frontend_dir: Path | None = None     # defaults to ../frontend (repo root) or ./frontend (container)
    allowed_origins: str = "http://localhost:8000,http://127.0.0.1:8000,http://localhost:8080,http://127.0.0.1:8080"
    frontend_base_url: str = "http://localhost:8000"
    staff_pin: str = ""                  # required in production; empty => staff auth disabled outside production
    demo_otp_visible: bool = True        # show simulated OTP in API response (no SMS provider)
    enable_docs: bool = True
    stt_low_confidence: float = 0.72

    @field_validator("app_env")
    @classmethod
    def _env(cls, v: str) -> str:
        v = v.lower().strip()
        if v not in {"development", "test", "production"}:
            raise ValueError("APP_ENV must be development, test or production")
        return v

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def resolved_db_path(self) -> Path:
        return self.db_path or (self.data_dir / "hospital.db")

    @property
    def resolved_audio_dir(self) -> Path:
        return self.audio_dir or (self.data_dir / "audio")

    @property
    def resolved_frontend_dir(self) -> Path | None:
        if self.frontend_dir is not None:
            return self.frontend_dir if self.frontend_dir.is_dir() else None
        for cand in (
            BACKEND_DIR.parent / "frontend" / "dist",
            BACKEND_DIR / "frontend" / "dist",
            BACKEND_DIR.parent / "frontend",
            BACKEND_DIR / "frontend",
        ):
            if cand.is_dir():
                return cand
        return None

    @property
    def origins(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def ai_enabled(self) -> bool:
        return bool(self.ai_base_url.strip())

    @property
    def staff_auth_enabled(self) -> bool:
        return bool(self.staff_pin) or self.is_production


@lru_cache
def get_settings() -> Settings:
    if os.environ.get("APP_ENV", "").lower() != "test":
        load_dotenv(BACKEND_DIR.parent / ".env", override=False)
        load_dotenv(BACKEND_DIR / ".env", override=False)
    return Settings()
