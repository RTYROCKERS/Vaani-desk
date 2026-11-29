"""Meta WhatsApp Cloud API client for OTP verification and booking QR + live tracker delivery."""
from __future__ import annotations

import logging
import re
from typing import Any

import httpx

log = logging.getLogger("opd.whatsapp")


class WhatsAppError(RuntimeError):
    """Raised when Meta WhatsApp Cloud API returns an error or is unreachable."""


def format_wa_phone(phone: str, country_code: str = "91") -> str:
    """Normalize a local or E.164 phone string into digits-only international format (e.g. 919876543210)."""
    digits = re.sub(r"\D+", "", phone or "")
    cc = re.sub(r"\D+", "", country_code or "91") or "91"
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10:
        return f"{cc}{digits}"
    return digits


class WhatsAppClient:
    """Thin async adapter over Meta WhatsApp Cloud API (Graph API).

    When WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID is empty, `.enabled` is False and the app
    falls back cleanly to demo OTP / on-screen QR with zero errors.
    """

    def __init__(
        self,
        token: str,
        phone_number_id: str,
        *,
        api_version: str = "v21.0",
        base_url: str = "https://graph.facebook.com",
        country_code: str = "91",
        otp_template: str = "",
        booking_template: str = "",
        emergency_template: str = "",
        timeout_s: float = 10.0,
    ):
        self.token = token.strip().strip('"').strip("'")
        self.phone_number_id = phone_number_id.strip().strip('"').strip("'")
        self.api_version = api_version.strip().strip("/") or "v21.0"
        self.base_url = base_url.rstrip("/")
        self.country_code = country_code.strip() or "91"
        self.otp_template = otp_template.strip()
        self.booking_template = booking_template.strip()
        self.emergency_template = emergency_template.strip()
        self.timeout_s = max(2.0, float(timeout_s))
        self._client: httpx.AsyncClient | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.token and self.phone_number_id)

    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=f"{self.base_url}/{self.api_version}",
                timeout=httpx.Timeout(self.timeout_s, connect=5.0),
                headers={"Authorization": f"Bearer {self.token}"},
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _post_message(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not self.enabled:
            raise WhatsAppError("WhatsApp Cloud API is not configured")
        try:
            res = await self.client().post(f"/{self.phone_number_id}/messages", json=payload)
        except httpx.HTTPError as exc:
            raise WhatsAppError(f"WhatsApp network error: {type(exc).__name__}") from exc
        if res.status_code >= 400:
            detail = ""
            try:
                err = res.json().get("error") or {}
                detail = f" ({err.get('code')}: {err.get('message')})" if err else ""
            except Exception:  # noqa: BLE001
                detail = ""
            raise WhatsAppError(f"WhatsApp API HTTP {res.status_code}{detail}")
        return res.json()

    async def upload_media(
        self,
        data: bytes,
        *,
        filename: str = "opd-qr.png",
        mime_type: str = "image/png",
    ) -> str:
        """Upload a QR PNG to Meta's Media API and return its media_id."""
        if not self.enabled:
            raise WhatsAppError("WhatsApp Cloud API is not configured")
        try:
            res = await self.client().post(
                f"/{self.phone_number_id}/media",
                data={"messaging_product": "whatsapp", "type": mime_type},
                files={"file": (filename, data, mime_type)},
            )
        except httpx.HTTPError as exc:
            raise WhatsAppError(f"WhatsApp media upload error: {type(exc).__name__}") from exc
        if res.status_code >= 400:
            raise WhatsAppError(f"WhatsApp media upload HTTP {res.status_code}")
        media_id = (res.json() or {}).get("id")
        if not media_id:
            raise WhatsAppError("WhatsApp media upload returned no media id")
        return str(media_id)

    async def send_otp(
        self,
        phone: str,
        code: str,
        *,
        hospital_name: str = "SRN Aspatal",
    ) -> dict[str, Any]:
        to = format_wa_phone(phone, self.country_code)
        if self.otp_template:
            payload: dict[str, Any] = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "template",
                "template": {
                    "name": self.otp_template,
                    "language": {"code": "en"},
                    "components": [
                        {"type": "body", "parameters": [{"type": "text", "text": code}]},
                        {
                            "type": "button",
                            "sub_type": "url",
                            "index": "0",
                            "parameters": [{"type": "text", "text": code}],
                        },
                    ],
                },
            }
        else:
            body = (
                f"*{hospital_name} OPD*\n\n"
                f"आपका वेरिफिकेशन OTP: *{code}*\n"
                f"Your verification OTP is *{code}* (valid for 5 minutes).\n\n"
                "कृपया यह OTP किसी के साथ साझा न करें।"
            )
            payload = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "text",
                "text": {"preview_url": False, "body": body},
            }
        return await self._post_message(payload)

    async def send_booking_qr(
        self,
        phone: str,
        *,
        ref_code: str,
        opd_name_en: str,
        opd_name_hi: str,
        room_number: str,
        wayfinding_hi: str,
        checkin_cutoff_hhmm: str,
        track_url: str,
        qr_png_bytes: bytes,
        hospital_name: str = "SRN Aspatal",
    ) -> dict[str, Any]:
        to = format_wa_phone(phone, self.country_code)
        media_id = await self.upload_media(qr_png_bytes, filename=f"{ref_code}-qr.png", mime_type="image/png")

        if self.booking_template:
            payload: dict[str, Any] = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "template",
                "template": {
                    "name": self.booking_template,
                    "language": {"code": "en"},
                    "components": [
                        {
                            "type": "header",
                            "parameters": [{"type": "image", "image": {"id": media_id}}],
                        },
                        {
                            "type": "body",
                            "parameters": [
                                {"type": "text", "text": ref_code},
                                {"type": "text", "text": opd_name_en},
                                {"type": "text", "text": room_number},
                                {"type": "text", "text": checkin_cutoff_hhmm},
                                {"type": "text", "text": track_url},
                            ],
                        },
                    ],
                },
            }
        else:
            caption = (
                f"*{hospital_name} — OPD Pre-Booking Confirmed*\n\n"
                f"Ref: *{ref_code}*\n"
                f"OPD: {opd_name_hi} ({opd_name_en})\n"
                f"कमरा / Room {room_number} — {wayfinding_hi}\n"
                f"Check-in cutoff: *{checkin_cutoff_hhmm}*\n\n"
                f"लाइव कतार देखें / Live Queue Tracker:\n{track_url}\n\n"
                "काउंटर पर यह QR कोड दिखाएँ। Show this QR at the registration counter."
            )
            payload = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "image",
                "image": {"id": media_id, "caption": caption},
            }
        return await self._post_message(payload)

    async def send_emergency_update(self, phone: str, *, lines: list[str], link: str,
                                    hospital_name: str = "SRN Aspatal") -> dict[str, Any]:
        """Ambulance / room / doctor status for an emergency case, with the live status link.

        lines = [case_ref, trip status, ambulance unit, ETA, room, doctor assigned, link]. With
        WHATSAPP_EMERGENCY_TEMPLATE set, they are the template's body parameters (approved Utility template);
        otherwise a plain text message (works inside the 24-hour customer-service window / test numbers)."""
        to = format_wa_phone(phone, self.country_code)
        if self.emergency_template:
            payload: dict[str, Any] = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "template",
                "template": {
                    "name": self.emergency_template,
                    "language": {"code": "en"},
                    "components": [{"type": "body", "parameters": [{"type": "text", "text": v} for v in lines]}],
                },
            }
        else:
            ref, trip, unit, eta, room, doctor, _ = lines
            body = (
                f"*{hospital_name} — Emergency {ref}*\n\n"
                f"एम्बुलेंस / Ambulance: {unit} · {trip}\n"
                f"पहुँचने में / ETA: {eta}\n"
                f"कमरा / Room: {room}\n"
                f"डॉक्टर / Doctor assigned: {doctor}\n\n"
                f"लाइव स्थिति / Live status:\n{link}\n\n"
                "जान का खतरा हो तो तुरंत 108 पर कॉल करें। If life is in danger, call 108 now."
            )
            payload = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to,
                "type": "text",
                "text": {"preview_url": False, "body": body},
            }
        return await self._post_message(payload)
