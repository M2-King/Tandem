import { useState } from 'react';
import { X, Loader2, Trash2 } from 'lucide-react';
import Dialog from './Dialog.jsx';
import { connectionName, httpError, ordsUrl } from '../sql/oracle.js';

// Connect to an Oracle database (Oracle Cloud's Always Free Autonomous
// Database, or any Oracle with ORDS REST-Enabled SQL). The app tries the
// connection, then keeps it on this device, the password encrypted; the page
// never gets the password back.
export default function OracleDialog({ sql, editing, onClose, onConnected }) {
  const [address, setAddress] = useState(editing?.url || '');
  const [user, setUser] = useState(editing?.user || '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const name = user.trim();
    let url;
    try {
      if (!name) throw new Error('Enter the database user (ADMIN, or the user you made).');
      url = ordsUrl(address, name);
      if (!password && !editing) throw new Error('Enter the password.');
    } catch (err) {
      setError(err.message);
      return;
    }
    // Oracle user names are upper case unless quoted.
    const userName = /^".*"$/.test(name) ? name.slice(1, -1) : name.toUpperCase();
    setBusy(true);
    try {
      const answer = await sql.saveConnection({
        id: editing?.id,
        name: connectionName(url, userName),
        url,
        user: userName,
        password: password || undefined,
      });
      if (!answer.ok) {
        setError(answer.error || httpError(answer.status, answer.text, url));
        setBusy(false);
        return;
      }
      onConnected(answer.connection, { remembered: answer.remembered !== false });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await sql.removeConnection(editing.id);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog title="Connect to Oracle" onClose={onClose} className="dialog-ai dialog-oracle">
      <form onSubmit={submit} className="oracle-form">
        <div className="ai-settings-head">
          <h2 className="dialog-title">{editing ? 'Oracle connection' : 'Connect to Oracle'}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <p className="dialog-text">
          A real Oracle database for the SQL workspace, such as Oracle Cloud’s free Autonomous Database. Paste its address from Database Actions (it has
          /ords/ in it).
        </p>
        <label className="field">
          <span className="field-label">Address (ORDS)</span>
          <input
            className="field-input mono"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="https://…adb.<region>.oraclecloudapps.com/ords/"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            data-autofocus
            aria-label="Address (ORDS)"
          />
        </label>
        <label className="field">
          <span className="field-label">User</span>
          <input
            className="field-input mono"
            value={user}
            onChange={(e) => setUser(e.target.value)}
            placeholder="ADMIN"
            spellCheck={false}
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="username"
            aria-label="User"
          />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input
            className="field-input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={editing ? 'Kept on this device: leave empty to keep it' : ''}
            autoComplete="current-password"
            aria-label="Password"
          />
        </label>
        <p className="field-hint">
          The password is kept encrypted on this device, and only the app sends it, to this address. Each Run is one Oracle session: committed when every
          statement succeeds.
        </p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {editing && (
            <button type="button" className="btn btn-ghost oracle-remove" onClick={remove} disabled={busy}>
              <Trash2 size={14} aria-hidden="true" /> Remove
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <Loader2 size={14} className="spin" aria-hidden="true" />} {busy ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
