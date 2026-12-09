import os
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from flask import Blueprint, abort, request, session
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy.exc import IntegrityError

db = SQLAlchemy()
history = Blueprint("history", __name__, url_prefix="/api/transcripts")
MAX_TEXT_LENGTH = 10_000


class Transcript(db.Model):
    id = db.Column(db.String(36), primary_key=True)
    owner = db.Column(db.String(43), nullable=False, index=True)
    text = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False)

    def as_json(self):
        # SQLite returns naive datetimes. Transcripts are always written in UTC.
        created_at = self.created_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        return {
            "id": self.id,
            "text": self.text,
            "created_at": created_at.astimezone(timezone.utc).isoformat(),
        }


def init_history(app):
    url = os.getenv("DATABASE_URL")
    if url:
        if url.startswith(("postgres://", "postgresql://")):
            url = "postgresql+psycopg://" + url.split("://", 1)[1]
    else:
        Path(app.instance_path).mkdir(parents=True, exist_ok=True)
        url = "sqlite:///transcripts.sqlite3"
    app.config.update(SQLALCHEMY_DATABASE_URI=url, SQLALCHEMY_ENGINE_OPTIONS={"pool_pre_ping": True})
    db.init_app(app)
    app.register_blueprint(history)
    with app.app_context():
        db.create_all()


@history.before_request
def require_session():
    if not session.get("history_owner"):
        return {"error": "Open the dashboard before accessing transcript history."}, 403


def find_transcript(transcript_id):
    return db.session.scalar(
        db.select(Transcript).filter_by(id=str(transcript_id), owner=session["history_owner"])
    )


def transcript_text(payload):
    value = payload.get("text") if isinstance(payload, dict) else None
    text = value.strip() if isinstance(value, str) else ""
    if not 0 < len(text) <= MAX_TEXT_LENGTH or "\x00" in text:
        abort(400, f"Enter between 1 and {MAX_TEXT_LENGTH:,} characters.")
    return text


@history.errorhandler(400)
@history.errorhandler(404)
@history.errorhandler(409)
def api_error(error):
    return {"error": error.description}, error.code


@history.get("")
def list_transcripts():
    items = db.session.scalars(
        db.select(Transcript)
        .filter_by(owner=session["history_owner"])
        .order_by(Transcript.created_at.desc(), Transcript.id.desc())
    )
    return [item.as_json() for item in items]


@history.post("")
def create_transcript():
    payload = request.get_json(silent=True)
    text = transcript_text(payload)
    try:
        transcript_id = str(UUID(payload.get("id", "")))
    except (ValueError, TypeError, AttributeError):
        abort(400, "Invalid transcript ID.")

    item = Transcript(
        id=transcript_id,
        owner=session["history_owner"],
        text=text,
        created_at=datetime.now(timezone.utc),
    )
    db.session.add(item)
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        existing = find_transcript(transcript_id)
        if existing is None or existing.text != text:
            abort(409, "That transcript ID is already in use.")
        return existing.as_json()
    return item.as_json(), 201


@history.patch("/<uuid:transcript_id>")
def update_transcript(transcript_id):
    item = find_transcript(transcript_id)
    if item is None:
        abort(404, "Transcript not found.")
    item.text = transcript_text(request.get_json(silent=True))
    db.session.commit()
    return item.as_json()


@history.delete("/<uuid:transcript_id>")
def delete_transcript(transcript_id):
    item = find_transcript(transcript_id)
    if item is None:
        abort(404, "Transcript not found.")
    db.session.delete(item)
    db.session.commit()
    return "", 204
