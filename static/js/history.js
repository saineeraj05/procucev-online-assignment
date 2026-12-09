const historyList = document.getElementById("historyList");
const historyMessage = document.getElementById("historyMessage");
const historyRefresh = document.getElementById("historyRefresh");
const transcriptDate = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
});
let historyRequest = 0;

function setHistoryMessage(message) {
    historyMessage.textContent = message;
}

async function requestHistory(path = "", options = {}) {
    const headers = options.body ? {"Content-Type": "application/json"} : {};
    const response = await fetch("/api/transcripts" + path, {...options, headers});
    if (response.status === 204) return null;

    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
        throw new Error(data?.error || "History is unavailable. Please try again.");
    }
    return data;
}

function createHistoryItem(item) {
    const row = document.createElement("li");
    const date = document.createElement("time");
    date.dateTime = item.created_at;
    date.textContent = transcriptDate.format(new Date(item.created_at));

    const text = document.createElement("textarea");
    text.value = item.text;
    text.readOnly = true;
    text.rows = 2;
    text.maxLength = 10000;
    text.setAttribute("aria-label", "Transcript from " + date.textContent);

    const controls = document.createElement("div");
    controls.className = "history-actions";
    const edit = document.createElement("button");
    edit.className = "btn secondary";
    edit.textContent = "Edit";
    const cancel = document.createElement("button");
    cancel.className = "btn secondary";
    cancel.textContent = "Cancel";
    cancel.hidden = true;
    const remove = document.createElement("button");
    remove.className = "btn danger";
    remove.textContent = "Delete";

    function stopEditing() {
        text.readOnly = true;
        edit.textContent = "Edit";
        cancel.hidden = true;
        remove.disabled = false;
    }

    edit.addEventListener("click", async () => {
        if (text.readOnly) {
            text.readOnly = false;
            edit.textContent = "Save changes";
            cancel.hidden = false;
            remove.disabled = true;
            text.focus();
            return;
        }

        edit.disabled = true;
        cancel.disabled = true;
        text.readOnly = true;
        try {
            const saved = await requestHistory("/" + item.id, {
                method: "PATCH",
                body: JSON.stringify({text: text.value})
            });
            item.text = saved.text;
            text.value = saved.text;
            stopEditing();
            setHistoryMessage("Transcript updated.");
        } catch (error) {
            text.readOnly = false;
            setHistoryMessage(error.message);
        } finally {
            edit.disabled = false;
            cancel.disabled = false;
        }
    });

    cancel.addEventListener("click", () => {
        text.value = item.text;
        stopEditing();
        edit.focus();
    });

    remove.addEventListener("click", async () => {
        if (!window.confirm("Delete this transcript?")) return;
        remove.disabled = true;
        edit.disabled = true;
        try {
            await requestHistory("/" + item.id, {method: "DELETE"});
            document.dispatchEvent(new CustomEvent("transcript-deleted", {detail: item.id}));
            setHistoryMessage("Transcript deleted.");
            await refreshHistory();
        } catch (error) {
            setHistoryMessage(error.message);
            remove.disabled = false;
            edit.disabled = false;
        }
    });

    controls.append(edit, cancel, remove);
    row.append(date, text, controls);
    return row;
}

async function refreshHistory() {
    const requestId = ++historyRequest;
    historyRefresh.disabled = true;
    try {
        const items = await requestHistory();
        if (requestId !== historyRequest) return;
        if (items.length) {
            historyList.replaceChildren(...items.map(createHistoryItem));
        } else {
            const empty = document.createElement("li");
            empty.textContent = "Saved transcripts will appear here.";
            historyList.replaceChildren(empty);
        }
    } catch (error) {
        if (requestId === historyRequest) setHistoryMessage(error.message);
    } finally {
        if (requestId === historyRequest) historyRefresh.disabled = false;
    }
}

historyRefresh.addEventListener("click", () => {
    setHistoryMessage("");
    refreshHistory();
});
refreshHistory();
