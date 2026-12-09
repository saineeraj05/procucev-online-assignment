import * as ort from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.wasm.min.mjs";

export {ort};
const {env, InferenceSession, Tensor} = ort;

const MODEL = "https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/silero_vad_v5.onnx";
export const SAMPLE_RATE = 16000;
const FRAME = 512;
const CONTEXT = 64;
const PADDING = 3200;
const MIN_SPEECH_EVIDENCE = 3.2;
const SPEECH_START = 0.5;
const SPEECH_CONTINUES = 0.35;

env.wasm.numThreads = 1;

export function loadSpeechDetector() {
    return InferenceSession.create(MODEL, {executionProviders: ["wasm"]});
}

export async function speechWindows(detector, audio, silenceGap) {
    const input = new Float32Array(CONTEXT + FRAME);
    const rate = new Tensor("int64", BigInt64Array.of(BigInt(SAMPLE_RATE)), []);
    let state = new Tensor("float32", new Float32Array(256), [2, 1, 128]);
    let first = -1;
    let last = 0;
    let speechEvidence = 0;
    const windows = [];

    function keepWindow() {
        // A few weakly voiced frames can be a breath or a microphone bump.
        if (speechEvidence >= MIN_SPEECH_EVIDENCE) {
            windows.push(audio.subarray(Math.max(0, first - PADDING), last + PADDING));
        }
        first = -1;
        speechEvidence = 0;
    }

    for (let start = 0; start < audio.length; start += FRAME) {
        if (first >= 0 && start - last >= silenceGap) keepWindow();

        const end = Math.min(start + FRAME, audio.length);
        // Silero expects the final 64 samples from the previous frame.
        input.copyWithin(0, FRAME);
        input.fill(0, CONTEXT);
        input.set(audio.subarray(start, end), CONTEXT);
        const prediction = await detector.run({
            input: new Tensor("float32", input, [1, input.length]),
            state,
            sr: rate
        });
        state = prediction.stateN;
        const probability = prediction.output.data[0];
        if (probability >= (first < 0 ? SPEECH_START : SPEECH_CONTINUES)) {
            if (first < 0) first = start;
            last = end;
            speechEvidence += probability;
        }
    }

    if (first >= 0) keepWindow();
    return windows;
}
