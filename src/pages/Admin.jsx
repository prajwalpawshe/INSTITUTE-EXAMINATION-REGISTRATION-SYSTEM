import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { api, download, rupees } from '../api.js';

// A wrong or missing setting must not take down the whole site.
let supabase = null;
let setupError = '';
if (import.meta.env.VITE_SUPABASE_URL) {
  try {
    supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);
  } catch (e) {
    setupError = `Admin sign-in is not set up correctly: ${e.message}`;
  }
}

const TABS = ['Overview', 'Candidates', 'Payments', 'Slots', 'Questions', 'Settings', 'Attendance', 'Audit'];

export default function Admin() {
  const [token, setToken] = useState(sessionStorage.getItem('admin') || '');
  const [tab, setTab] = useState('Overview');
  const [over, setOver] = useState(null);
  const [message, setMessage] = useState('');

  const call = useCallback(async (path, opts = {}) => {
    // Ask Supabase each time: it renews the sign-in token before it expires.
    const fresh = supabase ? (await supabase.auth.getSession()).data.session?.access_token : null;
    return api('/admin' + path, { ...opts, headers: { authorization: `Bearer ${fresh ?? token}` } });
  }, [token]);
  const signOut = () => { supabase?.auth.signOut(); sessionStorage.removeItem('admin'); setToken(''); setOver(null); };
  const refresh = useCallback(async () => {
    try { setOver(await call('/overview')); }
    catch (e) { setMessage(e.message); if (e.status === 401) signOut(); }
  }, [call]);
  useEffect(() => { if (token) refresh(); }, [token, refresh]);

  // Runs an action, shows the outcome, reloads the data.
  const act = async (fn, done = 'Saved.') => {
    setMessage('');
    try { const r = await fn(); setMessage(typeof done === 'function' ? done(r) : done); await refresh(); return true; }
    catch (e) { setMessage(e.message); return false; }
  };

  if (!token) return <Login onToken={(t) => { sessionStorage.setItem('admin', t); setMessage(''); setToken(t); }} note={message} />;
  if (!over) return <p>{message || 'Loading…'}</p>;
  const props = { over, call, act };
  const View = { Overview, Candidates, Payments, Slots, Questions, Settings, Attendance, Audit }[tab];
  return (
    <>
      <h1>Admin <span className="accent">dashboard</span></h1>
      <nav className="tabs">{TABS.map((t) => <button key={t} className={t === tab ? 'tab active' : 'tab'} onClick={() => { setTab(t); setMessage(''); }}>{t}</button>)}
        <button className="tab signout" onClick={signOut}>Sign out</button></nav>
      {message && <div className="toast" role="status"><span>{message}</span><button type="button" className="ghost" onClick={() => setMessage('')} aria-label="Dismiss">✕</button></div>}
      <View {...props} />
    </>
  );
}

function Login({ onToken, note }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    if (setupError) return setError(setupError);
    if (!supabase) return onToken(password);
    const { data, error: err } = await supabase.auth.signInWithPassword({ email, password });
    if (err) setError(err.message); else onToken(data.session.access_token);
  }
  return (
    <form onSubmit={submit} className="card login">
      <h1>Admin <span className="accent">sign in</span></h1>
      <p className="muted">Authorised institute staff only.</p>
      {supabase && <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>}
      <label>Password<input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {(error || note) && <p className="error">{error || note}</p>}
      <button className="block">Sign in</button>
    </form>
  );
}

function Table({ rows, columns }) {
  return (
    <div className="scroll"><table>
      <thead><tr>{columns.map(([label]) => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.id ?? i}>{columns.map(([label, get]) => <td key={label}>{typeof get === 'function' ? get(r) : r[get]}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

const Badge = ({ status }) => {
  const tone = ['confirmed', 'paid', 'open'].includes(status) ? 'good' : ['pending_payment', 'processing', 'created', 'draft'].includes(status) ? 'warn' : 'bad';
  return <span className={`badge ${tone}`}>{status.replace('_', ' ')}</span>;
};

const slotName = (s) => `${s.exam_date} ${s.session} — ${s.venue}`;

function Overview({ over }) {
  return (
    <>
      <div className="facts">
        <div><span>Confirmed candidates</span><strong>{over.counts.confirmed ?? 0}</strong></div>
        <div><span>Fees collected</span><strong>{rupees(over.revenue_paise)}</strong></div>
        <div><span>Awaiting payment</span><strong>{(over.counts.pending_payment ?? 0) + (over.counts.processing ?? 0) + (over.counts.failed ?? 0)}</strong></div>
        <div className={over.unmatched ? 'alert' : ''}><span>Unmatched payments</span><strong>{over.unmatched}</strong></div>
      </div>
      <Table rows={over.slots} columns={[['Date', 'exam_date'], ['Session', 'session'], ['Capacity', 'capacity'], ['Confirmed', 'confirmed'],
        ['Held', (s) => s.taken - s.confirmed], ['Remaining', (s) => Math.max(s.capacity - s.taken, 0)], ['Present', 'present']]} />
    </>
  );
}

const AWAITING = ['pending_payment', 'processing', 'failed'];
const CANDIDATE_FIELDS = [['full_name', 'Full name'], ['dob', 'Date of birth', 'date'], ['gender', 'Gender', ['', 'Female', 'Male', 'Other'], false],
  ['email', 'Email', 'email'], ['phone', 'Mobile number'], ['alt_phone', 'Alternate contact', 'text', false], ['address', 'Address', 'textarea'],
  ['qualification', 'Highest qualification'], ['school', 'School / college'], ['passing_year', 'Passing year', 'number'], ['marks', 'Marks / percentage', 'number']];

function CandidatePanel({ person, over, call, act, close }) {
  const [paying, setPaying] = useState({ method: 'cash', note: '' });
  const save = async (d) => { if (await act(() => call(`/applications/${person.id}/update`, { body: d }))) close(); };
  async function markPaid(e) {
    e.preventDefault();
    if (!confirm(`Record ${rupees(person.fee_paise)} received from ${person.full_name}? A Roll Number will be issued.`)) return;
    if (await act(() => call(`/applications/${person.id}/mark-paid`, { body: paying }),
      (r) => (r.emailed ? 'Payment recorded and email sent.' : 'Payment recorded. The Roll Number has been issued.'))) close();
  }
  return (
    <Panel title={`${person.full_name} · ${person.roll_number ?? person.reference}`} close={close}>
      <div className="person">
        {person.photo ? <img className="id-photo" src={`data:image/jpeg;base64,${person.photo}`} alt="Candidate" /> : <p className="muted">No photo.</p>}
        {person.signature && <img className="sign" src={`data:image/jpeg;base64,${person.signature}`} alt="Signature" />}
        <p><Badge status={person.status} /><br />{person.exam_date ? `${person.exam_date} · ${person.session}` : 'No date chosen'}</p>
      </div>
      {AWAITING.includes(person.status) && (
        <form className="offline" onSubmit={markPaid}>
          <h3>Record a fee received ({rupees(person.fee_paise)})</h3>
          {person.slot_id ? (<>
            <label>Paid by<select value={paying.method} onChange={(e) => setPaying({ ...paying, method: e.target.value })}>
              <option value="cash">Cash</option><option value="upi">UPI</option><option value="bank">Bank transfer</option><option value="cheque">Cheque</option></select></label>
            <label>Receipt or transaction number<input required value={paying.note} onChange={(e) => setPaying({ ...paying, note: e.target.value })} /></label>
            <button>Confirm payment</button>
          </>) : <p className="muted">The candidate has to choose an exam date first.</p>}
        </form>
      )}
      <h3>Edit details</h3>
      <Editor initial={{ ...person, gender: person.gender ?? '', alt_phone: person.alt_phone ?? '' }} onSave={save} fields={CANDIDATE_FIELDS} />
    </Panel>
  );
}

function Candidates({ over, call, act }) {
  const [filter, setFilter] = useState({ q: '', slot: '', status: '' });
  const [rows, setRows] = useState([]);
  const [person, setPerson] = useState(null);
  const open = (r) => act(async () => setPerson(await call(`/applications/${r.id}`)), '');
  const query = new URLSearchParams(filter).toString();
  const load = useCallback(() => call(`/applications?${query}`).then(setRows, () => setRows([])), [call, query]);
  useEffect(() => { load(); }, [load, over]);
  const set = (k) => (e) => setFilter((f) => ({ ...f, [k]: e.target.value }));
  const post = (r, action, body, done) => act(() => call(`/applications/${r.id}/${action}`, { body }), done);
  const emailed = (r) => (r.emailed ? 'Done, email sent.'
    : over.email_enabled ? 'Saved, but the email failed. Check the provider.' : 'Saved. Email is not set up yet, so the candidate was not notified.');
  const exportCsv = (type) => act(async () => download(await call(`/export?type=${type}&${query}`, { blob: true }), `${type}.csv`), 'Downloaded.');

  return (
    <>
      <div className="row">
        <input placeholder="Name, email, mobile, roll no, reference, date" value={filter.q} onChange={set('q')} />
        <select value={filter.slot} onChange={set('slot')}><option value="">All dates</option>
          {over.slots.map((s) => <option key={s.id} value={s.id}>{slotName(s)}</option>)}</select>
        <select value={filter.status} onChange={set('status')}><option value="">All statuses</option>
          {['pending_payment', 'processing', 'failed', 'confirmed', 'cancelled', 'refunded'].map((s) => <option key={s}>{s}</option>)}</select>
      </div>
      <p>{['candidates', 'attendance'].map((t) => <button key={t} className="ghost" onClick={() => exportCsv(t)}>Export {t} CSV</button>)}</p>
      {person && <CandidatePanel key={person.id} person={person} over={over} call={call} act={act} close={() => setPerson(null)} />}
      {!rows.length && <p className="muted">No candidates match.</p>}
      <Table rows={rows} columns={[['Roll no', (r) => r.roll_number ?? r.reference], ['Name', 'full_name'], ['Email', 'email'], ['Mobile', 'phone'],
        ['Status', (r) => <Badge status={r.status} />], ['Date', 'exam_date'],
        ['Actions', (r) => (
          <div className="row">
            <button onClick={() => open(r)}>{AWAITING.includes(r.status) ? 'View / record fee' : 'View / edit'}</button>
            {r.status === 'confirmed' && <>
              <button onClick={() => act(async () => download(await call(`/applications/${r.id}/admit-card`, { method: 'POST', body: {}, blob: true }), `admit-card-${r.roll_number}.pdf`), 'Downloaded.')}>Admit card</button>
              {over.email_enabled && <button onClick={() => post(r, 'resend', {}, emailed)}>Resend email</button>}
              <select value="" onChange={(e) => e.target.value && post(r, 'move', { slot_id: e.target.value }, emailed)}>
                <option value="">Move to…</option>
                {over.slots.filter((s) => s.id !== r.slot_id).map((s) => <option key={s.id} value={s.id}>{slotName(s)}</option>)}
              </select>
            </>}
            {r.status !== 'cancelled' && <button className="ghost" onClick={() => { const reason = prompt(`Reason for cancelling ${r.full_name}?${over.email_enabled ? ' The candidate will be emailed.' : ''}`); if (reason) post(r, 'cancel', { reason }, emailed); }}>Cancel</button>}
          </div>
        )]]} />
    </>
  );
}

function Payments({ call, act }) {
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState([]);
  useEffect(() => { call(`/payments?status=${status}`).then(setRows, () => setRows([])); }, [call, status]);
  return (
    <>
      <div className="row">
        <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All payments</option>
          {['created', 'paid', 'failed', 'unmatched', 'refunded'].map((s) => <option key={s}>{s}</option>)}</select>
        <button className="ghost" onClick={() => act(async () => download(await call(`/export?type=payments&status=${status}`, { blob: true }), 'payments.csv'), 'Downloaded.')}>Export CSV</button>
      </div>
      <p className="muted">Fees recorded by staff appear here with their receipt number. Reconcile online payments with Razorpay reports, and refund unmatched ones in the Razorpay dashboard.</p>
      <Table rows={rows} columns={[['When', (r) => new Date(r.created_at).toLocaleString()], ['Reference', 'reference'], ['Email', 'email'],
        ['Order', 'order_id'], ['Payment', 'payment_id'], ['Amount', (r) => rupees(r.amount_paise)], ['Status', (r) => <Badge status={r.status} />], ['Note', 'note']]} />
    </>
  );
}

// fields: [key, label, type, required]
function Editor({ fields, initial, onSave, children }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave(data); setBusy(false); }}>
      {fields.map(([key, label, type = 'text', required = true]) => {
        const props = { value: data[key] ?? '', onChange: (e) => setData({ ...data, [key]: e.target.value }) };
        return (
          <label key={key} className={type === 'checkbox' ? 'option' : ''}>{label}{!required && type !== 'checkbox' && ' (optional)'}
            {type === 'textarea' ? <textarea rows="3" required={required} {...props} />
              : Array.isArray(type) ? <select {...props}>{type.map((o) => <option key={o} value={o}>{o || 'Not given'}</option>)}</select>
              : type === 'checkbox' ? <input type="checkbox" checked={!!data[key]} onChange={(e) => setData({ ...data, [key]: e.target.checked })} />
              : <input type={type} step={type === 'number' ? 'any' : undefined} required={required} {...props} />}
          </label>
        );
      })}
      <div className="row"><button disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>{children}</div>
    </form>
  );
}

function Panel({ title, close, children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, []);
  return (
    <section className="card panel" ref={ref}>
      <div className="panel-head"><h2>{title}</h2><button type="button" className="ghost" onClick={close}>Close</button></div>
      {children}
    </section>
  );
}

const openCycle = (over) => over.cycles.find((c) => c.status === 'open') ?? over.cycles[0];

function Slots({ over, call, act }) {
  const [edit, setEdit] = useState(null);
  const save = async (d) => { if (await act(() => call('/slot', { body: d }))) setEdit(null); };
  const remove = (s) => confirm(`Delete ${slotName(s)}?`) && act(() => call('/slot-delete', { body: { id: s.id } }), 'Deleted.');
  const blank = () => ({ exam_cycle_id: openCycle(over)?.id, session: 'Morning', reporting_time: '09:00 AM', capacity: 100, status: 'open' });
  return (
    <>
      <p><button onClick={() => setEdit(blank())}>+ Add exam date</button></p>
      {edit && (
        <Panel key={edit.id ?? 'new'} title={edit.id ? 'Edit exam date' : 'Add exam date'} close={() => setEdit(null)}>
          <Editor initial={edit} onSave={save}
            fields={[['exam_date', 'Date', 'date'], ['session', 'Session'], ['reporting_time', 'Reporting time'], ['venue', 'Venue'], ['capacity', 'Capacity', 'number'], ['status', 'Status', ['open', 'closed']]]} />
        </Panel>
      )}
      <Table rows={over.slots} columns={[['Date', 'exam_date'], ['Session', 'session'], ['Venue', 'venue'], ['Capacity', 'capacity'], ['Status', (s) => <Badge status={s.status} />],
        ['Actions', (s) => <div className="row"><button onClick={() => setEdit(s)}>Edit</button>
          {over.email_enabled && <button className="ghost" onClick={() => act(() => call('/remind', { body: { slot_id: s.id } }), (r) => `Reminders sent: ${r.sent}, failed: ${r.failed}`)}>Send reminders</button>}
          <button className="ghost" onClick={() => remove(s)}>Delete</button></div>]]} />
    </>
  );
}

function Questions({ over, call, act }) {
  const [edit, setEdit] = useState(null);
  const toForm = (q) => ({ ...q, options_text: q.options.join('\n'), answer: q.correct_index + 1 });
  const save = async ({ options_text, answer, options, correct_index, ...d }) => {
    if (await act(() => call('/question', { body: {
      ...d, options: options_text.split('\n').map((x) => x.trim()).filter(Boolean), correct_index: Number(answer) - 1 } }))) setEdit(null);
  };
  const remove = (q) => confirm(`Delete this question?\n\n${q.prompt}`) && act(() => call('/question-delete', { body: { id: q.id } }), 'Deleted.');
  const cycle = openCycle(over);
  const active = over.questions.filter((q) => q.active && q.exam_cycle_id === cycle?.id).length;
  return (
    <>
      <p><button onClick={() => setEdit({ exam_cycle_id: cycle?.id, answer: 1, active: true })}>+ Add question</button></p>
      {cycle && active < cycle.question_count && <p className="error">Only {active} active questions, but each test needs {cycle.question_count}. Candidates cannot start the test.</p>}
      {edit && (
        <Panel key={edit.id ?? 'new'} title={edit.id ? 'Edit question' : 'Add question'} close={() => setEdit(null)}>
          <Editor initial={edit} onSave={save}
            fields={[['prompt', 'Question', 'textarea'], ['options_text', 'Options, one per line', 'textarea'], ['answer', 'Correct option number', 'number'], ['active', 'Active', 'checkbox']]} />
        </Panel>
      )}
      <Table rows={over.questions} columns={[['Question', 'prompt'], ['Answer', (q) => q.options[q.correct_index]], ['Active', (q) => (q.active ? 'Yes' : 'No')],
        ['Actions', (q) => <div className="row"><button onClick={() => setEdit(toForm(q))}>Edit</button><button className="ghost" onClick={() => remove(q)}>Delete</button></div>]]} />
    </>
  );
}

function Settings({ over, call, act }) {
  const current = openCycle(over);
  const initial = current ? { ...current, fee: current.fee_paise / 100 } : { status: 'draft' };
  const save = ({ fee, ...d }) => act(() => call('/cycle', { body: { ...d, fee_paise: Math.round(Number(fee) * 100) } }));
  return (
    <div className="card">
      {!over.online_payments && <p className="notice">Online payment is off until Razorpay is connected. Record fees under Candidates.</p>}
      {!over.email_enabled && <p className="notice">Email is not set up, so candidates receive no confirmation or reminder emails.</p>}
      <Editor key={current?.id} initial={initial} onSave={save} fields={[
        ['title', 'Exam title'], ['year', 'Year', 'number'], ['institute_name', 'Institute name'], ['roll_prefix', 'Roll number prefix'],
        ['fee', 'Fee (₹)', 'number'], ['status', 'Status', ['draft', 'open', 'closed']], ['screening_required', 'Screening required', 'checkbox'],
        ['question_count', 'Questions per test', 'number'], ['pass_mark', 'Pass mark', 'number'], ['test_duration_seconds', 'Test duration (seconds)', 'number'],
        ['max_attempts', 'Attempts per email', 'number'], ['hold_minutes', 'Seat hold (minutes)', 'number'],
        ['eligibility_rules', 'Eligibility rules', 'textarea', false], ['syllabus', 'Syllabus', 'textarea', false], ['instructions', 'Instructions', 'textarea', false],
        ['refund_policy', 'Refund policy', 'textarea', false], ['privacy_notice', 'Privacy policy', 'textarea', false],
        ['contact_email', 'Contact email', 'email', false], ['contact_phone', 'Contact phone', 'text', false],
      ]} />
    </div>
  );
}

function Attendance({ over, call, act }) {
  const [roll, setRoll] = useState('');
  const [slot, setSlot] = useState('');
  const [person, setPerson] = useState(null);
  async function mark(e) {
    e.preventDefault();
    setPerson(null);
    const ok = await act(() => call('/attendance', { body: { roll_number: roll, slot_id: slot } }),
      (a) => (setPerson(a), `${a.full_name} (${a.roll_number}) ${a.already_marked ? 'was ALREADY marked present' : 'marked present'}.`));
    if (ok) setRoll('');
  }
  return (
    <form onSubmit={mark}>
      <p>Check the candidate's photo ID against the name shown.</p>
      <label>Current session<select value={slot} onChange={(e) => setSlot(e.target.value)}><option value="">Any</option>
        {over.slots.map((s) => <option key={s.id} value={s.id}>{slotName(s)}</option>)}</select></label>
      <label>Roll Number<input required value={roll} onChange={(e) => setRoll(e.target.value)} placeholder="INST-2027-000001" /></label>
      <button>Mark present</button>
      {person && (
        <div className="card center">
          {person.photo ? <img className="id-photo" src={`data:image/jpeg;base64,${person.photo}`} alt={person.full_name} /> : <p className="muted">No photo on file.</p>}
          <h3>{person.full_name}</h3><p>{person.roll_number}</p>
        </div>
      )}
    </form>
  );
}

function Audit({ over }) {
  return <Table rows={over.audit} columns={[['When', (l) => new Date(l.at).toLocaleString()], ['Admin', 'admin_id'], ['Action', 'action'], ['Record', 'record_ref'], ['Summary', 'summary']]} />;
}
