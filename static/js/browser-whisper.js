class BrowserWhisper {
    constructor(url) {
        this.url = url;
        this.worker = null;
    }

    request(message, {timeout, transfer = [], onProgress = () => {}, onPartial = () => {}}) {
        this.worker ??= new Worker(this.url, {type: "module"});
        const worker = this.worker;

        // The recorder waits for each request before sending the next chunk.
        return new Promise((resolve, reject) => {
            const cleanup = () => {
                clearTimeout(timer);
                worker.removeEventListener("message", receive);
                worker.removeEventListener("error", fail);
            };
            const fail = () => {
                cleanup();
                worker.terminate();
                this.worker = null;
                reject(new Error("The speech model could not run. Check your internet connection and try again."));
            };
            const receive = ({data}) => {
                if (data.type === "progress") {
                    onProgress(data);
                    return;
                }
                if (data.type === "partial") {
                    onPartial(data.text);
                    return;
                }
                if (data.type === "error") {
                    console.error("Whisper:", data.message);
                    fail();
                    return;
                }
                cleanup();
                resolve(data);
            };
            const timer = setTimeout(fail, timeout);
            worker.addEventListener("message", receive);
            worker.addEventListener("error", fail);
            try {
                worker.postMessage(message, transfer);
            } catch {
                fail();
            }
        });
    }

    load(mode, onProgress) {
        return this.request({type: "load", mode}, {timeout: 300000, onProgress});
    }

    reset() {
        this.worker?.terminate();
        this.worker = null;
    }

    transcribe(audio, final = false, onPartial) {
        return this.request(
            {type: "transcribe", audio, final},
            {timeout: final ? 180000 : 90000, transfer: [audio.buffer], onPartial}
        );
    }
}
