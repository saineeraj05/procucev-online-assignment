const workerUrl = document.body.dataset.whisperWorker;
const browserWhisper = workerUrl ? new BrowserWhisper(workerUrl) : null;
const socket = browserWhisper ? null : io();

const TARGET_SAMPLE_RATE = 16000;
const MAX_RECORDING_SECONDS = 120;
const SERVER_CHUNK_SAMPLES = 3 * TARGET_SAMPLE_RATE;
const PREVIEW_STEP_SAMPLES = 0.9 * TARGET_SAMPLE_RATE;
const PREVIEW_RETRY_SAMPLES = 0.45 * TARGET_SAMPLE_RATE;
const PREVIEW_WINDOW_SAMPLES = 10 * TARGET_SAMPLE_RATE;

let audioContext = null;
let microphoneStream = null;
let source = null;
let processor = null;

let isRecording = false;
let isStarting = false;
let isStopping = false;
let isProcessing = false;
let isReleasing = false;
let draftId = null;
let savedText = null;
let isSaving = false;
let audioHadError = false;

let audioBuffer = [];
let pendingChunks = [];
let recordedAudio = null;
let recordedSamples = 0;
let previewStart = 0;
let previewEnd = 0;
let previewPrefix = "";
let previewText = "";
let finalBrowserAudio = null;

let timerInterval = null;
let startTime = 0;

let resamplePosition = 0;
let previousSample = 0;

const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const copyBtn = document.getElementById("copyBtn");
const clearBtn = document.getElementById("clearBtn");
const saveBtn = document.getElementById("saveBtn");

const transcript = document.getElementById("transcript");
const statusLabel = document.getElementById("status");
const connectionStatus = document.getElementById("connectionStatus");
const speechMode = document.getElementById("speechMode");
const timer = document.getElementById("timer");
const micIcon = document.getElementById("micIcon");
const micMessage = document.getElementById("micMessage");
const errorMessage = document.getElementById("errorMessage");
const wordCount = document.getElementById("wordCount");

function showError(message) {
    errorMessage.textContent = message;
}

function updateWordCount() {
    const text = transcript.value.trim();
    const count = text ? text.split(/\s+/).length : 0;
    wordCount.textContent = count === 1 ? "1 word" : count + " words";
    updateButtons();
}

function updateTimer() {
    const seconds = Math.floor((Date.now() - startTime) / 1000);
    const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
    const remainder = String(seconds % 60).padStart(2, "0");
    timer.textContent = minutes + ":" + remainder;
    if (seconds >= MAX_RECORDING_SECONDS) stopRecording();
}

function updateButtons() {
    const busy = isRecording || isStarting ||
                 isStopping || isProcessing || isSaving;

    startBtn.disabled = busy || Boolean(socket && !socket.connected);
    stopBtn.disabled = !isRecording;
    clearBtn.disabled = busy;
    transcript.readOnly = busy;
    if (speechMode) speechMode.disabled = busy;
    saveBtn.disabled = busy || !transcript.value.trim() || transcript.value.trim() === savedText;
}

socket?.on("connect", () => {
    connectionStatus.textContent = "● Connected";
    connectionStatus.style.color = "#16a34a";
    updateButtons();
});

socket?.on("disconnect", () => {
    connectionStatus.textContent = "● Disconnected";
    connectionStatus.style.color = "#dc2626";

    audioHadError = true;
    showError("Connection lost. Any recovered transcript remains available to save.");

    pendingChunks = [];
    audioBuffer = [];

    if (isRecording) {
        stopRecording(false);
    }

    updateButtons();
});

function resampleAudio(input, inputSampleRate) {
    if (inputSampleRate === TARGET_SAMPLE_RATE) {
        return input;
    }

    const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
    const output = [];

    while (resamplePosition < input.length - 1) {
        const index = Math.floor(resamplePosition);
        const fraction = resamplePosition - index;

        const first = index < 0
            ? previousSample
            : input[index];

        const second = input[index + 1];

        output.push(
            first + (second - first) * fraction
        );

        resamplePosition += ratio;
    }

    resamplePosition -= input.length;
    previousSample = input[input.length - 1];

    return output;
}

function appendTranscript(text) {
    if (!text?.trim()) return;

    transcript.value = [transcript.value.trim(), text.trim()].filter(Boolean).join(" ");
    transcript.scrollTop = transcript.scrollHeight;
    updateWordCount();
}

function finishRecording() {
    if (!isStopping || isReleasing || isProcessing || pendingChunks.length) return;

    isStopping = false;
    statusLabel.textContent = "Ready";
    statusLabel.classList.remove("recording");
    const needsModel = browserWhisper && !browserWhisper.worker;
    startBtn.textContent = needsModel ? "Load speech model" : "Start Recording";
    micMessage.textContent = needsModel ? "Load the speech model to begin." : "Click Start Recording to begin";
    updateButtons();
    if (!audioHadError && transcript.value.trim()) {
        saveDraft();
    } else if (!audioHadError) {
        showError("No speech detected. Try speaking closer to the microphone.");
    }
}

async function saveDraft() {
    const text = transcript.value.trim();
    if (!text || isSaving || text === savedText) return;

    draftId ??= crypto.randomUUID();
    isSaving = true;
    updateButtons();
    try {
        await requestHistory(savedText === null ? "" : "/" + draftId, {
            method: savedText === null ? "POST" : "PATCH",
            body: JSON.stringify({id: draftId, text})
        });
        savedText = text;
        setHistoryMessage("Transcript saved.");
        await refreshHistory();
    } catch (error) {
        showError(error.message);
    } finally {
        isSaving = false;
        updateButtons();
    }
}

function resetDraft() {
    draftId = null;
    savedText = null;
    audioHadError = false;
    transcript.value = "";
    timer.textContent = "00:00";
    updateWordCount();
}

function sendNextChunk() {
    if (isProcessing) {
        return;
    }

    if (socket && !socket.connected) {
        pendingChunks = [];
        finishRecording();
        return;
    }

    const isFinal = finalBrowserAudio !== null;
    const previewLimit = previewStart + PREVIEW_WINDOW_SAMPLES;
    const nextPreviewEnd = Math.min(recordedSamples, previewLimit);
    const previewStep = !previewText && previewEnd > previewStart ? PREVIEW_RETRY_SAMPLES : PREVIEW_STEP_SAMPLES;
    // Decode the newest audio in the window instead of queuing stale previews.
    const hasPreview = browserWhisper && isRecording && nextPreviewEnd > previewEnd &&
        (nextPreviewEnd - previewEnd >= previewStep || nextPreviewEnd === previewLimit);
    if (!isFinal && !hasPreview && pendingChunks.length === 0) {
        finishRecording();
        return;
    }

    isProcessing = true;

    const chunk = isFinal ? finalBrowserAudio :
        hasPreview ? recordedAudio.slice(previewStart, nextPreviewEnd) : pendingChunks.shift();
    if (hasPreview) previewEnd = nextPreviewEnd;
    finalBrowserAudio = null;

    function showPreview(text, incremental = false) {
        if (!text || (incremental && (!isRecording || text.length <= previewText.length))) return;
        previewText = text;
        transcript.value = [previewPrefix, text].filter(Boolean).join(" ");
        transcript.scrollTop = transcript.scrollHeight;
        updateWordCount();
    }

    function completeChunk(response) {
        isProcessing = false;
        if (response?.success) {
            if (isFinal) {
                transcript.value = response.text;
                updateWordCount();
            } else if (hasPreview) {
                showPreview(response.text);
                if (nextPreviewEnd === previewLimit) {
                    previewPrefix = transcript.value;
                    previewStart = nextPreviewEnd;
                    previewText = "";
                }
            } else {
                appendTranscript(response.text);
            }
        } else {
            audioHadError = true;
            const message = response?.error || "Transcription failed.";
            showError(isFinal && transcript.value.trim() ? message + " You can edit and save the live draft." : message);
            if (response?.engine_unavailable) {
                pendingChunks = [];
                audioBuffer = [];
                if (isRecording) {
                    stopRecording(false);
                    return;
                }
            }
        }
        sendNextChunk();
    }

    if (browserWhisper) {
        browserWhisper.transcribe(chunk, isFinal, hasPreview ? text => showPreview(text, true) : undefined).then(
            result => completeChunk({success: true, text: result.text}),
            error => completeChunk({engine_unavailable: true, error: error.message})
        );
    } else {
        socket.timeout(90000).emit("audio_chunk", chunk.buffer, (error, response) => {
            completeChunk(error ? {error: "Transcription request timed out."} : response);
        });
    }
}

function queueAudio(samples) {
    pendingChunks.push(new Float32Array(samples));
    sendNextChunk();
}

function captureAudio(event) {
    if (!isRecording) return;

    const input = event.inputBuffer.getChannelData(0);
    const samples = resampleAudio(input, audioContext.sampleRate);
    if (recordedAudio) {
        const remaining = recordedAudio.length - recordedSamples;
        const captured = samples.length <= remaining ? samples : samples.slice(0, remaining);
        recordedAudio.set(captured, recordedSamples);
        recordedSamples += captured.length;
        if (recordedSamples === recordedAudio.length) stopRecording();
        else sendNextChunk();
        return;
    }

    for (const sample of samples) audioBuffer.push(sample);
    while (audioBuffer.length >= SERVER_CHUNK_SAMPLES) {
        queueAudio(audioBuffer.splice(0, SERVER_CHUNK_SAMPLES));
    }
}

async function prepareSpeechModel() {
    isStarting = true;
    showError("");
    statusLabel.textContent = "Loading";
    micMessage.textContent = "Downloading Whisper on first use. This may take a few minutes.";
    updateButtons();

    try {
        await browserWhisper.load(speechMode.value, ({progress, warming}) => {
            micMessage.textContent = warming ? "Preparing Whisper for live recording." :
                "Downloading a Whisper model file: " + Math.floor(progress) + "%";
        });
        startBtn.textContent = "Start Recording";
        micMessage.textContent = "Speech model ready. Click Start Recording.";
    } catch (error) {
        showError(error.message);
        micMessage.textContent = "Click Load speech model to retry.";
    } finally {
        statusLabel.textContent = "Ready";
        isStarting = false;
        updateButtons();
    }
}

async function startRecording() {
    if (isRecording || isStarting || isStopping || isProcessing) return;

    if (browserWhisper && !browserWhisper.worker) {
        await prepareSpeechModel();
        return;
    }

    if (transcript.value.trim() && transcript.value.trim() !== savedText &&
        !window.confirm("Discard the unsaved draft and start a new recording?")) return;

    if (socket && !socket.connected) {
        showError("Server is not connected.");
        return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
        showError("Microphone access is not supported.");
        return;
    }

    isStarting = true;
    showError("");
    updateButtons();

    audioBuffer = [];
    pendingChunks = [];
    finalBrowserAudio = null;
    recordedAudio = browserWhisper ? new Float32Array(MAX_RECORDING_SECONDS * TARGET_SAMPLE_RATE) : null;
    recordedSamples = 0;
    previewStart = 0;
    previewEnd = 0;
    previewPrefix = "";
    previewText = "";

    resamplePosition = 0;
    previousSample = 0;

    try {
        microphoneStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                channelCount: 1,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        });
        if (socket && !socket.connected) throw new Error("Server disconnected");

        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        audioContext = new AudioContextClass();
        await audioContext.resume();

        source = audioContext.createMediaStreamSource(microphoneStream);
        processor = audioContext.createScriptProcessor(4096, 1, 1);
        processor.onaudioprocess = captureAudio;

        source.connect(processor);

        // Keep capture active without playing the microphone back.
        const silentGain = audioContext.createGain();
        silentGain.gain.value = 0;

        processor.connect(silentGain);
        silentGain.connect(audioContext.destination);

        if (socket && !socket.connected) throw new Error("Server disconnected");
        resetDraft();
        isRecording = true;
        isStarting = false;

        statusLabel.textContent = "Recording";
        statusLabel.classList.add("recording");

        micIcon.classList.add("active");

        micMessage.textContent =
            "Listening... Speak naturally.";

        startTime = Date.now();

        updateTimer();

        timerInterval = setInterval(
            updateTimer,
            1000
        );

        updateButtons();

    } catch (error) {
        console.error(error);

        await releaseMicrophone();

        isStarting = false;
        isRecording = false;

        showError(
            "Unable to start recording. Check microphone permissions and server connection."
        );

        updateButtons();
    }
}

async function releaseMicrophone() {
    if (processor) {
        processor.onaudioprocess = null;
        processor.disconnect();
        processor = null;
    }

    if (source) {
        source.disconnect();
        source = null;
    }

    if (microphoneStream) {
        microphoneStream.getTracks().forEach(
            track => track.stop()
        );

        microphoneStream = null;
    }

    if (audioContext) {
        const context = audioContext;
        audioContext = null;

        if (context.state !== "closed") {
            await context.close();
        }
    }
}

async function stopRecording(sendRemaining = true) {
    if (!isRecording) {
        return;
    }

    isRecording = false;
    isStopping = true;
    isReleasing = true;

    clearInterval(timerInterval);

    micIcon.classList.remove("active");

    statusLabel.textContent = "Processing";
    statusLabel.classList.remove("recording");

    micMessage.textContent =
        "Finishing your transcription...";

    updateButtons();

    try {
        await releaseMicrophone();
    } catch {
        // Microphone tracks are stopped before closing the audio context.
    } finally {
        isReleasing = false;
    }

    if (browserWhisper) {
        if (sendRemaining && browserWhisper.worker && recordedSamples) {
            finalBrowserAudio = recordedAudio.slice(0, recordedSamples);
        }
        recordedAudio = null;
    } else if (sendRemaining && socket.connected && audioBuffer.length > 0) {
        if (audioBuffer.length < TARGET_SAMPLE_RATE / 2) {
            while (audioBuffer.length < TARGET_SAMPLE_RATE / 2) {
                audioBuffer.push(0);
            }
        }

        queueAudio(audioBuffer);
    }

    audioBuffer = [];

    sendNextChunk();
    finishRecording();
}

startBtn.addEventListener("click", startRecording);
speechMode?.addEventListener("change", () => {
    browserWhisper.reset();
    document.getElementById("modelName").textContent = speechMode.selectedOptions[0].dataset.modelName;
    startBtn.textContent = "Load speech model";
    micMessage.textContent = "Load the speech model to begin.";
    showError("");
});

stopBtn.addEventListener("click", () => {
    stopRecording();
});

copyBtn.addEventListener("click", async () => {
    const text = transcript.value.trim();

    if (!text) {
        showError("There is no transcription to copy.");
        return;
    }

    try {
        await navigator.clipboard.writeText(text);

        copyBtn.textContent = "Copied!";

        setTimeout(() => {
            copyBtn.textContent = "Copy";
        }, 1500);

    } catch {
        showError("Unable to copy text.");
    }
});

clearBtn.addEventListener("click", () => {
    resetDraft();
    showError("");
});
saveBtn.addEventListener("click", saveDraft);
document.addEventListener("transcript-deleted", event => {
    if (event.detail === draftId) {
        draftId = null;
        savedText = null;
        updateButtons();
    }
});
transcript.addEventListener("input", updateWordCount);
updateButtons();
