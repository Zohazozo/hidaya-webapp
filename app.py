"""Hidaya: an app-like web service for sharing community supplies."""

from __future__ import annotations

import hashlib
import hmac
import json
import math
import os
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from functools import wraps
from urllib.error import HTTPError, URLError
from urllib.request import Request as URLRequest, urlopen

from flask import Flask, abort, g, jsonify, make_response, render_template, request, send_file, session
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError


db = SQLAlchemy()

ACCOUNT_TYPES = {"person", "organization"}
ORG_TYPES = {
    "School club", "Nonprofit", "Hospital", "Clinic", "School", "Shelter",
    "Food bank", "Community organization", "Other organization",
}
CATEGORIES = {"Medical", "Hygiene", "Food & water", "School & office", "Household", "Equipment", "Other"}
UNITS = {"items", "boxes", "cases", "kits", "units", "packs", "bottles", "pallets"}
CONDITIONS = {"New", "Like new", "Used — good", "Used — fair"}
PRIORITIES = {"Low", "Medium", "Urgent"}
PUBLIC_PLACE_TYPES = {"Park", "Cafe", "Public library", "Community center"}
MAX_IMAGE_BYTES = 4 * 1024 * 1024


def utcnow() -> datetime:
    """Return an aware UTC timestamp for database records."""
    return datetime.now(timezone.utc)


def make_password_hash(password: str) -> str:
    """Hash a password with a per-user salt and PBKDF2-HMAC-SHA256."""
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 310_000)
    return f"{salt.hex()}:{digest.hex()}"


def check_password(password: str, stored_hash: str) -> bool:
    """Compare a submitted password without exposing timing differences."""
    try:
        salt_hex, digest_hex = stored_hash.split(":", maxsplit=1)
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 310_000)
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def iso_time(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


class User(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    first_name = db.Column(db.String(60), nullable=False)
    last_name = db.Column(db.String(60), nullable=False)
    email = db.Column(db.String(254), nullable=False, unique=True, index=True)
    password_hash = db.Column(db.String(160), nullable=False)
    account_type = db.Column(db.String(20), nullable=False)
    organization_name = db.Column(db.String(120), nullable=True)
    organization_type = db.Column(db.String(50), nullable=True)
    city = db.Column(db.String(100), nullable=False)
    accepted_safety = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)

    def public_data(self) -> dict:
        return {
            "id": self.id,
            "first_name": self.first_name,
            "last_name": self.last_name,
            "name": f"{self.first_name} {self.last_name}".strip(),
            "account_type": self.account_type,
            "organization_name": self.organization_name,
            "organization_type": self.organization_type,
            "city": self.city,
        }


class Listing(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    owner_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = db.Column(db.String(20), nullable=False)  # surplus or need
    item_name = db.Column(db.String(100), nullable=False)
    category = db.Column(db.String(50), nullable=False)
    quantity = db.Column(db.Integer, nullable=False)
    unit = db.Column(db.String(20), nullable=False)
    condition = db.Column(db.String(30), nullable=True)
    expires_on = db.Column(db.Date, nullable=True)
    pickup_window = db.Column(db.String(120), nullable=True)
    priority = db.Column(db.String(20), nullable=True)
    needed_by = db.Column(db.Date, nullable=True)
    details = db.Column(db.String(1200), nullable=False)
    photo_data = db.Column(db.LargeBinary, nullable=True)
    photo_mime = db.Column(db.String(40), nullable=True)
    status = db.Column(db.String(20), nullable=False, default="open", index=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    owner = db.relationship("User", foreign_keys=[owner_id])


class SupplyRequest(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    listing_id = db.Column(db.Integer, db.ForeignKey("listing.id", ondelete="CASCADE"), nullable=False, index=True)
    requester_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    quantity = db.Column(db.Integer, nullable=False)
    message = db.Column(db.String(800), nullable=False)
    status = db.Column(db.String(20), nullable=False, default="pending", index=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    listing = db.relationship("Listing", foreign_keys=[listing_id])
    requester = db.relationship("User", foreign_keys=[requester_id])


class Conversation(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    request_id = db.Column(db.Integer, db.ForeignKey("supply_request.id", ondelete="CASCADE"), nullable=False, unique=True)
    listing_id = db.Column(db.Integer, db.ForeignKey("listing.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    recipient_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    status = db.Column(db.String(20), nullable=False, default="requested", index=True)
    pickup_when = db.Column(db.DateTime(timezone=True), nullable=True)
    place_type = db.Column(db.String(40), nullable=True)
    place_name = db.Column(db.String(160), nullable=True)
    place_address = db.Column(db.String(240), nullable=True)
    completed_at = db.Column(db.DateTime(timezone=True), nullable=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    updated_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    supply_request = db.relationship("SupplyRequest", foreign_keys=[request_id])
    listing = db.relationship("Listing", foreign_keys=[listing_id])
    supplier = db.relationship("User", foreign_keys=[supplier_id])
    recipient = db.relationship("User", foreign_keys=[recipient_id])
    messages = db.relationship("Message", backref="conversation", cascade="all, delete-orphan", order_by="Message.created_at")


class Message(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    conversation_id = db.Column(db.Integer, db.ForeignKey("conversation.id", ondelete="CASCADE"), nullable=False, index=True)
    sender_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=True)
    body = db.Column(db.String(1200), nullable=False)
    is_system = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    sender = db.relationship("User", foreign_keys=[sender_id])


class Favorite(db.Model):
    user_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), primary_key=True)
    listing_id = db.Column(db.Integer, db.ForeignKey("listing.id", ondelete="CASCADE"), primary_key=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)


class Notification(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    body = db.Column(db.String(240), nullable=False)
    link_type = db.Column(db.String(30), nullable=False, default="conversation")
    link_id = db.Column(db.Integer, nullable=True)
    is_read = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    user = db.relationship("User", foreign_keys=[user_id])


def create_app(test_config: dict | None = None) -> Flask:
    app = Flask(__name__, instance_relative_config=True)
    os.makedirs(app.instance_path, exist_ok=True)

    local_db = "sqlite:///" + os.path.join(app.instance_path, "hidaya.sqlite").replace("\\", "/")
    database_url = os.environ.get("DATABASE_URL", local_db)
    if database_url.startswith("postgres://"):
        database_url = database_url.replace("postgres://", "postgresql+psycopg://", 1)
    elif database_url.startswith("postgresql://") and "psycopg" not in database_url:
        database_url = database_url.replace("postgresql://", "postgresql+psycopg://", 1)

    app.config.update(
        SECRET_KEY=os.environ.get("HIDAYA_SECRET_KEY") or _local_secret(app.instance_path),
        SQLALCHEMY_DATABASE_URI=database_url,
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        SQLALCHEMY_ENGINE_OPTIONS={"pool_pre_ping": True},
        MAX_CONTENT_LENGTH=MAX_IMAGE_BYTES + 256_000,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.environ.get(
            "HIDAYA_COOKIE_SECURE",
            "true" if os.environ.get("FLASK_ENV") == "production" else "false",
        ).lower() == "true",
    )
    if test_config:
        app.config.update(test_config)

    db.init_app(app)
    with app.app_context():
        db.create_all()

    @app.after_request
    def add_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "geolocation=(self)")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
            "connect-src 'self' https://overpass-api.de; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
        )
        return response

    @app.before_request
    def check_csrf_for_api_changes():
        if request.path.startswith("/api/") and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            expected = session.get("csrf_token")
            supplied = request.headers.get("X-CSRF-Token", "")
            if not expected or not hmac.compare_digest(expected, supplied):
                return jsonify(error="Refresh the page and try again."), 403
        return None

    @app.errorhandler(413)
    def upload_too_large(_error):
        return jsonify(error="Photos must be 4 MB or smaller."), 413

    @app.get("/")
    def index():
        csrf_token = session.setdefault("csrf_token", secrets.token_urlsafe(32))
        return render_template("index.html", csrf_token=csrf_token)

    @app.get("/manifest.webmanifest")
    def manifest():
        return send_file(os.path.join(app.static_folder, "manifest.webmanifest"), mimetype="application/manifest+json")

    @app.get("/sw.js")
    def service_worker():
        response = make_response(send_file(os.path.join(app.static_folder, "sw.js"), mimetype="application/javascript"))
        response.headers["Service-Worker-Allowed"] = "/"
        return response

    @app.get("/api/session")
    def api_session():
        token = session.setdefault("csrf_token", secrets.token_urlsafe(32))
        user = db.session.get(User, session.get("user_id")) if session.get("user_id") else None
        return jsonify(user=user.public_data() if user else None, csrf_token=token)

    @app.get("/api/public-preview")
    def api_public_preview():
        """Show a small, low-detail sample of live offers before signup."""
        offers = Listing.query.join(User, Listing.owner_id == User.id).filter(
            Listing.kind == "surplus",
            Listing.status == "open",
            Listing.quantity > 0,
            User.account_type == "organization",
            or_(Listing.expires_on.is_(None), Listing.expires_on >= date.today()),
        ).order_by(Listing.created_at.desc()).limit(3).all()
        return jsonify(offers=[{
            "id": item.id,
            "item_name": item.item_name,
            "category": item.category,
            "quantity": item.quantity,
            "unit": item.unit,
            "organization_name": item.owner.organization_name or "Community organization",
            "city": item.owner.city,
        } for item in offers])

    @app.post("/api/signup")
    def api_signup():
        data = request.get_json(silent=True) or {}
        first_name = _clean(data.get("first_name"), 60)
        last_name = _clean(data.get("last_name"), 60)
        email = _clean(data.get("email"), 254).lower()
        password = str(data.get("password") or "")
        account_type = str(data.get("account_type") or "")
        city = _clean(data.get("city"), 100)
        safety_ack = bool(data.get("safety_ack"))

        if not first_name or not last_name or not city:
            return _error("Enter your first name, last name, and city.")
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
            return _error("Enter a valid email address.")
        if len(password) < 8 or len(password) > 128:
            return _error("Use a password from 8 to 128 characters.")
        if account_type not in ACCOUNT_TYPES:
            return _error("Choose Individual or Organization.")
        if not safety_ack:
            return _error("Please read and accept the safety notice to continue.")

        organization_name = None
        organization_type = None
        if account_type == "organization":
            organization_name = _clean(data.get("organization_name"), 120)
            organization_type = str(data.get("organization_type") or "")
            if not organization_name or organization_type not in ORG_TYPES:
                return _error("Enter your organization name and choose its type.")

        user = User(
            first_name=first_name,
            last_name=last_name,
            email=email,
            password_hash=make_password_hash(password),
            account_type=account_type,
            organization_name=organization_name,
            organization_type=organization_type,
            city=city,
            accepted_safety=True,
        )
        db.session.add(user)
        try:
            db.session.commit()
        except IntegrityError:
            db.session.rollback()
            return _error("An account already uses that email. Try signing in.", 409)

        session.clear()
        session["user_id"] = user.id
        session["csrf_token"] = secrets.token_urlsafe(32)
        return jsonify(user=user.public_data()), 201

    @app.post("/api/login")
    def api_login():
        data = request.get_json(silent=True) or {}
        email = _clean(data.get("email"), 254).lower()
        password = str(data.get("password") or "")
        if len(password) > 128:
            return _error("Email or password is incorrect.", 401)
        user = User.query.filter_by(email=email).first()
        if not user or not check_password(password, user.password_hash):
            return _error("Email or password is incorrect.", 401)
        session.clear()
        session["user_id"] = user.id
        session["csrf_token"] = secrets.token_urlsafe(32)
        return jsonify(user=user.public_data())

    @app.post("/api/logout")
    @login_required
    def api_logout():
        session.clear()
        return jsonify(ok=True)

    @app.get("/api/home")
    @login_required
    def api_home():
        query = _clean(request.args.get("q"), 100)
        category = _clean(request.args.get("category"), 50)
        surplus = _open_listings(kind="surplus", query=query, category=category, limit=12)
        needs = _open_listings(kind="need", query=query, category=category, limit=12)
        nearby_rows = Listing.query.join(User, Listing.owner_id == User.id).filter(
            Listing.kind == "surplus",
            Listing.status == "open",
            Listing.quantity > 0,
            Listing.owner_id != g.user.id,
            User.city.ilike(g.user.city),
            or_(Listing.expires_on.is_(None), Listing.expires_on >= date.today()),
        ).order_by(Listing.created_at.desc()).limit(6).all()
        nearby = [_listing_data(item, g.user.id) for item in nearby_rows]
        own_categories = {row.category for row in Listing.query.filter_by(owner_id=g.user.id, status="open").all()}
        matches = []
        if own_categories:
            opposite_kind = "need" if any(row.kind == "surplus" for row in Listing.query.filter_by(owner_id=g.user.id, status="open").all()) else "surplus"
            matches = _open_listings(kind=opposite_kind, categories=own_categories, exclude_owner=g.user.id, limit=6)
        return jsonify(surplus=surplus, nearby=nearby, needs=needs, matches=matches)

    @app.get("/api/listings")
    @login_required
    def api_listings():
        kind = request.args.get("kind")
        if kind not in {None, "surplus", "need"}:
            return _error("Choose surplus or need.")
        return jsonify(listings=_open_listings(
            kind=kind,
            query=_clean(request.args.get("q"), 100),
            category=_clean(request.args.get("category"), 50),
            limit=100,
        ))

    @app.post("/api/listings")
    @login_required
    def api_create_listing():
        if request.is_json:
            data = request.get_json(silent=True) or {}
            photo_data = None
            photo_mime = None
        else:
            data = request.form
            photo_data, photo_mime, photo_error = _read_photo(request.files.get("photo"))
            if photo_error:
                return _error(photo_error)

        kind = str(data.get("kind") or "")
        item_name = _clean(data.get("item_name"), 100)
        category = str(data.get("category") or "")
        unit = str(data.get("unit") or "items")
        details = _clean(data.get("details"), 1200)
        quantity = _positive_int(data.get("quantity"))

        if kind not in {"surplus", "need"}:
            return _error("Choose whether you are giving surplus or posting a need.")
        if kind == "surplus" and g.user.account_type != "organization":
            return _error("Individual accounts can receive supplies, but only organizations can donate.", 403)
        if not item_name or not details:
            return _error("Enter an item name and details.")
        if category not in CATEGORIES or unit not in UNITS or quantity is None:
            return _error("Choose a valid category, quantity, and unit.")

        condition = None
        expires_on = None
        pickup_window = None
        priority = None
        needed_by = None
        if kind == "surplus":
            condition = str(data.get("condition") or "")
            if condition not in CONDITIONS:
                return _error("Choose the supply condition.")
            expires_on = _parse_date(data.get("expires_on"), "Expiration date")
            pickup_window = _clean(data.get("pickup_window"), 120)
        else:
            priority = str(data.get("priority") or "Medium")
            if priority not in PRIORITIES:
                return _error("Choose a valid priority.")
            needed_by = _parse_date(data.get("needed_by"), "Needed-by date")
        if isinstance(expires_on, tuple):
            return _error(expires_on[1])
        if isinstance(needed_by, tuple):
            return _error(needed_by[1])
        if expires_on and expires_on < date.today():
            return _error("Choose an expiration date that is today or later.")
        if needed_by and needed_by < date.today():
            return _error("Choose a needed-by date that is today or later.")

        listing = Listing(
            owner_id=g.user.id,
            kind=kind,
            item_name=item_name,
            category=category,
            quantity=quantity,
            unit=unit,
            condition=condition,
            expires_on=expires_on,
            pickup_window=pickup_window,
            priority=priority,
            needed_by=needed_by,
            details=details,
            photo_data=photo_data,
            photo_mime=photo_mime,
        )
        db.session.add(listing)
        db.session.commit()
        return jsonify(listing=_listing_data(listing, g.user.id)), 201

    @app.get("/api/listings/<int:listing_id>")
    @login_required
    def api_listing_detail(listing_id: int):
        listing = db.session.get(Listing, listing_id)
        if not listing:
            return _error("Listing not found.", 404)
        detail = _listing_data(listing, g.user.id)
        related = _open_listings(
            kind="need" if listing.kind == "surplus" else "surplus",
            categories={listing.category},
            exclude_owner=listing.owner_id,
            limit=4,
        )
        detail["related_matches"] = related
        detail["can_request"] = listing.owner_id != g.user.id and listing.status == "open"
        detail["can_edit"] = listing.owner_id == g.user.id
        if listing.owner_id == g.user.id:
            detail["pending_requests"] = _pending_request_data(listing)
        return jsonify(listing=detail)

    @app.get("/api/listings/<int:listing_id>/photo")
    @login_required
    def api_listing_photo(listing_id: int):
        listing = db.session.get(Listing, listing_id)
        if not listing or not listing.photo_data or not listing.photo_mime:
            abort(404)
        response = make_response(listing.photo_data)
        response.headers["Content-Type"] = listing.photo_mime
        response.headers["Cache-Control"] = "private, max-age=300"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.delete("/api/listings/<int:listing_id>")
    @login_required
    def api_close_listing(listing_id: int):
        listing = db.session.get(Listing, listing_id)
        if not listing or listing.owner_id != g.user.id:
            return _error("You can only close your own listing.", 404)
        if listing.status != "open":
            return _error("Only open listings can be closed.", 409)
        listing.status = "closed"
        db.session.commit()
        return jsonify(ok=True)

    @app.post("/api/listings/<int:listing_id>/favorite")
    @login_required
    def api_toggle_favorite(listing_id: int):
        listing = db.session.get(Listing, listing_id)
        if not listing:
            return _error("Listing not found.", 404)
        favorite = db.session.get(Favorite, (g.user.id, listing.id))
        if favorite:
            db.session.delete(favorite)
            saved = False
        else:
            db.session.add(Favorite(user_id=g.user.id, listing_id=listing.id))
            saved = True
        db.session.commit()
        return jsonify(saved=saved)

    @app.post("/api/listings/<int:listing_id>/requests")
    @login_required
    def api_create_request(listing_id: int):
        listing = db.session.get(Listing, listing_id)
        data = request.get_json(silent=True) or {}
        quantity = _positive_int(data.get("quantity"))
        message = _clean(data.get("message"), 800)
        if not listing or listing.status != "open" or listing.quantity < 1:
            return _error("This listing is no longer open.", 409)
        if listing.owner_id == g.user.id:
            return _error("You cannot request your own listing.", 400)
        if listing.kind == "need" and g.user.account_type != "organization":
            return _error("Only organization accounts can offer supplies to a posted need.", 403)
        if quantity is None or quantity > listing.quantity:
            return _error(f"Enter a quantity from 1 to {listing.quantity}.")
        if not message:
            return _error("Add a short message with your request.")
        existing = SupplyRequest.query.filter_by(listing_id=listing.id, requester_id=g.user.id).filter(
            SupplyRequest.status.in_(["pending", "accepted"])
        ).first()
        if existing:
            return _error("You already have an active request for this listing.", 409)

        supply_request = SupplyRequest(
            listing_id=listing.id,
            requester_id=g.user.id,
            quantity=quantity,
            message=message,
        )
        db.session.add(supply_request)
        db.session.flush()
        if listing.kind == "surplus":
            supplier_id, recipient_id = listing.owner_id, g.user.id
        else:
            supplier_id, recipient_id = g.user.id, listing.owner_id
        conversation = Conversation(
            request_id=supply_request.id,
            listing_id=listing.id,
            supplier_id=supplier_id,
            recipient_id=recipient_id,
        )
        db.session.add(conversation)
        db.session.flush()
        db.session.add(Message(conversation_id=conversation.id, sender_id=g.user.id, body=message))
        db.session.add(Notification(
            user_id=listing.owner_id,
            body=f"New request for {listing.item_name} from {_display_name(g.user)}.",
            link_id=conversation.id,
        ))
        db.session.commit()
        return jsonify(conversation_id=conversation.id, status=conversation.status), 201

    @app.get("/api/conversations")
    @login_required
    def api_conversations():
        role = request.args.get("role", "all")
        query = Conversation.query.filter(or_(Conversation.supplier_id == g.user.id, Conversation.recipient_id == g.user.id))
        if role == "giving":
            query = query.filter(Conversation.supplier_id == g.user.id)
        elif role == "receiving":
            query = query.filter(Conversation.recipient_id == g.user.id)
        elif role != "all":
            return _error("Choose all, giving, or receiving.")
        conversations = query.order_by(Conversation.updated_at.desc()).limit(100).all()
        return jsonify(conversations=[_conversation_data(item, g.user.id, include_messages=False) for item in conversations])

    @app.get("/api/conversations/<int:conversation_id>")
    @login_required
    def api_conversation_detail(conversation_id: int):
        conversation = db.session.get(Conversation, conversation_id)
        if not conversation or g.user.id not in {conversation.supplier_id, conversation.recipient_id}:
            return _error("Conversation not found.", 404)
        return jsonify(conversation=_conversation_data(conversation, g.user.id, include_messages=True))

    @app.post("/api/conversations/<int:conversation_id>/decision")
    @login_required
    def api_request_decision(conversation_id: int):
        conversation = db.session.get(Conversation, conversation_id)
        if not conversation or conversation.listing.owner_id != g.user.id:
            return _error("Only the organization that posted the listing can decide on requests.", 403)
        if conversation.status != "requested":
            return _error("This request has already been handled.", 409)
        data = request.get_json(silent=True) or {}
        decision = data.get("decision")
        supply_request = conversation.supply_request

        if decision == "decline":
            supply_request.status = "declined"
            conversation.status = "declined"
            db.session.add(Message(conversation_id=conversation.id, sender_id=None, body="The request was declined.", is_system=True))
            db.session.add(Notification(user_id=conversation.supply_request.requester_id, body=f"Your request for {conversation.listing.item_name} was declined.", link_id=conversation.id))
            db.session.commit()
            return jsonify(conversation=_conversation_data(conversation, g.user.id, include_messages=False))

        if decision != "accept":
            return _error("Choose accept or decline.")

        # Owners handle requests in arrival order to keep the queue fair.
        first_pending = SupplyRequest.query.filter_by(listing_id=conversation.listing_id, status="pending").order_by(
            SupplyRequest.created_at.asc(), SupplyRequest.id.asc()
        ).first()
        if not first_pending or first_pending.id != supply_request.id:
            return _error("Please decide on the earliest pending request first.", 409)
        listing = conversation.listing
        if supply_request.quantity > listing.quantity:
            return _error(f"Only {listing.quantity} {listing.unit} remain. Decline this request or contact the requester.", 409)

        listing.quantity -= supply_request.quantity
        if listing.quantity == 0:
            listing.status = "reserved"
        supply_request.status = "accepted"
        conversation.status = "matched"
        conversation.updated_at = utcnow()
        db.session.add(Message(conversation_id=conversation.id, sender_id=None, body="Request matched. Arrange a public pickup with the other organization.", is_system=True))
        db.session.add(Notification(user_id=conversation.supply_request.requester_id, body=f"Your request for {listing.item_name} was accepted.", link_id=conversation.id))
        db.session.commit()
        return jsonify(conversation=_conversation_data(conversation, g.user.id, include_messages=False))

    @app.post("/api/conversations/<int:conversation_id>/messages")
    @login_required
    def api_send_message(conversation_id: int):
        conversation = db.session.get(Conversation, conversation_id)
        if not conversation or g.user.id not in {conversation.supplier_id, conversation.recipient_id}:
            return _error("Conversation not found.", 404)
        if conversation.status in {"declined", "transferred"}:
            return _error("This conversation is closed.", 409)
        data = request.get_json(silent=True) or {}
        body = _clean(data.get("body"), 1200)
        if not body:
            return _error("Write a message first.")
        message = Message(conversation_id=conversation.id, sender_id=g.user.id, body=body)
        conversation.updated_at = utcnow()
        other_id = conversation.recipient_id if g.user.id == conversation.supplier_id else conversation.supplier_id
        db.session.add(message)
        db.session.add(Notification(user_id=other_id, body=f"New message about {conversation.listing.item_name}.", link_id=conversation.id))
        db.session.commit()
        return jsonify(message=_message_data(message, g.user.id)), 201

    @app.post("/api/conversations/<int:conversation_id>/pickup")
    @login_required
    def api_schedule_pickup(conversation_id: int):
        conversation = db.session.get(Conversation, conversation_id)
        if not conversation or g.user.id not in {conversation.supplier_id, conversation.recipient_id}:
            return _error("Conversation not found.", 404)
        if conversation.status not in {"matched", "pickup_set"}:
            return _error("Accept the request before scheduling pickup.", 409)
        data = request.get_json(silent=True) or {}
        place_type = str(data.get("place_type") or "")
        place_name = _clean(data.get("place_name"), 160)
        place_address = _clean(data.get("place_address"), 240)
        when_value = str(data.get("pickup_when") or "")
        if place_type not in PUBLIC_PLACE_TYPES or not place_name or not place_address:
            return _error("Choose a public venue and enter its name and address.")
        try:
            pickup_when = datetime.fromisoformat(when_value.replace("Z", "+00:00"))
        except ValueError:
            return _error("Choose a valid meeting date and time.")
        if pickup_when.tzinfo is None:
            pickup_when = pickup_when.replace(tzinfo=timezone.utc)
        if pickup_when < utcnow() - timedelta(minutes=1):
            return _error("Choose a meeting time in the future.")

        conversation.pickup_when = pickup_when
        conversation.place_type = place_type
        conversation.place_name = place_name
        conversation.place_address = place_address
        conversation.status = "pickup_set"
        conversation.updated_at = utcnow()
        db.session.add(Message(
            conversation_id=conversation.id,
            sender_id=None,
            body=f"Public pickup set: {place_name}, {place_address} · {pickup_when.strftime('%b %d, %I:%M %p')}.",
            is_system=True,
        ))
        other_id = conversation.recipient_id if g.user.id == conversation.supplier_id else conversation.supplier_id
        db.session.add(Notification(user_id=other_id, body=f"Pickup was scheduled for {conversation.listing.item_name}.", link_id=conversation.id))
        db.session.commit()
        return jsonify(conversation=_conversation_data(conversation, g.user.id, include_messages=False))

    @app.post("/api/conversations/<int:conversation_id>/transfer")
    @login_required
    def api_mark_transfer(conversation_id: int):
        conversation = db.session.get(Conversation, conversation_id)
        if not conversation or g.user.id not in {conversation.supplier_id, conversation.recipient_id}:
            return _error("Conversation not found.", 404)
        if conversation.status != "pickup_set":
            return _error("Schedule a public pickup before marking a transfer complete.", 409)
        conversation.status = "transferred"
        conversation.completed_at = utcnow()
        conversation.updated_at = utcnow()
        conversation.supply_request.status = "completed"
        if conversation.listing.quantity == 0:
            conversation.listing.status = "completed"
        db.session.add(Message(conversation_id=conversation.id, sender_id=None, body="Transfer completed.", is_system=True))
        other_id = conversation.recipient_id if g.user.id == conversation.supplier_id else conversation.supplier_id
        db.session.add(Notification(user_id=other_id, body=f"The transfer for {conversation.listing.item_name} was marked complete.", link_id=conversation.id))
        db.session.commit()
        return jsonify(conversation=_conversation_data(conversation, g.user.id, include_messages=False))

    @app.get("/api/profile")
    @login_required
    def api_profile():
        own = Listing.query.filter_by(owner_id=g.user.id).order_by(Listing.created_at.desc()).limit(100).all()
        favorites = db.session.query(Listing).join(Favorite, Favorite.listing_id == Listing.id).filter(Favorite.user_id == g.user.id).order_by(Favorite.created_at.desc()).all()
        profile_user = g.user.public_data()
        # Email is private profile data and is never included in the organization directory.
        profile_user["email"] = g.user.email
        return jsonify(
            user=profile_user,
            listings=[_listing_data(item, g.user.id) for item in own],
            saved=[_listing_data(item, g.user.id) for item in favorites],
            ripple=_ripple_data(g.user),
            notifications_unread=Notification.query.filter_by(user_id=g.user.id, is_read=False).count(),
        )

    @app.get("/api/directory")
    @login_required
    def api_directory():
        query_text = _clean(request.args.get("q"), 100)
        directory_type = request.args.get("type", "all")
        orgs_query = User.query.filter_by(account_type="organization")
        if directory_type == "nonprofit":
            orgs_query = orgs_query.filter_by(organization_type="Nonprofit")
        if query_text:
            like = f"%{query_text}%"
            orgs_query = orgs_query.filter(or_(User.organization_name.ilike(like), User.city.ilike(like), User.organization_type.ilike(like)))
        organizations = orgs_query.order_by(User.organization_name.asc()).limit(100).all()
        results = []
        for org in organizations:
            open_count = Listing.query.filter_by(owner_id=org.id, status="open").count()
            results.append({**org.public_data(), "open_listings": open_count})
        return jsonify(organizations=results)

    @app.get("/api/notifications")
    @login_required
    def api_notifications():
        notes = Notification.query.filter_by(user_id=g.user.id).order_by(Notification.created_at.desc()).limit(50).all()
        return jsonify(notifications=[{
            "id": note.id,
            "body": note.body,
            "link_type": note.link_type,
            "link_id": note.link_id,
            "is_read": note.is_read,
            "created_at": iso_time(note.created_at),
        } for note in notes])

    @app.post("/api/notifications/read")
    @login_required
    def api_notifications_read():
        Notification.query.filter_by(user_id=g.user.id, is_read=False).update({"is_read": True})
        db.session.commit()
        return jsonify(ok=True)

    @app.post("/api/nearby-places")
    @login_required
    def api_nearby_places():
        # The browser sends coordinates only after a user taps the location button.
        # Coordinates are used for this lookup only and are never written to the database.
        data = request.get_json(silent=True) or {}
        try:
            lat = float(data.get("lat", ""))
            lon = float(data.get("lon", ""))
        except ValueError:
            return _error("A valid location is required.")
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return _error("The location coordinates are outside the valid range.")

        query = (
            "[out:json][timeout:12];("
            f"nwr(around:2500,{lat:.6f},{lon:.6f})[leisure=park];"
            f"nwr(around:2500,{lat:.6f},{lon:.6f})[amenity=cafe];"
            f"nwr(around:2500,{lat:.6f},{lon:.6f})[amenity=library];"
            f"nwr(around:2500,{lat:.6f},{lon:.6f})[amenity=community_centre];"
            ");out center tags 35;"
        )
        payload = URLRequest(
            "https://overpass-api.de/api/interpreter",
            data=query.encode("utf-8"),
            headers={"Content-Type": "application/x-www-form-urlencoded", "User-Agent": "HidayaCommunityApp/1.0"},
            method="POST",
        )
        try:
            with urlopen(payload, timeout=18) as response:
                data = json.loads(response.read(2_000_000).decode("utf-8"))
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError, OSError):
            return _error("Nearby places are unavailable right now. You can still enter a public venue manually.", 503)

        places = []
        seen = set()
        for element in data.get("elements", []):
            tags = element.get("tags", {})
            name = tags.get("name") or tags.get("brand")
            if not name:
                continue
            point = element.get("center", element)
            place_lat, place_lon = point.get("lat"), point.get("lon")
            if place_lat is None or place_lon is None:
                continue
            address_parts = [tags.get("addr:housenumber"), tags.get("addr:street"), tags.get("addr:city")]
            address = ", ".join(part for part in address_parts if part)
            if not address:
                address = tags.get("addr:full") or tags.get("addr:suburb") or "Address not listed"
            if tags.get("leisure") == "park":
                place_type = "Park"
            elif tags.get("amenity") == "cafe":
                place_type = "Cafe"
            elif tags.get("amenity") == "library":
                place_type = "Public library"
            else:
                place_type = "Community center"
            key = (str(name).lower(), address.lower())
            if key in seen:
                continue
            seen.add(key)
            places.append({
                "name": str(name)[:160],
                "type": place_type,
                "address": str(address)[:240],
                "distance_m": round(_distance_miles(lat, lon, float(place_lat), float(place_lon)), 1),
                "osm_type": element.get("type"),
                "osm_id": element.get("id"),
            })
        places.sort(key=lambda place: place["distance_m"])
        return jsonify(places=places[:20], attribution="Place data © OpenStreetMap contributors")

    return app


def _local_secret(instance_path: str) -> str:
    path = os.path.join(instance_path, "local-secret.key")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as secret_file:
            return secret_file.read().strip()
    value = secrets.token_urlsafe(48)
    with open(path, "w", encoding="utf-8") as secret_file:
        secret_file.write(value)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return value


def _clean(value, max_length: int) -> str:
    return str(value or "").strip()[:max_length]


def _positive_int(value) -> int | None:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if 1 <= number <= 1_000_000 else None


def _parse_date(value, label: str):
    text = _clean(value, 20)
    if not text:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return (None, f"Enter a valid {label.lower()}.")


def _read_photo(upload):
    if not upload or not upload.filename:
        return None, None, None
    raw = upload.read(MAX_IMAGE_BYTES + 1)
    if len(raw) > MAX_IMAGE_BYTES:
        return None, None, "Photos must be 4 MB or smaller."
    ext = os.path.splitext(upload.filename.lower())[1]
    signatures = {
        ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
        ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
        ".jpeg": ("image/jpeg", b"\xff\xd8\xff"),
    }
    if ext not in signatures:
        return None, None, "Choose a PNG or JPEG photo."
    mime, signature = signatures[ext]
    if not raw.startswith(signature):
        return None, None, "The selected file does not match its image type."
    return raw, mime, None


def _error(message: str, status: int = 400):
    return jsonify(error=message), status


def login_required(function):
    @wraps(function)
    def wrapped(*args, **kwargs):
        user_id = session.get("user_id")
        user = db.session.get(User, user_id) if user_id else None
        if not user:
            return _error("Sign in to continue.", 401)
        g.user = user
        return function(*args, **kwargs)
    return wrapped


def _display_name(user: User) -> str:
    return user.organization_name or f"{user.first_name} {user.last_name}".strip()


def _open_listings(*, kind=None, query="", category="", categories=None, exclude_owner=None, limit=20) -> list[dict]:
    results = Listing.query.filter_by(status="open").filter(Listing.quantity > 0)
    if kind:
        results = results.filter_by(kind=kind)
    if kind == "surplus":
        results = results.filter(or_(Listing.expires_on.is_(None), Listing.expires_on >= date.today()))
    if category:
        results = results.filter_by(category=category)
    if categories:
        results = results.filter(Listing.category.in_(categories))
    if exclude_owner:
        results = results.filter(Listing.owner_id != exclude_owner)
    if query:
        like = f"%{query}%"
        results = results.join(User, Listing.owner_id == User.id).filter(or_(
            Listing.item_name.ilike(like),
            Listing.category.ilike(like),
            Listing.details.ilike(like),
            User.city.ilike(like),
            User.organization_name.ilike(like),
            User.first_name.ilike(like),
        ))
    return [_listing_data(item, _current_user_id()) for item in results.order_by(Listing.created_at.desc()).limit(limit).all()]


def _current_user_id() -> int:
    from flask import g
    return g.user.id


def _listing_data(listing: Listing, viewer_id: int) -> dict:
    owner = listing.owner
    saved = db.session.get(Favorite, (viewer_id, listing.id)) is not None
    request_count = SupplyRequest.query.filter_by(listing_id=listing.id).count()
    return {
        "id": listing.id,
        "owner_id": listing.owner_id,
        "owner_name": _display_name(owner),
        "owner_type": owner.organization_type if owner.account_type == "organization" else "Community member",
        "city": owner.city,
        "kind": listing.kind,
        "item_name": listing.item_name,
        "category": listing.category,
        "quantity": listing.quantity,
        "unit": listing.unit,
        "condition": listing.condition,
        "expires_on": listing.expires_on.isoformat() if listing.expires_on else None,
        "pickup_window": listing.pickup_window,
        "priority": listing.priority,
        "needed_by": listing.needed_by.isoformat() if listing.needed_by else None,
        "details": listing.details,
        "has_photo": listing.photo_data is not None,
        "photo_url": f"/api/listings/{listing.id}/photo" if listing.photo_data else None,
        "status": listing.status,
        "created_at": iso_time(listing.created_at),
        "request_count": request_count,
        "is_saved": saved,
        "is_mine": listing.owner_id == viewer_id,
    }


def _pending_request_data(listing: Listing) -> list[dict]:
    requests = SupplyRequest.query.filter_by(listing_id=listing.id, status="pending").order_by(
        SupplyRequest.created_at.asc(), SupplyRequest.id.asc()
    ).all()
    output = []
    for supply_request in requests:
        conversation = Conversation.query.filter_by(request_id=supply_request.id).first()
        output.append({
            "conversation_id": conversation.id if conversation else None,
            "request_id": supply_request.id,
            "requester_name": _display_name(supply_request.requester),
            "requester_city": supply_request.requester.city,
            "quantity": supply_request.quantity,
            "unit": listing.unit,
            "message": supply_request.message,
            "created_at": iso_time(supply_request.created_at),
            "is_first": bool(output == []),
        })
    return output


def _message_data(message: Message, viewer_id: int) -> dict:
    return {
        "id": message.id,
        "body": message.body,
        "sender_id": message.sender_id,
        "sender_name": "Hidaya" if message.is_system else _display_name(message.sender),
        "is_mine": message.sender_id == viewer_id,
        "is_system": message.is_system,
        "created_at": iso_time(message.created_at),
    }


def _conversation_data(conversation: Conversation, viewer_id: int, include_messages: bool) -> dict:
    supply_request = conversation.supply_request
    listing = conversation.listing
    is_supplier = viewer_id == conversation.supplier_id
    other = conversation.recipient if is_supplier else conversation.supplier
    data = {
        "id": conversation.id,
        "listing_id": listing.id,
        "listing_name": listing.item_name,
        "category": listing.category,
        "kind": listing.kind,
        "quantity": supply_request.quantity,
        "unit": listing.unit,
        "status": conversation.status,
        "role": "giving" if is_supplier else "receiving",
        "other_name": _display_name(other),
        "other_type": other.organization_type if other.account_type == "organization" else "Community member",
        "other_city": other.city,
        "can_decide": viewer_id == listing.owner_id and conversation.status == "requested",
        "is_first_request": _is_first_pending(supply_request),
        "pickup_when": iso_time(conversation.pickup_when),
        "place_type": conversation.place_type,
        "place_name": conversation.place_name,
        "place_address": conversation.place_address,
        "created_at": iso_time(conversation.created_at),
        "updated_at": iso_time(conversation.updated_at),
    }
    if include_messages:
        data["messages"] = [_message_data(message, viewer_id) for message in conversation.messages]
    else:
        latest = conversation.messages[-1] if conversation.messages else None
        data["latest_message"] = _message_data(latest, viewer_id) if latest else None
    return data


def _is_first_pending(supply_request: SupplyRequest) -> bool:
    if supply_request.status != "pending":
        return False
    first_pending = SupplyRequest.query.filter_by(listing_id=supply_request.listing_id, status="pending").order_by(
        SupplyRequest.created_at.asc(), SupplyRequest.id.asc()
    ).first()
    return first_pending is not None and first_pending.id == supply_request.id


def _ripple_data(user: User) -> dict:
    completed = Conversation.query.filter(
        Conversation.status == "transferred",
        or_(Conversation.supplier_id == user.id, Conversation.recipient_id == user.id),
    ).all()
    outgoing = [item for item in completed if item.supplier_id == user.id]
    incoming = [item for item in completed if item.recipient_id == user.id]
    item_count = sum(item.supply_request.quantity for item in outgoing)
    supported_org_ids = {item.recipient_id for item in outgoing if item.recipient.account_type == "organization" and item.recipient_id != user.id}
    category_counts = {}
    for item in outgoing:
        category = item.listing.category
        category_counts[category] = category_counts.get(category, 0) + item.supply_request.quantity

    active_days = sorted({
        item.completed_at.date() for item in completed if item.completed_at
    }, reverse=True)
    today = utcnow().date()
    streak = 0
    if active_days and active_days[0] in {today, today - timedelta(days=1)}:
        expected = active_days[0]
        for day in active_days:
            if day != expected:
                break
            streak += 1
            expected -= timedelta(days=1)

    total_exchanges = len(completed)
    thresholds = [1, 5, 10, 25]
    next_goal = next((goal for goal in thresholds if goal > total_exchanges), thresholds[-1] + 25)
    previous_goal = max((goal for goal in thresholds if goal <= total_exchanges), default=0)
    progress = min(100, round((total_exchanges - previous_goal) / max(1, next_goal - previous_goal) * 100))
    badges = []
    if total_exchanges >= 1:
        badges.append({"name": "First connection", "description": "Completed your first exchange."})
    if item_count >= 5:
        badges.append({"name": "Community giver", "description": "Redirected at least 5 items."})
    if total_exchanges >= 5:
        badges.append({"name": "Reliable partner", "description": "Completed 5 exchanges."})

    return {
        "items_redirected": item_count,
        "donations_given": len(outgoing),
        # Count completed inbound exchanges whether the account asked for a need
        # post or requested an existing surplus listing.
        "needs_met": len(incoming),
        "organizations_supported": len(supported_org_ids),
        "completed_exchanges": total_exchanges,
        "streak_days": streak,
        "next_badge_goal": next_goal,
        "progress_percent": progress,
        "badges": badges,
        "by_category": category_counts,
    }


def _distance_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius = 3958.8
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    value = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return radius * 2 * math.atan2(math.sqrt(value), math.sqrt(1 - value))


app = create_app()


if __name__ == "__main__":
    # Bind to localhost. Set up a production WSGI server before public deployment.
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")), debug=False)
