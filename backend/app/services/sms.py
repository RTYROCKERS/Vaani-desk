"""TextBee Android SMS gateway client for booking confirmations, tokens, and emergency updates."""
from __future__ import annotations

import logging
import re
from typing import Any

import httpx

log = logging.getLogger("opd.sms")


class SmsError(RuntimeError):
    """Raised when TextBee SMS API returns an error or is unreachable."""


def format_e164_phone(phone: str, country_code: str = "91") -> str:
    """Normalize a local or international phone string into E.164 format (e.g. +919876543210)."""
    digits = re.sub(r"\D+", "", phone or "")
    cc = re.sub(r"\D+", "", country_code or "91") or "91"
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10:
        return f"+{cc}{digits}"
    if len(digits) < 7:
        raise SmsError("Invalid phone number")
    return f"+{digits}"


class TextBeeSmsClient:
    """Thin async adapter over TextBee's REST API (https://api.textbee.dev/api/v1/gateway/send-sms).

    When TEXTBEE_API_KEY is empty, `.enabled` is False and the app runs with zero errors.
    `device_id` is optional: if omitted, TextBee routes through the account's default Android device.
    """

    def __init__(
        self,
        api_key: str,
        device_id: str = "",
        *,
        base_url: str = "https://api.textbee.dev/api/v1",
        country_code: str = "91",
        timeout_s: float = 10.0,
    ):
        self.api_key = api_key.strip().strip('"').strip("'")
        self.device_id = device_id.strip().strip('"').strip("'")
        self.base_url = base_url.rstrip("/")
        self.country_code = country_code.strip() or "91"
        self.timeout_s = max(2.0, float(timeout_s))
        self._client: httpx.AsyncClient | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.api_key)

    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self.base_url,
                timeout=httpx.Timeout(self.timeout_s, connect=5.0),
                headers={"x-api-key": self.api_key},
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def send_sms(self, phone: str, message: str) -> dict[str, Any]:
        if not self.enabled:
            raise SmsError("TextBee SMS API is not configured")
        to = format_e164_phone(phone, self.country_code)
        payload: dict[str, Any] = {
            "recipients": [to],
            "message": message.strip(),
        }
        if self.device_id:
            payload["deviceId"] = self.device_id
        try:
            res = await self.client().post("/gateway/send-sms", json=payload)
        except httpx.HTTPError as exc:
            raise SmsError(f"TextBee network error: {type(exc).__name__}") from exc
        if res.status_code >= 400:
            detail = ""
            try:
                body = res.json()
                err = body.get("message") or body.get("error")
                if isinstance(err, list):
                    err = ", ".join(str(x) for x in err)
                detail = f" ({err})" if err else ""
            except Exception:  # noqa: BLE001
                detail = ""
            raise SmsError(f"TextBee API HTTP {res.status_code}{detail}")
        try:
            return res.json()
        except ValueError:
            return {"ok": True}

    async def send_otp(
        self,
        phone: str,
        code: str,
        *,
        hospital_name: str = "SRN Aspatal",
    ) -> dict[str, Any]:
        msg = (
            f"{hospital_name} OPD Verification OTP: {code}\n"
            f"Valid for 5 minutes. Do not share this OTP with anyone."
        )
        return await self.send_sms(phone, msg)

    async def send_booking_confirmation(
        self,
        phone: str,
        *,
        ref_code: str,
        opd_name_en: str,
        room_number: str,
        checkin_cutoff_hhmm: str,
        track_url: str,
        hospital_name: str = "SRN Aspatal",
    ) -> dict[str, Any]:
        msg = (
            f"{hospital_name} OPD Pre-Booking Confirmed\n"
            f"Ref: {ref_code} | {opd_name_en} (Room {room_number})\n"
            f"Check-in before: {checkin_cutoff_hhmm}\n"
            f"Live Queue: {track_url}"
        )
        return await self.send_sms(phone, msg)

    async def send_token_issued(
        self,
        phone: str,
        *,
        token_number: int,
        opd_name_en: str,
        room_number: str,
        track_url: str,
        hospital_name: str = "SRN Aspatal",
    ) -> dict[str, Any]:
        msg = (
            f"{hospital_name} OPD Token #{token_number}\n"
            f"{opd_name_en} — Room {room_number}\n"
            f"Live Queue: {track_url}"
        )
        return await self.send_sms(phone, msg)

    async def send_emergency_confirmation(
        self,
        phone: str,
        *,
        case_ref: str,
        status_url: str,
        hospital_name: str = "SRN Aspatal",
    ) -> dict[str, Any]:
        msg = (
            f"{hospital_name} Emergency Request {case_ref} received.\n"
            f"For immediate help call 108.\n"
            f"Live Status: {status_url}"
        )
        return await self.send_sms(phone, msg)
