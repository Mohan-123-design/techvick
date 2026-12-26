"""
Automatic WhatsApp Notification Helper for Techvick Computers.

Supports instant server-to-WhatsApp background alerts whenever a customer
submits a:
  1. Service Request / Appointment
  2. Contact / General Enquiry
  3. Cart / Product Order Inquiry

Supported Providers (configured via environment variables):
  - CallMeBot (free, personal WhatsApp): CALLMEBOT_API_KEY + STORE_WHATSAPP_PHONE
  - Meta WhatsApp Cloud API (official): WHATSAPP_CLOUD_TOKEN + WHATSAPP_PHONE_NUMBER_ID + STORE_WHATSAPP_PHONE
  - Custom Webhook (Make / Zapier / n8n): WHATSAPP_WEBHOOK_URL

Always returns a formatted `wa.me` fallback URL as well.
"""

import logging
from urllib.parse import quote
import httpx
from .config import settings

logger = logging.getLogger("techvick.whatsapp")


def _clean_phone(phone: str) -> str:
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    if len(digits) == 10:
        return f"91{digits}"
    return digits or "918807023322"


def build_wa_me_url(message: str, phone: str = None) -> str:
    target = _clean_phone(phone or settings.STORE_WHATSAPP_PHONE)
    return f"https://wa.me/{target}?text={quote(message)}"


def format_service_request_message(doc: dict) -> str:
    mode = "Doorstep Site Visit" if (doc.get("service_mode") or doc.get("service_type")) == "site_visit" else "Store Drop-off (Tatabad)"
    lines = [
        "🔧 *NEW SERVICE REQUEST — Techvick Computers*",
        f"Ticket: *{doc.get('ticket_number', 'N/A')}*",
        f"Customer: {doc.get('customer_name', 'Customer')}",
        f"Phone: {doc.get('customer_phone', 'N/A')}",
    ]
    if doc.get("customer_email"):
        lines.append(f"Email: {doc.get('customer_email')}")
    lines.extend([
        f"Mode: {mode}",
        f"Device: {doc.get('device_type', 'N/A')} | {doc.get('brand', '')} {doc.get('model', '')}".strip(),
        f"Issue: {doc.get('issue_category', 'general_repair')}",
        f"Details: {doc.get('issue_description', '-')}",
    ])
    if doc.get("address"):
        lines.append(f"Address: {doc.get('address')}")
    if doc.get("preferred_date") or doc.get("preferred_time_slot"):
        lines.append(f"Slot: {doc.get('preferred_date') or 'ASAP'} | {doc.get('preferred_time_slot') or '-'}")
    return "\n".join(lines)


def format_inquiry_message(doc: dict) -> str:
    lines = [
        "📩 *NEW ENQUIRY — Techvick Computers*",
        f"Name: {doc.get('name', 'Customer')}",
        f"Phone: {doc.get('phone') or 'Not provided'}",
    ]
    if doc.get("email"):
        lines.append(f"Email: {doc.get('email')}")
    lines.extend([
        f"Purpose: {doc.get('subject', 'General Inquiry')}",
        f"Message: {doc.get('message', '-')}",
    ])
    return "\n".join(lines)


def format_order_message(doc: dict) -> str:
    items = doc.get("items") or []
    item_lines = [
        f"  {idx + 1}. {it.get('name', 'Product')} × {it.get('quantity', 1)} — ₹{it.get('price', 0)}"
        for idx, it in enumerate(items)
    ]
    fulfillment = "In-Store Pickup (Tatabad)" if doc.get("fulfillment_type") == "pickup" else "Doorstep Delivery"
    lines = [
        "🛒 *NEW CART / ORDER INQUIRY — Techvick Computers*",
        f"Ref: *{doc.get('order_number', 'N/A')}*",
        f"Customer: {doc.get('customer_name', 'Customer')}",
        f"Phone: {doc.get('customer_phone', 'N/A')}",
        f"Fulfillment: {fulfillment}",
    ]
    if doc.get("shipping_address") and doc.get("fulfillment_type") == "delivery":
        lines.append(f"Address: {doc.get('shipping_address')}")
    lines.append("Items:")
    lines.extend(item_lines or ["  (No items listed)"])
    lines.append(f"Total Estimate: *₹{doc.get('total', 0)}* (Zero Advance)")
    return "\n".join(lines)


async def send_whatsapp_alert(message: str, event_type: str = "notification", payload: dict = None) -> dict:
    """
    Attempt automatic WhatsApp delivery via configured provider(s).
    Never raises — logs errors cleanly so customer submissions are never blocked.
    """
    target_phone = _clean_phone(settings.STORE_WHATSAPP_PHONE)
    sent_via = []
    errors = []

    async with httpx.AsyncClient(timeout=12.0) as client:
        # 1. CallMeBot (Free WhatsApp Alert API)
        if settings.CALLMEBOT_API_KEY:
            try:
                resp = await client.get(
                    "https://api.callmebot.com/whatsapp.php",
                    params={
                        "phone": target_phone,
                        "text": message,
                        "apikey": settings.CALLMEBOT_API_KEY,
                    },
                )
                if resp.status_code == 200:
                    sent_via.append("callmebot")
                else:
                    errors.append(f"callmebot:{resp.status_code}")
            except Exception as exc:
                errors.append(f"callmebot:{exc}")

        # 2. Meta WhatsApp Cloud API
        if settings.WHATSAPP_CLOUD_TOKEN and settings.WHATSAPP_PHONE_NUMBER_ID:
            try:
                url = f"https://graph.facebook.com/v21.0/{settings.WHATSAPP_PHONE_NUMBER_ID}/messages"
                headers = {
                    "Authorization": f"Bearer {settings.WHATSAPP_CLOUD_TOKEN}",
                    "Content-Type": "application/json",
                }
                body = {
                    "messaging_product": "whatsapp",
                    "to": target_phone,
                    "type": "text",
                    "text": {"body": message},
                }
                resp = await client.post(url, headers=headers, json=body)
                if 200 <= resp.status_code < 300:
                    sent_via.append("meta_cloud_api")
                else:
                    errors.append(f"meta_cloud_api:{resp.status_code}:{resp.text[:120]}")
            except Exception as exc:
                errors.append(f"meta_cloud_api:{exc}")

        # 3. Optional Webhook (Make.com / Zapier / n8n)
        if settings.WHATSAPP_WEBHOOK_URL:
            try:
                resp = await client.post(
                    settings.WHATSAPP_WEBHOOK_URL,
                    json={
                        "event": event_type,
                        "phone": target_phone,
                        "message": message,
                        "data": payload or {},
                    },
                )
                if 200 <= resp.status_code < 300:
                    sent_via.append("webhook")
                else:
                    errors.append(f"webhook:{resp.status_code}")
            except Exception as exc:
                errors.append(f"webhook:{exc}")

    if sent_via:
        logger.info("WhatsApp alert (%s) delivered via: %s", event_type, ", ".join(sent_via))
    elif errors:
        logger.warning("WhatsApp alert (%s) errors: %s", event_type, "; ".join(errors))
    else:
        logger.info(
            "WhatsApp alert (%s) queued in log only — configure CALLMEBOT_API_KEY or WHATSAPP_CLOUD_TOKEN for auto-delivery.",
            event_type,
        )

    return {
        "auto_sent": bool(sent_via),
        "providers": sent_via,
        "errors": errors,
        "wa_me_url": build_wa_me_url(message, target_phone),
    }


def is_auto_whatsapp_configured() -> bool:
    return bool(
        settings.CALLMEBOT_API_KEY
        or (settings.WHATSAPP_CLOUD_TOKEN and settings.WHATSAPP_PHONE_NUMBER_ID)
        or settings.WHATSAPP_WEBHOOK_URL
    )
