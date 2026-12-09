# LinguaLive

LinguaLive turns microphone audio into text in English, Hindi, or a mix of the two. A draft appears while you speak. When you stop recording, the app runs a final transcription pass and saves the result to **Transcript history**, where you can edit or delete it.

Built for the Procucev AI real-time transcription assignment.

# Live Demo
Deployed Application: https://lingualive-476f.onrender.com/

For the best experience, use Google Chrome or Microsoft Edge and allow microphone access.

The application may take a little longer to load initially due to Render's free-tier cold start and the first-time download of browser-based speech recognition models.

## Run it on Windows

You’ll need Python 3.12, Chrome or Edge, and a microphone. Open PowerShell in the project folder and run:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-browser.txt
.\.venv\Scripts\python.exe app.py
```

If your virtual environment already has the dependencies installed, start with the last command.

Open [localhost:5000](http://localhost:5000), choose a language, and click **Load speech model**. The first load needs an internet connection to download the model files. Once the model is ready, click **Start Recording** and allow microphone access.

## Try a recording

| Mode | Try saying | Saved text |
| --- | --- | --- |
| English | The client meeting starts at three. | English |
| Hindi | कृपया अपनी किताब साथ लाएँ। | Hindi in Devanagari |
| Hindi + English | Aaj hamari client meeting teen baje hai. | Mixed Hindi and English in Roman script |

1. Speak a full sentence and watch the draft appear.
2. Click **Stop Recording** and wait for the final text to appear in history. It can differ from the draft because the final model works from the full recording.
3. Edit the saved transcript, then refresh the page to check that the edit persisted. Delete the entry when you’re done.

## How it works

The Web Audio API captures the microphone input, and a Web Worker runs the speech models. [Silero VAD](https://github.com/snakers4/silero-vad) detects speech, while [Shruti ONNX](https://github.com/udgamlabs/shruti) produces the live draft. Transformers.js and ONNX Runtime Web run the final transcription in the browser using WebAssembly.

| Mode | Final model |
| --- | --- |
| English | [Whisper Small English](https://huggingface.co/Xenova/whisper-small.en) |
| Hindi | [Whisper Hindi Small](https://huggingface.co/onnx-community/whisper-hindi-small-ONNX) |
| Hindi + English | [Whisper Hinglish Swift](https://huggingface.co/di12355/whisper-hinglish-swift-onnx) |

Flask serves the Jinja2 dashboard, which uses plain JavaScript and CSS. The history API uses SQLAlchemy to store transcripts in `instance/transcripts.sqlite3` by default. In browser mode, the microphone audio stays on the device and Flask receives the text for storage. A session cookie identifies the browser’s history, so a private window starts with a separate history.

## Run the smoke test

From the project folder on Windows:

```powershell
.\.venv\Scripts\python.exe -m tests.smoke
```

The smoke test checks transcript creation, retrieval, editing, deletion, and separation between browser sessions. The demo above exercises microphone capture and live transcription.

## Other ways to run it

- **Server-side English on Linux.** Install `requirements.txt` and run `TRANSCRIPTION_ENGINE=server python app.py`. This mode streams audio over Socket.IO to faster-whisper. It defaults to `small.en`, and you can set `WHISPER_MODEL` to choose a different model or a local model path.
- **Render.** The included [`render.yaml`](render.yaml) defines a native Python service with Gunicorn, HTTPS, and managed PostgreSQL. When you’re ready to publish, connect your repository as a Blueprint. The configuration supplies `DATABASE_URL` and `SECRET_KEY` to the app. [Render Blueprint guide](https://render.com/docs/infrastructure-as-code)
