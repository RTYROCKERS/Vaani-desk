"""Pharmacy counter (STAFF with the PHARMACY desk): look up a token, dispense, confirm delivery. Patient side: delivery request."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from .. import clock
from ..models import DeliveryAddress, DispenseBody, PrescriptionBody
from ..services import pharmacy
from .deps import current_user, get_hub, not_in_outage, rate_limit, require_desk

router = APIRouter(prefix="/api/pharmacy", dependencies=[Depends(require_desk("PHARMACY"))])
patient_router = APIRouter(prefix="/api/pharmacy", dependencies=[Depends(not_in_outage)])


@router.get("/lookup")
def lookup(request: Request, token_id: int | None = Query(None, ge=1), token_number: int | None = Query(None, ge=1),
           opd_code: str | None = Query(None, pattern=r"^(MED|ORTHO|ENT|GYN|PAED)$")):
    if token_id is None and token_number is None:
        raise HTTPException(422, detail={"code": "token_required", "message": "Enter a token ID or token number"})
    hub = get_hub(request)
    with hub.db.read() as conn:
        if token_id is not None:
            found = conn.execute("SELECT id FROM tokens WHERE id=?", (token_id,)).fetchone()
            if not found and token_number is None:
                matches = conn.execute("SELECT id FROM tokens WHERE token_number=? AND service_date=?", (token_id, clock.today().isoformat())).fetchall()
                if len(matches) == 1:
                    found = matches[0]
                elif len(matches) > 1:
                    raise HTTPException(409, detail={"code": "ambiguous_token", "message": "Token number exists in multiple OPDs; select the OPD"})
        else:
            found = None
        if token_number is not None:
            sql, args = "SELECT id FROM tokens WHERE token_number=?", [token_number]
            if opd_code:
                sql += " AND opd_code=?"; args.append(opd_code)
            sql += " AND service_date=?"; args.append(clock.today().isoformat())
            matches = conn.execute(sql, args).fetchall()
            if len(matches) != 1:
                raise HTTPException(404 if not matches else 409, detail={"code": "invalid_token" if not matches else "ambiguous_token",
                    "message": "Token not found today" if not matches else "Token number exists in multiple OPDs; select the OPD"})
            found = matches[0]
        if not found:
            raise HTTPException(404, detail={"code": "invalid_token", "message": "Token not found"})
        return pharmacy.staff_view(pharmacy.order(conn, found["id"]))


@router.put("/token/{token_id}/prescription")
def save_prescription(token_id: int, body: PrescriptionBody, request: Request):
    """Pharmacist enters a paper prescription (same rules as the doctor screen)."""
    with get_hub(request).db.tx() as conn:
        return pharmacy.save_prescription(conn, token_id, body.doctor_name, body.items)


@router.post("/token/{token_id}/dispense")
def dispense(token_id: int, body: DispenseBody, request: Request, user: dict = Depends(current_user)):
    hub = get_hub(request); now = clock.ts()
    pharmacist = f"{user['user_code']} {user['name']}"[:100]
    with hub.db.tx() as conn:
        data = pharmacy.order(conn, token_id); order = data["order"]
        if not order or not data["items"]:
            raise HTTPException(409, detail={"code": "prescription_missing", "message": "Add the doctor's prescription before dispensing"})
        if order["status"] == "SUPPLIED":
            raise HTTPException(409, detail={"code": "already_supplied", "message": "Medicines have already been supplied"})
        if order["status"] == "OUT_FOR_DELIVERY":
            raise HTTPException(409, detail={"code": "already_confirmed", "message": "Delivery order is already confirmed"})
        if body.fulfilment == "HOME_DELIVERY" and not body.delivery_address and not order.get("delivery_address_json"):
            raise HTTPException(422, detail={"code": "delivery_address_required", "message": "Complete the delivery address and receiver phone"})
        existing = {x["id"]: x for x in data["items"]}
        submitted = {x.item_id: x for x in body.items}
        if len(submitted) != len(body.items) or set(submitted) != set(existing):
            raise HTTPException(422, detail={"code": "items_mismatch", "message": "Dispensed items must match the prescription"})
        subtotal = 0.0
        for iid, x in submitted.items():
            if x.availability == "OUT_OF_STOCK" and x.dispensed_quantity != 0:
                raise HTTPException(422, detail={"code": "invalid_quantity", "message": "Out of stock items must have quantity zero"})
            if x.availability == "SUBSTITUTED" and not x.substitution_note.strip():
                raise HTTPException(422, detail={"code": "substitution_note_required", "message": "Record the generic or brand equivalent"})
            if x.dispensed_quantity > existing[iid]["prescribed_quantity"]:
                raise HTTPException(422, detail={"code": "quantity_exceeded", "message": "Dispensed quantity cannot exceed prescribed quantity"})
            subtotal += x.dispensed_quantity * x.unit_price
            conn.execute("UPDATE pharmacy_items SET availability=?,dispensed_quantity=?,substitution_note=?,unit_price=?,tax_rate=?,discount=? WHERE id=?",
                         (x.availability, x.dispensed_quantity, x.substitution_note, x.unit_price, x.tax_rate, x.discount, iid))
        if not any(x.dispensed_quantity for x in submitted.values()):
            raise HTTPException(422, detail={"code": "nothing_dispensed", "message": "Dispense at least one item"})
        if body.fulfilment == "COUNTER_PICKUP" and body.delivery_charge:
            raise HTTPException(422, detail={"code": "invalid_delivery_charge", "message": "Counter pickup has no delivery charge"})
        if body.fulfilment == "HOME_DELIVERY" and body.payment_status == "PAID" and not body.payment_mode:
            raise HTTPException(422, detail={"code": "payment_mode_required", "message": "Choose a payment mode for paid orders"})
        payment_status = "COD" if body.fulfilment == "HOME_DELIVERY" and body.payment_status == "COD" else body.payment_status
        total = max(0, round(subtotal + body.tax + (body.delivery_charge if body.fulfilment == "HOME_DELIVERY" else 0) - body.discount, 2))
        status = "SUPPLIED" if body.fulfilment == "COUNTER_PICKUP" else "OUT_FOR_DELIVERY"
        address = json.dumps(body.delivery_address.model_dump()) if body.delivery_address else None
        # Merge patient-requested address if pharmacy didn't supply one but patient did earlier
        if not address and body.fulfilment == "HOME_DELIVERY":
            existing_addr = conn.execute("SELECT delivery_address_json FROM pharmacy_orders WHERE token_id=?", (token_id,)).fetchone()
            if existing_addr and existing_addr["delivery_address_json"]:
                address = existing_addr["delivery_address_json"]
        cur = conn.execute("""UPDATE pharmacy_orders SET status=?,fulfilment=?,delivery_address_json=?,delivery_charge=?,
            subtotal=?,tax=?,discount=?,grand_total=?,payment_status=?,payment_mode=?,supplied_at=?,supplied_by=?,updated_at=?
            WHERE token_id=? AND status='PENDING'""",
            (status, body.fulfilment, address, body.delivery_charge if body.fulfilment == "HOME_DELIVERY" else 0,
             subtotal, body.tax, body.discount, total, payment_status, body.payment_mode,
             now if status == "SUPPLIED" else None, pharmacist if status == "SUPPLIED" else None, now, token_id))
        if cur.rowcount != 1:
            raise HTTPException(409, detail={"code": "already_supplied", "message": "Order was updated by another pharmacist"})
        return pharmacy.staff_view(pharmacy.order(conn, token_id))


@router.post("/token/{token_id}/delivered")
def mark_delivered(token_id: int, request: Request, user: dict = Depends(current_user)):
    hub = get_hub(request); now = clock.ts()
    with hub.db.tx() as conn:
        data = pharmacy.order(conn, token_id); o = data["order"]
        if not o or o["status"] != "OUT_FOR_DELIVERY":
            raise HTTPException(409, detail={"code": "not_out_for_delivery", "message": "Only confirmed delivery orders can be marked delivered"})
        cur = conn.execute("UPDATE pharmacy_orders SET status='SUPPLIED',supplied_at=?,supplied_by=?,updated_at=? WHERE token_id=? AND status='OUT_FOR_DELIVERY'",
                           (now, f"{user['user_code']} {user['name']}"[:100], now, token_id))
        if cur.rowcount != 1:
            raise HTTPException(409, detail={"code": "order_changed", "message": "Delivery order changed; reload it"})
        return pharmacy.staff_view(pharmacy.order(conn, token_id))



# ————————————————————————————————————————— Patient-facing (no login) ————————————————————————


@patient_router.post("/track/{slug}/request-delivery", dependencies=[Depends(rate_limit("rx-delivery", 5, 600))])
def patient_request_delivery(slug: str, body: DeliveryAddress, request: Request):
    """Patient pre-registers a home-delivery address from their tracker link. Only while the order is PENDING;
    the pharmacist still confirms. The address is never echoed back on public endpoints."""
    hub = get_hub(request)
    now = clock.ts()
    with hub.db.tx() as conn:
        token = conn.execute("SELECT id FROM tokens WHERE track_slug=?", (slug,)).fetchone()
        if not token:
            raise HTTPException(404, detail={"code": "token_not_found", "message": "Token not found"})
        row = conn.execute("SELECT id, status FROM pharmacy_orders WHERE token_id=?", (token["id"],)).fetchone()
        if not row:
            raise HTTPException(409, detail={"code": "prescription_not_ready",
                                             "message": "Doctor has not written the prescription yet. Please wait."})
        if row["status"] != "PENDING":
            raise HTTPException(409, detail={"code": "order_locked",
                                             "message": f"Cannot change delivery preference: order is {row['status']}"})
        conn.execute("UPDATE pharmacy_orders SET delivery_address_json=?, fulfilment='HOME_DELIVERY', updated_at=? "
                     "WHERE id=?", (json.dumps(body.model_dump()), now, row["id"]))
        return {"ok": True, "pharmacy": pharmacy.public_status(conn, token["id"]),
                "message": "Home delivery address saved. The pharmacist will confirm and dispatch your medicines."}
