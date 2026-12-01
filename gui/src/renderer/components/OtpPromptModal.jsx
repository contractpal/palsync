import React, { useState } from "react";
import OtpCodeInput from "./OtpCodeInput.jsx";

// The one global "enter your one-time code" prompt. The main process raises it from anywhere —
// before an agent starts, when a ribbon/tunnel/debug call finds the session expired, from the
// keepalive, or from Manage clouds — and dedupes concurrent askers for the same account, so there
// is never more than one prompt per account. Deliberately NOT dismissable by clicking the
// backdrop: cancelling makes whatever asked (often an agent start) fail.
export default function OtpPromptModal({ prompt, onDone }) {
    const [code, setCode] = useState("");
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);

    async function submit() {
        if (busy || code.length < 4) return;
        setBusy(true);
        setError(null);
        try {
            const r = await window.palsyncGui.otp.submit(prompt.id, code);
            if (r.ok || r.closed) {
                if (!r.ok) window.alert(r.error);   // closed after too many wrong codes: tell them why
                onDone();
                return;
            }
            setError(r.error);
            setCode("");
        } catch (e) {
            setError(e && e.message ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    }

    async function cancel() {
        await window.palsyncGui.otp.cancel(prompt.id);
        onDone();
    }

    return (
        <div className="modal-backdrop" style={{ zIndex: 2000 }}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <h3>One-time code needed</h3>
                <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                    Enter the current code from your authenticator app for <b>{prompt.username}</b> on <b>{prompt.cloudUrl}</b>.
                </p>
                {prompt.reason && <p style={{ margin: 0, fontSize: 12, color: "var(--text-faint)" }}>{prompt.reason}</p>}
                <div className="wizard-field">
                    <label>Code</label>
                    <OtpCodeInput value={code} onChange={setCode} onEnter={submit} autoFocus disabled={busy} />
                </div>
                {error && <p className="wizard-error">{error}</p>}
                <p style={{ margin: 0, fontSize: 11, color: "var(--text-faint)" }}>
                    Every wrong code counts toward an account lockout, so the prompt stops after two tries.
                </p>
                <div className="modal-actions">
                    <button className="btn" onClick={cancel} disabled={busy}>Cancel</button>
                    <button className="btn btn-primary" onClick={submit} disabled={busy || code.length < 4}>
                        {busy ? "Checking…" : "Sign in"}
                    </button>
                </div>
            </div>
        </div>
    );
}
