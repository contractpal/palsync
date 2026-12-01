import React from "react";

// Digits-only one-time-code field. Strips anything else as you type (so a pasted "123 456" works),
// and calls onEnter when a full-length code is entered and Enter is pressed.
export default function OtpCodeInput({ value, onChange, onEnter, autoFocus, disabled }) {
    return (
        <input
            className="otp-code-input"
            value={value}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={10}
            placeholder="123456"
            autoFocus={autoFocus}
            disabled={disabled}
            onChange={e => onChange(e.target.value.replace(/\D/g, ""))}
            onKeyDown={e => { if (e.key === "Enter" && value.length >= 4 && onEnter) onEnter(); }}
        />
    );
}
