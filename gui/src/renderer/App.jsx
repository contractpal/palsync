import React, { useEffect, useState } from "react";
import LauncherView from "./components/LauncherView.jsx";
import WorkspaceView from "./components/WorkspaceView.jsx";
import DependencyCheckModal from "./components/DependencyCheckModal.jsx";
import AboutModal from "./components/AboutModal.jsx";
import SettingsModal from "./components/SettingsModal.jsx";
import BrowsersSettingsModal from "./components/BrowsersSettingsModal.jsx";
import OtpPromptModal from "./components/OtpPromptModal.jsx";
import ClipboardButton from "./components/ClipboardButton.jsx";
import ValidationToggle from "./components/ValidationToggle.jsx";

export default function App() {
    const [workspace, setWorkspace] = useState(null);
    const [workspacePath, setWorkspacePath] = useState(null);
    const [activePal, setActivePal] = useState(null);
    const [showLeaveWarning, setShowLeaveWarning] = useState(false);
    const [showDepsCheck, setShowDepsCheck] = useState(false);
    const [showAbout, setShowAbout] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [showBrowsers, setShowBrowsers] = useState(false);

    // One-time-code prompt, raised by the main process (agent start, expired session, keepalive,
    // Manage clouds). One account at a time; the main process dedupes asks for the same account.
    const [otpPrompts, setOtpPrompts] = useState([]);
    useEffect(() => {
        const offPrompt = window.palsyncGui.otp.onPrompt(p => setOtpPrompts(prev => prev.some(x => x.id === p.id) ? prev : [...prev, p]));
        const offClose = window.palsyncGui.otp.onClose(({ id }) => setOtpPrompts(prev => prev.filter(x => x.id !== id)));
        return () => { offPrompt(); offClose(); };
    }, []);

    useEffect(() => {
        return window.palsyncGui.onOpenDependencyCheck(() => setShowDepsCheck(true));
    }, []);

    useEffect(() => {
        return window.palsyncGui.onOpenAbout(() => setShowAbout(true));
    }, []);

    useEffect(() => {
        return window.palsyncGui.onOpenSettings(() => setShowSettings(true));
    }, []);

    useEffect(() => {
        return window.palsyncGui.onOpenBrowsers(() => setShowBrowsers(true));
    }, []);

    function onWorkspaceOpened(result) {
        if (!result || result.error) return;
        setWorkspace(result.workspace);
        setWorkspacePath(result.filePath);
    }

    async function leaveWorkspace() {
        if (await window.palsyncGui.anyConsolesRunning()) {
            setShowLeaveWarning(true);
            return;
        }
        setWorkspace(null);
        setActivePal(null);
    }

    async function confirmLeave() {
        await window.palsyncGui.killAllConsoles();
        setShowLeaveWarning(false);
        setWorkspace(null);
        setActivePal(null);
    }

    return (
        <div className="app">
            <div className="titlebar">
                <span className="app-name">
                    {workspace ? <b>{workspace.name}</b> : "No workspace open"}
                </span>
                {workspace && (
                    <div style={{ display: "flex", gap: 8 }}>
                        <ValidationToggle pal={activePal} />
                        <ClipboardButton pal={activePal} />
                        <button className="btn" onClick={leaveWorkspace}>
                            ← Workspaces
                        </button>
                    </div>
                )}
            </div>

            {!workspace && <LauncherView onOpened={onWorkspaceOpened} />}
            {workspace && (
                <WorkspaceView
                    workspace={workspace}
                    workspacePath={workspacePath}
                    onWorkspaceChange={setWorkspace}
                    onActivePalChange={setActivePal}
                />
            )}

            {showLeaveWarning && (
                <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setShowLeaveWarning(false); }}>
                    <div className="modal" onClick={e => e.stopPropagation()}>
                        <h3>You have agents running</h3>
                        <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                            Going back to Workspaces will stop every running agent in this
                            workspace. Anything in progress will be interrupted.
                        </p>
                        <div className="modal-actions">
                            <button className="btn" onClick={() => setShowLeaveWarning(false)}>Cancel</button>
                            <button className="btn btn-primary" onClick={confirmLeave}>Stop and Leave</button>
                        </div>
                    </div>
                </div>
            )}

            {showDepsCheck && <DependencyCheckModal onClose={() => setShowDepsCheck(false)} />}
            {showAbout && <AboutModal onClose={() => setShowAbout(false)} />}
            {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
            {showBrowsers && <BrowsersSettingsModal onClose={() => setShowBrowsers(false)} />}
            {otpPrompts.length > 0 && (
                <OtpPromptModal key={otpPrompts[0].id} prompt={otpPrompts[0]}
                    onDone={() => setOtpPrompts(prev => prev.filter(x => x.id !== otpPrompts[0].id))} />
            )}
        </div>
    );
}
