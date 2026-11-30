"""Pydantic v2 schemas: request bodies, LLM brief contract and WebSocket event envelope."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

OpdCode = Literal["MED", "ORTHO", "ENT", "GYN", "PAED"]
PriorityReason = Literal["SENIOR_60_PLUS", "PREGNANT", "DISABLED", "NONE"]
DoctorStatus = Literal["IN_OPD", "ON_BREAK", "CLOSED"]
Gender = Literal["M", "F", "O", "UNKNOWN"]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Demographics(_Body):
    patient_name: str | None = Field(None, max_length=80)
    patient_age: int | None = Field(None, ge=0, le=120)
    gender: Gender | None = None
    phone: str | None = Field(None, max_length=20)


class KioskSubmit(Demographics):
    transcript: str = Field("", max_length=2000)
    answers: dict[str, Any] = Field(default_factory=dict)
    audio_ref: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    consent: bool = True


class KioskUnderstand(_Body):
    text: str = Field(..., min_length=1, max_length=2000)


class CallDtmf(_Body):
    intake_id: int
    call_token: str = Field(..., min_length=8, max_length=64)
    digit: str = Field(..., pattern=r"^[0-9]$")


class OtpRequest(_Body):
    phone: str = Field(..., max_length=20)


Otp = Field(..., pattern=r"^\d{4}$")


class WebSubmit(_Body):
    phone: str = Field(..., max_length=20)
    otp: str | None = Field(None, pattern=r"^\d{4}$")   # not needed when a patient account is logged in
    patient_name: str = Field(..., min_length=1, max_length=80)
    patient_age: int = Field(..., ge=0, le=120)
    gender: Gender | None = None
    complaint: str = Field(..., min_length=2, max_length=1000)
    answers: dict[str, Any] = Field(default_factory=dict)


class ConfirmBody(_Body):
    final_opd: OpdCode | None = None
    priority_reason: PriorityReason | None = None   # None => auto (age >= 60 -> SENIOR_60_PLUS)
    clerk_note: str | None = Field(None, max_length=300)
    patient_name: str | None = Field(None, max_length=80)
    patient_age: int | None = Field(None, ge=0, le=120)
    gender: Gender | None = None
    patient_id: int | None = None


class NoteBody(_Body):
    note: str | None = Field(None, max_length=300)


class BackfillBody(_Body):
    opd_code: OpdCode
    patient_name: str = Field(..., min_length=1, max_length=80)
    patient_age: int | None = Field(None, ge=0, le=120)
    gender: Gender | None = None
    phone: str | None = Field(None, max_length=20)
    complaint: str = Field("", max_length=1000)
    paper_token_number: int | None = Field(None, ge=1, le=99999)
    priority_reason: PriorityReason | None = None
    clerk_note: str | None = Field(None, max_length=300)


class ReferBody(_Body):
    target_opd: OpdCode | None = None
    note: str | None = Field(None, max_length=200)
    next_stops: list[Literal["LAB", "XRAY", "PHARMACY"]] = Field(default_factory=list)

    @field_validator("next_stops")
    @classmethod
    def _dedupe(cls, v: list[str]) -> list[str]:
        return list(dict.fromkeys(v))


class StatusBody(_Body):
    status: DoctorStatus


class PrescriptionItem(_Body):
    medicine_name: str = Field(..., min_length=1, max_length=120)
    dosage: str = Field("", max_length=80)
    frequency: str = Field("", max_length=80)
    duration: str = Field("", max_length=80)
    quantity: int = Field(..., ge=1, le=10000)
    doctor_notes: str = Field("", max_length=500)


class PrescriptionBody(_Body):
    doctor_name: str = Field(..., min_length=1, max_length=100)
    items: list[PrescriptionItem] = Field(..., min_length=1, max_length=50)


class DispenseItem(_Body):
    item_id: int
    availability: Literal["AVAILABLE", "OUT_OF_STOCK", "SUBSTITUTED"]
    dispensed_quantity: int = Field(..., ge=0, le=10000)
    substitution_note: str = Field("", max_length=160)
    unit_price: float = Field(..., ge=0, le=1000000)
    tax_rate: float = Field(0, ge=0, le=100)
    discount: float = Field(0, ge=0, le=1000000)


class DeliveryAddress(_Body):
    house_flat: str = Field(..., min_length=1, max_length=100)
    street_area: str = Field(..., min_length=1, max_length=120)
    landmark: str = Field("", max_length=100)
    city: str = Field(..., min_length=1, max_length=80)
    pin_code: str = Field(..., pattern=r"^\d{6}$")
    receiver_phone: str = Field(..., pattern=r"^[0-9+() -]{7,20}$")


class DispenseBody(_Body):
    fulfilment: Literal["COUNTER_PICKUP", "HOME_DELIVERY"] = "COUNTER_PICKUP"
    delivery_address: DeliveryAddress | None = None
    delivery_charge: float = Field(0, ge=0, le=100000)
    items: list[DispenseItem] = Field(..., min_length=1, max_length=50)
    payment_status: Literal["PAID", "COD", "PENDING"] = "PENDING"
    payment_mode: Literal["CASH", "UPI", "CARD"] | None = None
    tax: float = Field(0, ge=0, le=1000000)
    discount: float = Field(0, ge=0, le=1000000)


# --------------------------------------------------------------------------- emergency ambulance

TripStatus = Literal["DISPATCHED", "ON_THE_WAY", "ARRIVED_AT_PICKUP", "TRANSPORTING", "AT_HOSPITAL"]


class EmergencyCaseCreate(_Body):
    patient_name: str | None = Field(None, max_length=80)
    phone: str | None = Field(None, max_length=20)
    pickup_address: str = Field(..., min_length=5, max_length=600)
    token_slug: str | None = Field(None, pattern=r"^[A-Za-z0-9_-]{8,32}$")


class EmergencyAmbulanceCreate(_Body):
    unit_code: str = Field(..., min_length=1, max_length=32)


class EmergencyRoomCreate(_Body):
    room_code: str = Field(..., min_length=1, max_length=40)
    room_type: Literal["ICU", "WARD"] = "WARD"


class EmergencyAddressUpdate(_Body):
    pickup_address: str = Field(..., min_length=5, max_length=600)


class EmergencyAmbulanceAssign(_Body):
    ambulance_id: int | None = Field(None, ge=1)     # empty = first free unit
    eta_minutes: int | None = Field(None, ge=0, le=240)


class EmergencyTripUpdate(_Body):
    trip_status: TripStatus | None = None
    eta_minutes: int | None = Field(None, ge=0, le=240)


class EmergencyRoomAssign(_Body):
    room_id: int | None = Field(None, ge=1)          # empty = first free room
    status: Literal["PREPARING", "RESERVED"] = "PREPARING"


class EmergencyDoctorAssign(_Body):
    doctor_user_id: int | None = Field(None, ge=1)   # empty = first free on-call doctor


class TtsBody(_Body):
    text: str = Field(..., min_length=1, max_length=300)


# --------------------------------------------------------------------------- accounts

Role = Literal["CLIENT", "DOCTOR", "STAFF", "ADMIN"]
Desk = Literal["COUNTER", "PHARMACY", "EMERGENCY"]


class RegisterBody(_Body):
    phone: str = Field(..., max_length=20)
    otp: str = Otp
    name: str = Field(..., min_length=1, max_length=80)
    password: str = Field(..., min_length=1, max_length=128)


class LoginBody(_Body):
    login: str = Field(..., min_length=1, max_length=40)      # user code (C0001 / D0002 …) or phone
    password: str = Field(..., min_length=1, max_length=128)


class ResetBody(_Body):
    phone: str = Field(..., max_length=20)
    otp: str = Otp
    new_password: str = Field(..., min_length=1, max_length=128)


class StaffRegisterBody(_Body):
    """Self-registration of a doctor / staff member, approved on the spot with an admin's ID + password."""
    role: Literal["DOCTOR", "STAFF"]
    name: str = Field(..., min_length=1, max_length=80)
    password: str = Field(..., min_length=1, max_length=128)
    phone: str | None = Field(None, max_length=20)
    opd_code: OpdCode | None = None
    room_number: str | None = Field(None, min_length=1, max_length=20)
    desks: list[Desk] = Field(default_factory=list, max_length=3)
    admin_login: str = Field(..., min_length=1, max_length=40)
    admin_password: str = Field(..., min_length=1, max_length=128)


class UserCreate(_Body):
    role: Role
    name: str = Field(..., min_length=1, max_length=80)
    password: str = Field(..., min_length=1, max_length=128)
    phone: str | None = Field(None, max_length=20)
    opd_code: OpdCode | None = None
    room_number: str | None = Field(None, min_length=1, max_length=20)
    duty_status: DoctorStatus = "IN_OPD"
    desks: list[Desk] = Field(default_factory=list, max_length=3)
    on_call: bool = False


class UserPatch(_Body):
    name: str | None = Field(None, max_length=80)
    phone: str | None = Field(None, max_length=20)
    opd_code: OpdCode | None = None
    room_number: str | None = Field(None, min_length=1, max_length=20)
    duty_status: DoctorStatus | None = None
    desks: list[Desk] | None = Field(None, max_length=3)
    on_call: bool | None = None
    active: bool | None = None
    password: str | None = Field(None, min_length=1, max_length=128)


class FamilyMember(_Body):
    name: str = Field(..., min_length=1, max_length=80)
    age: int | None = Field(None, ge=0, le=120)
    gender: Gender | None = None


class ModeBody(_Body):
    demo_mode: bool | None = None


class OutageBody(_Body):
    active: bool | None = None


# --------------------------------------------------------------------------- LLM contract


class LlmBrief(BaseModel):
    """Strict schema for the Ollama JSON brief. Anything else is rejected -> template fallback."""
    model_config = ConfigDict(extra="ignore")

    chief_complaint: str = Field(..., min_length=1, max_length=120)
    duration: str = Field("", max_length=60)
    key_details: list[str] = Field(default_factory=list, max_length=6)
    flags: list[str] = Field(default_factory=list, max_length=6)

    @field_validator("key_details", "flags")
    @classmethod
    def _items(cls, v: list[Any]) -> list[str]:
        out = []
        for item in v:
            if isinstance(item, str) and item.strip():
                out.append(item.strip()[:120])
        return out


# --------------------------------------------------------------------------- WS envelope

EventType = Literal["pipeline_step", "queue_update", "emergency_alert", "emergency_case_update", "emergency_status",
                    "display_announce", "client_presence",
                    "outage_toggle", "mode_toggle", "event_log", "llm_update", "hello", "pong"]


class Event(BaseModel):
    type: EventType
    channel: str = "SYSTEM"
    stage: str = "QUEUE"
    severity: Literal["INFO", "WARN", "EMERGENCY"] = "INFO"
    latency_ms: int | None = None
    message: str = ""
    payload: dict[str, Any] = Field(default_factory=dict)
    ts: str = ""
