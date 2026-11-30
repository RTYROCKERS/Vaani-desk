"""Accounts: register (SMS OTP), login (password), forgot password (SMS OTP), me, family, visits,
and admin user management. Sessions are opaque Bearer tokens (only their SHA-256 is stored)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from .. import flows
from .. import state_machine as sm
from ..models import (FamilyMember, LoginBody, OtpRequest, RegisterBody, ResetBody, StaffRegisterBody, UserCreate,
                      UserPatch)
from ..services import accounts
from ..state_machine import DomainError
from .deps import bearer_token, client_ip, current_user, get_hub, rate_limit, require_roles

router = APIRouter(prefix="/api")

LOGIN_LIMIT, LOGIN_WINDOW_S = 10, 600


def _me(conn, user: dict[str, Any]) -> dict[str, Any]:
    out = accounts.public_user(user)
    if user["role"] == "CLIENT":
        out["family"] = accounts.family(conn, user["id"])
    return out


def _signed_in(hub, conn, user: dict[str, Any]) -> dict[str, Any]:
    token = accounts.create_session(conn, hub.settings, user)
    return {"user": _me(conn, accounts.get_user(conn, user["id"])), "token": token,
            "expires_in_s": int(accounts.session_ttl(hub.settings, user["role"]).total_seconds())}


# --------------------------------------------------------------------------- OTP (SMS via TextBee, demo fallback)


@router.post("/auth/register/otp", dependencies=[Depends(rate_limit("auth-otp", 10, 600))])
async def register_otp(body: OtpRequest, request: Request):
    return await flows.web_otp_request(get_hub(request), body.phone, client_ip(request), label="/register")


@router.post("/auth/forgot/otp", dependencies=[Depends(rate_limit("auth-otp", 10, 600))])
async def forgot_otp(body: OtpRequest, request: Request):
    # same answer whether or not an account exists, so the endpoint cannot be used to find patients
    return await flows.web_otp_request(get_hub(request), body.phone, client_ip(request), label="/forgot")


# --------------------------------------------------------------------------- register / login / logout


@router.post("/auth/register", dependencies=[Depends(rate_limit("auth-register", 10, 600))])
def register(body: RegisterBody, request: Request):
    hub = get_hub(request)
    phone = sm.normalize_phone(body.phone, required=True)
    accounts.check_password_policy("CLIENT", body.password)
    with hub.tx() as conn:
        flows.verify_otp(conn, hub, phone, body.otp)
    with hub.tx() as conn:
        user = accounts.create_user(conn, role="CLIENT", name=body.name, password=body.password, phone=phone,
                                    scrypt_n=hub.settings.password_scrypt_n)
        return _signed_in(hub, conn, user)


@router.post("/auth/register/staff", dependencies=[Depends(rate_limit("auth-register", 10, 600))])
def register_staff(body: StaffRegisterBody, request: Request):
    """A doctor or staff member registers themselves; an admin approves on the spot by typing their own ID and
    password. The admin check is a normal admin login (same rate limit, and 5 wrong passwords lock that admin
    account for 15 minutes), so this cannot be used to guess an admin password. Signs in the new account."""
    hub = get_hub(request)
    key = f"login:{client_ip(request)}:{body.admin_login.strip().lower()}"
    if not hub.limiter.allow(key, LOGIN_LIMIT, LOGIN_WINDOW_S):
        raise HTTPException(429, detail={"code": "rate_limited", "message": "Too many attempts. Wait 10 minutes."})
    accounts.check_password_policy(body.role, body.password)
    with hub.tx() as conn:  # commits the admin's failure counter too
        admin, err = accounts.authenticate(conn, body.admin_login, body.admin_password, hub.settings.password_scrypt_n)
    if not admin:
        raise DomainError("admin_approval_failed", "Wrong admin ID or admin password", 403) \
            if err.code == "invalid_login" else err
    if admin["role"] != "ADMIN":
        raise DomainError("admin_approval_failed", "Wrong admin ID or admin password", 403)
    with hub.tx() as conn:
        user = accounts.create_user(conn, role=body.role, name=body.name, password=body.password, phone=body.phone,
                                    opd_code=body.opd_code, desks=list(body.desks), room_number=body.room_number,
                                    scrypt_n=hub.settings.password_scrypt_n)
        return _signed_in(hub, conn, user)


@router.post("/auth/login")
def login(body: LoginBody, request: Request):
    hub = get_hub(request)
    key = f"login:{client_ip(request)}:{body.login.strip().lower()}"
    if not hub.limiter.allow(key, LOGIN_LIMIT, LOGIN_WINDOW_S):
        raise HTTPException(429, detail={"code": "rate_limited", "message": "Too many login attempts. Wait 10 minutes."})
    with hub.tx() as conn:  # commits the failure counter too
        user, err = accounts.authenticate(conn, body.login, body.password, hub.settings.password_scrypt_n)
        if user:
            return _signed_in(hub, conn, user)
    raise err


@router.post("/auth/forgot/reset", dependencies=[Depends(rate_limit("auth-reset", 10, 600))])
def forgot_reset(body: ResetBody, request: Request):
    """Reset the password of every account (any role) registered with this phone; signs out their other sessions."""
    hub = get_hub(request)
    phone = sm.normalize_phone(body.phone, required=True)
    with hub.tx() as conn:
        flows.verify_otp(conn, hub, phone, body.otp)
    with hub.tx() as conn:
        users = [dict(r) for r in conn.execute("SELECT * FROM users WHERE phone=? AND active=1", (phone,))]
        if not users:
            raise DomainError("no_account", "No account uses this phone number", 404)
        for u in users:
            accounts.check_password_policy(u["role"], body.new_password)
        for u in users:
            accounts.update_user(conn, u, {"password": body.new_password}, hub.settings.password_scrypt_n)
        return {"ok": True, "accounts": [u["user_code"] for u in users]}


@router.get("/auth/me")
def me(request: Request, user: dict = Depends(current_user)):
    with get_hub(request).db.read() as conn:
        return _me(conn, user)


@router.post("/auth/logout")
def logout(request: Request):
    token = bearer_token(request)
    if token:
        with get_hub(request).tx() as conn:
            accounts.revoke_token(conn, token)
    return {"ok": True}


# --------------------------------------------------------------------------- patient household


client_only = require_roles("CLIENT")


def _client(user: dict) -> dict:
    if user["role"] != "CLIENT":  # admins pass require_roles, but have no household
        raise HTTPException(403, detail={"code": "forbidden", "message": "This screen is for patients"})
    return user


@router.get("/me/family")
def get_family(request: Request, user: dict = Depends(client_only)):
    with get_hub(request).db.read() as conn:
        return accounts.family(conn, _client(user)["id"])


@router.post("/me/family")
def add_family(body: FamilyMember, request: Request, user: dict = Depends(client_only)):
    with get_hub(request).tx() as conn:
        return accounts.add_family(conn, _client(user)["id"], body.name, body.age,
                                   body.gender)


@router.delete("/me/family/{member_id}")
def delete_family(member_id: int, request: Request, user: dict = Depends(client_only)):
    with get_hub(request).tx() as conn:
        accounts.remove_family(conn, _client(user)["id"], member_id)
    return {"ok": True}


@router.get("/me/visits")
def my_visits(request: Request, user: dict = Depends(client_only)):
    with get_hub(request).tx() as conn:
        return accounts.visits(conn, _client(user)["id"])


# --------------------------------------------------------------------------- admin: people


admin_only = require_roles("ADMIN")


@router.get("/admin/users")
def list_users(request: Request, role: str | None = None, _: dict = Depends(admin_only)):
    if role and role not in accounts.ROLES:
        raise DomainError("invalid_role", "Unknown role", 422)
    with get_hub(request).db.read() as conn:
        return accounts.list_users(conn, role)


@router.post("/admin/users")
def create_user(body: UserCreate, request: Request, _: dict = Depends(admin_only)):
    hub = get_hub(request)
    with hub.tx() as conn:
        u = accounts.create_user(conn, role=body.role, name=body.name, password=body.password, phone=body.phone,
                                 opd_code=body.opd_code, desks=list(body.desks), on_call=body.on_call,
                                 room_number=body.room_number, duty_status=body.duty_status,
                                 scrypt_n=hub.settings.password_scrypt_n)
        return accounts.public_user(u)


@router.patch("/admin/users/{code}")
def patch_user(code: str, body: UserPatch, request: Request, admin: dict = Depends(admin_only)):
    hub = get_hub(request)
    with hub.tx() as conn:
        target = accounts.get_user_by_code(conn, code)
        changes = body.model_dump(exclude_unset=True)
        if target["id"] == admin["id"] and changes.get("active") is False:
            raise DomainError("cannot_deactivate_self", "You cannot deactivate your own account", 409)
        u = accounts.update_user(conn, target, changes, hub.settings.password_scrypt_n)
        return accounts.public_user(u)
