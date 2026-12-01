import React, { useEffect, useState } from "react";

// Manage clouds: a plain list of cloud names. Click one to see and edit its properties — name, whether
// it requires a one-time code (OTP), its test accounts — or to delete it. Hardcoded defaults
// (Cloudpiston, Nimblewire) are listed too; renaming and deleting work uniformly across all clouds.
// An entry can be bound to a username, so the same URL can be listed once per account (e.g. your own
// login and a test login); its OTP setting then belongs to that account.
export default function ManageCloudsModal({ onClose }) {
    const [clouds, setClouds] = useState([]);
    const [view, setView] = useState("list");          // "list" | "detail" | "add"
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);

    // Detail view: the cloud being edited and its draft values (applied by Save).
    const [cloud, setCloud] = useState(null);
    const [draftName, setDraftName] = useState("");
    const [draftOtp, setDraftOtp] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);

    // Test accounts: extra logins for "test login with <alias>". The password is typed here, goes
    // straight to the OS keychain via the main process, and is never read back into this window.
    // They save immediately (separate keychain items), independent of the Save button.
    const [accounts, setAccounts] = useState([]);
    // Saved sign-in accounts on the URL, each with its own OTP flag (a plain entry's detail view).
    const [savedAccounts, setSavedAccounts] = useState([]);
    // "Add account" popup over the detail view: just a username + whether it needs a one-time code.
    const [showAddAccount, setShowAddAccount] = useState(false);
    const [aaUser, setAaUser] = useState("");
    const [aaOtp, setAaOtp] = useState(false);
    const [acctAlias, setAcctAlias] = useState("");
    const [acctUser, setAcctUser] = useState("");
    const [acctPass, setAcctPass] = useState("");

    // Add view
    const [newUrl, setNewUrl] = useState("");
    const [newName, setNewName] = useState("");
    const [newUser, setNewUser] = useState("");

    const refresh = () => window.palsyncGui.cloud.listClouds().then(setClouds);
    useEffect(() => { refresh(); }, []);

    async function openCloud(c) {
        setError(null);
        setCloud(c);
        setDraftName(c.name);
        setDraftOtp(!!c.otp);
        setConfirmDelete(false);
        setAcctAlias(""); setAcctUser(""); setAcctPass("");
        const r = await window.palsyncGui.cloud.listTestAccounts(c.url);
        setAccounts(r && r.accounts ? r.accounts : []);
        if (r && r.error) setError(r.error);
        setSavedAccounts(c.username ? [] : await window.palsyncGui.cloud.accountsOtp(c.url));
        setView("detail");
    }

    function backToList() {
        setView("list");
        setCloud(null);
        setError(null);
        setAcctPass("");
    }

    async function reloadAccounts() {
        const r = await window.palsyncGui.cloud.listTestAccounts(cloud.url);
        setAccounts(r && r.accounts ? r.accounts : []);
    }

    async function addAccount() {
        setError(null);
        const r = await window.palsyncGui.cloud.saveTestAccount(cloud.url, acctAlias, acctUser.trim(), acctPass);
        if (r.error) { setError(r.error); return; }
        setAcctAlias(""); setAcctUser(""); setAcctPass("");
        await reloadAccounts();
    }

    async function removeAccount(alias) {
        setError(null);
        const r = await window.palsyncGui.cloud.deleteTestAccount(cloud.url, alias);
        if (r.error) { setError(r.error); return; }
        await reloadAccounts();
    }

    // A saved account's OTP flag saves immediately (it belongs to the account, not to this entry's Save).
    async function toggleAccountOtp(username, on) {
        setError(null);
        const r = await window.palsyncGui.cloud.setOtp(cloud.url, username, on);
        if (r && r.error) setError(r.error);
        setSavedAccounts(await window.palsyncGui.cloud.accountsOtp(cloud.url));
    }

    function openAddAccount() {
        setAaUser(""); setAaOtp(false); setError(null);
        setShowAddAccount(true);
    }

    async function submitAddAccount() {
        if (!aaUser.trim()) return;
        setError(null);
        const r = await window.palsyncGui.cloud.addAccount(cloud.url, cloud.name + " (" + aaUser.trim() + ")", aaUser.trim(), aaOtp);
        if (r && r.error) { setError(r.error); return; }
        setShowAddAccount(false);
        setSavedAccounts(await window.palsyncGui.cloud.accountsOtp(cloud.url));
        await refresh();
    }

    const dirty = !!cloud && (draftName.trim() !== cloud.name || (!!cloud.username && draftOtp !== !!cloud.otp));

    async function save() {
        setError(null);
        setBusy(true);
        try {
            const name = draftName.trim();
            if (name && name !== cloud.name) {
                const r = await window.palsyncGui.cloud.renameCloud(cloud.key, name);
                if (r && r.error) { setError(r.error); return; }
            }
            if (cloud.username && draftOtp !== !!cloud.otp) {
                const r = await window.palsyncGui.cloud.setOtp(cloud.url, cloud.username, draftOtp);
                if (r && r.error) { setError(r.error); return; }
            }
            await refresh();
            backToList();
        } finally {
            setBusy(false);
        }
    }

    async function deleteCloud() {
        setError(null);
        const r = await window.palsyncGui.cloud.deleteCloud(cloud.key);
        if (r && r.error) { setError(r.error); return; }
        await refresh();
        backToList();
    }

    async function addCloud() {
        const url = newUrl.trim();
        if (!url) return;
        setError(null);
        const r = await window.palsyncGui.cloud.addCloud(url, newName.trim(), newUser.trim());
        if (r && r.error) { setError(r.error); return; }
        setNewUrl(""); setNewName(""); setNewUser("");
        await refresh();
        setView("list");
    }

    const title = view === "detail" && cloud ? cloud.name : view === "add" ? "Add cloud" : "Manage clouds";
    const canAddAccount = acctAlias.trim() && acctUser.trim() && acctPass;

    return (
        <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && view === "list") onClose(); }}>
            <div className="modal wide" style={{ overflowX: "hidden" }} onClick={e => e.stopPropagation()}>
                {view !== "list" && (
                    <button className="wizard-back" onClick={view === "add" ? () => { setView("list"); setError(null); } : backToList}>← All clouds</button>
                )}
                <h3>{title}</h3>
                {error && <p className="wizard-error">{error}</p>}

                {view === "list" && (
                    <>
                        <div className="wizard-list">
                            {clouds.map(c => (
                                <button key={c.key} onClick={() => openCloud(c)}>
                                    <div className="ws-card-name">{c.name}</div>
                                    <div className="ws-card-path" style={{ cursor: "pointer" }}>{c.url}{c.username ? " — " + c.username : ""}</div>
                                </button>
                            ))}
                            {!clouds.length && <p className="empty-state">No clouds yet.</p>}
                        </div>
                        <div className="modal-actions">
                            <button className="btn" onClick={onClose}>Close</button>
                            <button className="btn btn-primary" onClick={() => { setError(null); setView("add"); }}>＋ Add Cloud</button>
                        </div>
                    </>
                )}

                {view === "add" && (
                    <>
                        <div className="wizard-field">
                            <label>Cloud URL</label>
                            <input autoFocus value={newUrl} onChange={e => setNewUrl(e.target.value)} placeholder="https://secure.example.com"
                                onKeyDown={e => { if (e.key === "Enter") addCloud(); }} />
                        </div>
                        <div className="wizard-field">
                            <label>Username (optional — add the same URL again with a different username for a second account)</label>
                            <input value={newUser} onChange={e => setNewUser(e.target.value)} autoComplete="off"
                                onKeyDown={e => { if (e.key === "Enter") addCloud(); }} />
                        </div>
                        <div className="wizard-field">
                            <label>Display name (optional — defaults to the URL's hostname)</label>
                            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Test VM 1"
                                onKeyDown={e => { if (e.key === "Enter") addCloud(); }} />
                        </div>
                        <div className="modal-actions">
                            <button className="btn" onClick={() => { setView("list"); setError(null); }}>Cancel</button>
                            <button className="btn btn-primary" onClick={addCloud} disabled={!newUrl.trim()}>Add</button>
                        </div>
                    </>
                )}

                {view === "detail" && cloud && !confirmDelete && (
                    <>
                        <div className="wizard-field">
                            <label>Name</label>
                            <input value={draftName} onChange={e => setDraftName(e.target.value)}
                                onKeyDown={e => { if (e.key === "Enter" && dirty && draftName.trim()) save(); }} />
                        </div>
                        <div className="wizard-field">
                            <label>URL</label>
                            <div className="ws-card-path" style={{ cursor: "default" }}>{cloud.url}</div>
                        </div>
                        {cloud.username && (
                            <div className="wizard-field">
                                <label>Account</label>
                                <div className="ws-card-path" style={{ cursor: "default" }}>{cloud.username}</div>
                            </div>
                        )}
                        {cloud.username ? (
                            <label className="otp-toggle">
                                <input type="checkbox" checked={draftOtp} onChange={e => setDraftOtp(e.target.checked)} />
                                <span>This account requires a one-time code (OTP) to sign in</span>
                            </label>
                        ) : (
                            <div className="wizard-field">
                                <label>Accounts signed in on this URL — one-time codes (OTP) are set per account</label>
                                <div className="wizard-list" style={{ maxHeight: 130 }}>
                                    {savedAccounts.map(a => (
                                        <div key={a.username} className="ws-card" style={{ cursor: "default", flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                                            <div className="ws-card-name" style={{ paddingRight: 0, minWidth: 0 }}>{a.username}</div>
                                            <label className="otp-toggle" style={{ margin: 0, flexShrink: 0 }}>
                                                <input type="checkbox" checked={a.otp} onChange={e => toggleAccountOtp(a.username, e.target.checked)} />
                                                <span>Requires OTP</span>
                                            </label>
                                        </div>
                                    ))}
                                    {!savedAccounts.length && <p className="empty-state">No accounts yet — add one, or log in once from a wizard.</p>}
                                </div>
                                <div><button className="btn" onClick={openAddAccount}>＋ Add account…</button></div>
                            </div>
                        )}

                        <div className="wizard-field">
                            <label>Test accounts — "test login with &lt;alias&gt;" signs in as one; the agent only ever sees the alias</label>
                            <div className="wizard-list" style={{ maxHeight: 130 }}>
                                {accounts.map(a => (
                                    <div key={a.alias} className="ws-card" style={{ cursor: "default", flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div className="ws-card-name">{a.alias}</div>
                                            <div className="ws-card-path" style={{ cursor: "default" }}>{a.username}</div>
                                        </div>
                                        <button className="btn" onClick={() => removeAccount(a.alias)}>Remove</button>
                                    </div>
                                ))}
                                {!accounts.length && <p className="empty-state">None yet.</p>}
                            </div>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", gap: 6, alignItems: "end" }}>
                            <div className="wizard-field"><label>Alias</label>
                                <input value={acctAlias} onChange={e => setAcctAlias(e.target.value)} placeholder="Bob" /></div>
                            <div className="wizard-field"><label>Username</label>
                                <input value={acctUser} onChange={e => setAcctUser(e.target.value)} autoComplete="off" /></div>
                            <div className="wizard-field"><label>Password</label>
                                <input type="password" value={acctPass} onChange={e => setAcctPass(e.target.value)} autoComplete="new-password"
                                    onKeyDown={e => { if (e.key === "Enter" && canAddAccount) addAccount(); }} /></div>
                            <button className="btn" onClick={addAccount} disabled={!canAddAccount}>Add test account</button>
                        </div>

                        <div className="modal-actions" style={{ justifyContent: "space-between" }}>
                            <button className="btn" onClick={() => setConfirmDelete(true)}>Delete cloud…</button>
                            <div style={{ display: "flex", gap: 8 }}>
                                <button className="btn" onClick={backToList}>Cancel</button>
                                <button className="btn btn-primary" onClick={save} disabled={busy || !dirty || !draftName.trim()}>Save</button>
                            </div>
                        </div>
                    </>
                )}

                {showAddAccount && cloud && (
                    <div className="modal-backdrop" style={{ zIndex: 1500 }} onMouseDown={e => { if (e.target === e.currentTarget) setShowAddAccount(false); }}>
                        <div className="modal" onClick={e => e.stopPropagation()}>
                            <h3>Add account</h3>
                            <p style={{ margin: 0, fontSize: 12, color: "var(--text-faint)" }}>on {cloud.name} — {cloud.url}</p>
                            <div className="wizard-field">
                                <label>Username</label>
                                <input autoFocus value={aaUser} onChange={e => setAaUser(e.target.value)} autoComplete="off"
                                    onKeyDown={e => { if (e.key === "Enter") submitAddAccount(); }} />
                            </div>
                            <label className="otp-toggle">
                                <input type="checkbox" checked={aaOtp} onChange={e => setAaOtp(e.target.checked)} />
                                <span>This account requires a one-time code (OTP)</span>
                            </label>
                            <p style={{ margin: 0, fontSize: 11, color: "var(--text-faint)" }}>
                                The password is asked for the first time you sign in with this account.
                            </p>
                            <div className="modal-actions">
                                <button className="btn" onClick={() => setShowAddAccount(false)}>Cancel</button>
                                <button className="btn btn-primary" onClick={submitAddAccount} disabled={!aaUser.trim()}>Add</button>
                            </div>
                        </div>
                    </div>
                )}

                {view === "detail" && cloud && confirmDelete && (
                    <>
                        <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                            {cloud.username
                                ? <>Remove <b>{cloud.name}</b> and the saved login for <b>{cloud.username}</b> on {cloud.url}? Other
                                    accounts on this URL are not touched. This can't be undone — you'll need to log in again.</>
                                : <>Remove <b>{cloud.name}</b> ({cloud.url}) and delete the saved logins stored for it, including its
                                    test accounts (accounts that have their own entry on this URL are kept)? This can't be undone —
                                    you'll need to log in again next time you use this cloud.</>}
                        </p>
                        <div className="modal-actions">
                            <button className="btn" onClick={() => setConfirmDelete(false)}>Cancel</button>
                            <button className="btn btn-primary" onClick={deleteCloud}>Delete</button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
