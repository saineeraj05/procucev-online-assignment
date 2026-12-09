import os
from uuid import uuid4

from unittest.mock import patch

os.environ["DATABASE_URL"] = "sqlite:///:memory:"
os.environ["SECRET_KEY"] = "test-only"
from app import app, socketio

app.config["TESTING"] = True
with app.test_client() as guest:
    assert guest.get("/api/transcripts").status_code == 403
client = app.test_client()
dashboard = client.get("/")
assert dashboard.status_code == 200
assert dashboard.get_data(as_text=True).lower().count("<!doctype html>") == 1
html = dashboard.get_data(as_text=True)
assert "Live speech to text" in html
browser_mode = os.getenv("TRANSCRIPTION_ENGINE", "browser") == "browser"
if browser_mode:
    assert 'id="speechMode"' in html and 'value="hi"' in html and 'value="hi-en"' in html
else:
    assert 'id="speechMode"' not in html
assert client.get("/health").json == {"status": "healthy"}
for path in ("/static/js/recorder.js", "/static/js/history.js", "/static/css/style.css",
             "/static/js/browser-whisper.js", "/static/js/whisper-worker.js",
             "/static/js/speech-detection.js"):
    assert client.get(path).status_code == 200, path
assert client.get("/api/transcripts").json == []
client_id = str(uuid4())
text = "आज हमारी client meeting तीन बजे है"
payload = {"id": client_id, "text": text}
assert client.post("/api/transcripts", json={"text": ""}).status_code == 400
assert client.post("/api/transcripts", json=payload).status_code == 201
assert client.post("/api/transcripts", json=payload).status_code == 200
record = client.get("/api/transcripts").json
assert len(record) == 1 and record[0]["text"] == text
cookie = client.get_cookie("session").value
reopened = app.test_client()
reopened.set_cookie("session", cookie)
assert reopened.get("/api/transcripts").json[0]["text"] == text
other = app.test_client()
other.get("/")
assert other.get("/api/transcripts").json == []
path = "/api/transcripts/" + client_id
assert other.patch(path, json={"text": "private"}).status_code == 404
assert other.delete(path).status_code == 404
assert client.patch(path, json={"text": text + "।"}).json["text"] == text + "।"
assert client.get("/api/transcripts").json[0]["text"] == text + "।"
assert client.delete(path).status_code == 204
assert client.get("/api/transcripts").json == []

socket = socketio.test_client(app, flask_test_client=client)
silent = bytes(16000 * 4)
if browser_mode:
    with patch("app.transcribe_audio") as transcriber:
        response = socket.emit("audio_chunk", silent, callback=True)
        assert not response["success"] and "in the browser" in response["error"]
        transcriber.assert_not_called()
else:
    assert socket.emit("audio_chunk", b"bad", callback=True)["success"] is False
    with patch("app.transcribe_audio", return_value=("The meeting starts now.", "en")):
        assert socket.emit("audio_chunk", silent, callback=True) == {
            "success": True, "text": "The meeting starts now.", "language": "en"
        }
    with patch("app.transcribe_audio", side_effect=ImportError("An Application Control policy has blocked this file.")):
        unavailable = socket.emit("audio_chunk", silent, callback=True)
        assert unavailable["engine_unavailable"] and "Windows App Control" in unavailable["error"]
socket.disconnect()
print("Passed: dashboard and asset routes, scoped SQLite CRUD, refresh, validation, idempotency, Socket.IO payload and response contract.")
