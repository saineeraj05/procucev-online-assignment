
import os
import threading

MODEL_NAME = os.getenv("WHISPER_MODEL", "small.en")
SAMPLE_RATE = 16000

model = None
model_lock = threading.Lock()


def transcribe_audio(audio_bytes):
    import numpy as np

    global model
    audio = np.frombuffer(audio_bytes, dtype="<f4").copy()

    if len(audio) < SAMPLE_RATE // 2:
        return "", "unknown"

    if not np.isfinite(audio).all():
        raise ValueError("Invalid audio data")

    if np.sqrt(np.mean(audio ** 2)) < 0.003:
        return "", "unknown"

    with model_lock:
        if model is None:
            from faster_whisper import WhisperModel

            model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", cpu_threads=2)
        segments, info = model.transcribe(
            audio,
            task="transcribe",
            language="en",
            beam_size=1,
            vad_filter=True,
            condition_on_previous_text=False,
        )

        text = " ".join(segment.text.strip() for segment in segments).strip()

    return text, info.language
