import React, { useState } from "react";
import OtpCodeInput from "./OtpCodeInput.jsx";

// Shared by the Create-pal and Open-from-cloud wizards (their login steps were duplicated, and this
// keeps the OTP additions in one place).

// Added to the username/password form: a checkbox for the ACCOUNT's OTP setting (pre-ticked when the
// account's entry is already flagged; ticking it saves the flag), plus the code field once ticked.
// It has to be declared: palsync can't tell OTP from a bad password on a failed login, and a
// code-less attempt counts toward lockout.
export function OtpToggleFields({ checked, onChecked, code, onCode, onEnter }) {
    return (
        <>
            <label className="otp-toggle">
                <input type="checkbox" checked={checked} onChange={e => onChecked(e.target.checked)} />
                <span>This account requires a one-time code (OTP)</span>
            </label>
            {checked && (
                <div className="wizard-field">
                    <label>One-time code</label>
                    <OtpCodeInput value={code} onChange={onCode} onEnter={onEnter} />
                </div>
            )}
        </>
    );
}

// "Enter your code" step for an OTP account whose password is already saved (auto-login found the
// account but there's no live session). onSuccess() continues the wizard; onBack() returns to the
// cloud list.
export function OtpCachedStep({ cloudUrl, username, onSuccess, onBack, onClose }) {
    const [code, setCode] = useState("");
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);

    async function submit() {
        if (busy || code.length < 4) return;
        setBusy(true);
        setError(null);
        try {
            const r = await window.palsyncGui.cloud.otpLogin(cloudUrl, username, code);
            if (r.error) { setError(r.error); setCode(""); return; }
            await onSuccess();
        } catch (e) {
            setError(e && e.message ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    }

    return (
        <>
            <button className="wizard-back" onClick={onBack}>← Choose a different cloud</button>
            <h3>One-time code for {username}</h3>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                Your saved sign-in on {cloudUrl} needs a code from your authenticator app.
            </p>
            <div className="wizard-field">
                <label>Code</label>
                <OtpCodeInput value={code} onChange={setCode} onEnter={submit} autoFocus />
            </div>
            {error && <p className="wizard-error">{error}</p>}
            <div className="modal-actions">
                <button className="btn" onClick={onClose}>Cancel</button>
                <button className="btn btn-primary" onClick={submit} disabled={busy || code.length < 4}>
                    {busy ? "Checking…" : "Sign in"}
                </button>
            </div>
        </>
    );
}
