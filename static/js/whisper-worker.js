import {env, pipeline, WhisperTextStreamer} from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js";
import {loadSpeechDetector, ort, SAMPLE_RATE, speechWindows} from "./speech-detection.js";

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? 0 : 1;

const FINAL_WINDOW_SECONDS = 28;
const speechModels = new Map([
    ["en", {model: "Xenova/whisper-small.en", dtype: "q8", options: {}}],
    ["hi", {
        model: "onnx-community/whisper-hindi-small-ONNX",
        dtype: "q8",
        // The ONNX export omits the multilingual generation metadata.
        options: {
            is_multilingual: true, language: "hi", task: "transcribe",
            lang_to_id: {"<|hi|>": 50276}, task_to_id: {transcribe: 50359},
            no_timestamps_token_id: 50363
        }
    }],
    ["hi-en", {
        model: "di12355/whisper-hinglish-swift-onnx",
        dtype: {encoder_model: "fp32", decoder_model_merged: "q8"},
        options: {language: "en", task: "transcribe"}
    }]
]);
let recognizer;
let recognitionOptions;
let speechDetector;
let fastPreview;
let previewLanguage;

async function loadFastPreview() {
    try {
        const {createShruti} = await import("https://cdn.jsdelivr.net/npm/shruti-onnx@0.2.0/index.mjs");
        const model = await createShruti({ort, language: "hi"});
        await model.transcribe(new Float32Array(SAMPLE_RATE), {language: "hi"});
        return model;
    } catch (error) {
        console.warn("Using Whisper for the live preview:", error.message);
        return null;
    }
}

self.onmessage = async ({data}) => {
    try {
        if (data.type === "load") {
            const config = speechModels.get(data.mode);
            if (!config) throw new Error("Choose a supported speech language.");
            previewLanguage = data.mode === "hi-en" ? undefined : data.mode;
            recognitionOptions = config.options;
            recognizer = await pipeline("automatic-speech-recognition", config.model, {
                device: "wasm",
                dtype: config.dtype,
                progress_callback: ({status, file, progress}) => {
                    if (status === "progress" && file.endsWith(".onnx") && Number.isFinite(progress)) {
                        self.postMessage({type: "progress", progress});
                    }
                }
            });
            self.postMessage({type: "progress", warming: true});
            speechDetector = await loadSpeechDetector();
            fastPreview = await loadFastPreview();
            await recognizer(new Float32Array(32000), {...recognitionOptions, max_new_tokens: 1});
            self.postMessage({type: "ready"});
            return;
        }

        const shortHindiPause = data.final && recognitionOptions.language === "hi";
        const silenceGap = data.final ? (shortHindiPause ? 0.4 : 1) * SAMPLE_RATE : Infinity;
        const windows = await speechWindows(speechDetector, data.audio, silenceGap);
        if (!data.final && fastPreview && windows.length) {
            const audio = windows[0];
            const reachesCaptureEdge =
                audio.byteOffset + audio.byteLength === data.audio.byteOffset + data.audio.byteLength;
            if (previewLanguage !== "en" && reachesCaptureEdge && audio.length < 0.75 * SAMPLE_RATE) {
                self.postMessage({type: "result", text: ""});
                return;
            }
            try {
                const options = previewLanguage ? {language: previewLanguage} : {};
                const {text} = await fastPreview.transcribe(audio, options);
                self.postMessage({type: "result", text: text.trim()});
                return;
            } catch (error) {
                console.warn("Using Whisper for the live preview:", error.message);
                fastPreview = null;
            }
        }
        const parts = [];
        for (const audio of windows) {
            const seconds = Math.min(audio.length / SAMPLE_RATE, FINAL_WINDOW_SECONDS);
            let draft = "";
            const streamer = data.final ? undefined : new WhisperTextStreamer(recognizer.tokenizer, {
                skip_prompt: true,
                callback_function: text => {
                    draft += text;
                    if (draft.trim()) self.postMessage({type: "partial", text: draft.trim()});
                }
            });
            const result = await recognizer(audio, {
                ...recognitionOptions,
                return_timestamps: false,
                streamer,
                max_new_tokens: Math.min(256, Math.ceil(seconds * 18) + 12),
                ...(data.final && audio.length > FINAL_WINDOW_SECONDS * SAMPLE_RATE
                    ? {chunk_length_s: FINAL_WINDOW_SECONDS, stride_length_s: 4}
                    : {})
            });
            if (result.text.trim()) parts.push(result.text.trim());
        }
        self.postMessage({type: "result", text: parts.join(" ")});
    } catch (error) {
        self.postMessage({type: "error", message: error.message});
    }
};
