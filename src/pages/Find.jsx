import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';

export default function Find() {
  const [byEmail, setByEmail] = useState(null);
  const [data, setData] = useState({});
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api('/find').then((r) => setByEmail(r.by_email), (e) => setError(e.message));
  useEffect(() => { load(); }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(''); setResult(null);
    try { setResult(await api('/find', { body: data })); } catch (err) { setError(err.message); }
    setBusy(false);
  }
  const field = (key, label, type) => (
    <label>{label}
      <input type={type} required value={data[key] ?? ''} onChange={(e) => { setData({ ...data, [key]: e.target.value }); setResult(null); }} />
    </label>
  );

  return (
    <div className="narrow">
      <form className="card" onSubmit={submit}>
        <h1>Find my <span className="accent">application</span></h1>
        <p className="muted">{byEmail
          ? 'Enter the email you registered with. We will send your private link to it.'
          : 'Enter the same email, date of birth and mobile number you used on the registration form.'}</p>
        {field('email', 'Email address', 'email')}
        {byEmail === false && <>{field('dob', 'Date of birth', 'date')}{field('phone', 'Mobile number', 'tel')}</>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="block" disabled={busy || byEmail === null}>{busy ? 'Searching…' : byEmail ? 'Email me the link' : 'Find application'}</button>
      </form>
      {result?.sent && <p className="card">If an application exists for that email, the link is on its way. Check your inbox and spam folder.</p>}
      {result?.matches && (result.matches.length === 0
        ? <p className="card">No application matches those details. Check them, or <Link to="/register">register</Link>.</p>
        : result.matches.map((m) => (
          <div key={m.id} className="card">
            <p><strong>{m.roll_number ?? m.reference}</strong> · {m.status.replace('_', ' ')}</p>
            <Link className="button" to={`/application/${m.id}#key=${m.access_token}`}>Open application</Link>
          </div>
        )))}
    </div>
  );
}
