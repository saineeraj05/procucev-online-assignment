"""Exercise the same binary Socket.IO input the browser sends."""
import os
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from faster_whisper.audio import decode_audio

os.environ["DATABASE_URL"] = "sqlite:///:memory:"
os.environ["SECRET_KEY"] = "test-only"
os.environ["TRANSCRIPTION_ENGINE"] = "server"
from app import app, socketio
from transcription import SAMPLE_RATE

client = app.test_client()
client.get("/")
socket = socketio.test_client(app, flask_test_client=client)

with tempfile.TemporaryDirectory() as folder:
    for voice, message in [
        ("en-us", "Good morning. The client meeting starts now."),
        ("en-gb", "Please bring your notes to the workshop."),
    ]:
        wav = Path(folder) / "speech.wav"
        subprocess.run(["espeak-ng", "-s", "152", "-v", voice, "-w", str(wav), message], check=True)
        audio = decode_audio(str(wav), sampling_rate=SAMPLE_RATE)
        words = []
        for start in range(0, len(audio), 3 * SAMPLE_RATE):
            chunk = audio[start:start + 3 * SAMPLE_RATE]
            chunk = np.pad(chunk, (0, max(0, SAMPLE_RATE // 2 - len(chunk))))
            result = socket.emit("audio_chunk", chunk.astype("<f4").tobytes(), callback=True)
            assert result["success"], result
            if result["text"]:
                assert result["language"] == "en", result
                words.append(result["text"])
        assert words, f"No transcript produced for {message}"
        print(f"Input: {message}\nOutput: {' '.join(words)}", flush=True)
socket.disconnect()
