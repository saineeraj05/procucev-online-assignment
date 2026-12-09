import os
import secrets
from datetime import timedelta
from pathlib import Path

from flask import Flask, render_template, session
from flask_socketio import SocketIO

from history import init_history
from transcription import SAMPLE_RATE, transcribe_audio


PCM_SAMPLE_BYTES = 4
MAX_AUDIO_BYTES = 5 * SAMPLE_RATE * PCM_SAMPLE_BYTES


def session_secret(instance_path):
    configured = os.getenv("SECRET_KEY")
    if configured:
        return configured
    directory = Path(instance_path)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "session-key"
    if not path.exists():
        path.write_text(secrets.token_hex(32), encoding="ascii")
    return path.read_text(encoding="ascii").strip()


app = Flask(__name__)
app.config.update(
    SECRET_KEY=session_secret(app.instance_path),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=bool(os.getenv("RENDER")),
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
    MAX_CONTENT_LENGTH=128_000,
)
speech_engine = os.getenv("TRANSCRIPTION_ENGINE", "browser")
if speech_engine not in {"browser", "server"}:
    raise ValueError("TRANSCRIPTION_ENGINE must be browser or server.")
socketio = SocketIO(app, async_mode="threading", max_http_buffer_size=500_000)
init_history(app)


@app.get("/")
def index():
    if "history_owner" not in session:
        session.permanent = True
        session["history_owner"] = secrets.token_urlsafe(32)
    return render_template("index.html", browser_whisper=speech_engine == "browser")


@app.after_request
def allow_browser_inference_threads(response):
    if speech_engine == "browser":
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        response.headers["Cross-Origin-Embedder-Policy"] = "credentialless"
    return response


@app.get("/health")
def health():
    return {"status": "healthy"}


@socketio.on("audio_chunk")
def handle_audio(audio_data):
    if speech_engine != "server":
        return {"success": False, "error": "This deployment transcribes audio in the browser."}
    if not session.get("history_owner"):
        return {"success": False, "error": "Reload the page and try again."}
    if (
        not isinstance(audio_data, bytes)
        or not 0 < len(audio_data) <= MAX_AUDIO_BYTES
        or len(audio_data) % PCM_SAMPLE_BYTES
    ):
        return {"success": False, "error": "Invalid audio chunk."}

    try:
        text, language = transcribe_audio(audio_data)
    except ValueError:
        return {"success": False, "error": "Invalid audio samples."}
    except ImportError as error:
        app.logger.error("Transcription dependency could not load: %s", error)
        if "application control policy" in str(error).lower():
            message = "Windows App Control blocked a Whisper dependency. Use the default browser mode on Windows."
        else:
            message = "A Whisper dependency could not load. Check the server log and project requirements."
        return {"success": False, "error": message, "engine_unavailable": True}
    except Exception:
        app.logger.exception("Transcription failed")
        return {"success": False, "error": "The transcription engine could not process this audio."}

    return {"success": True, "text": text, "language": language}


if __name__ == "__main__":
    socketio.run(app, host="127.0.0.1", port=5000, allow_unsafe_werkzeug=True)
