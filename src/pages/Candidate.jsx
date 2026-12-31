import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, download, rupees } from '../api.js';
import { toJpeg } from '../upload.js';

function useLoad(fn) {
  const [state, setState] = useState({});
  const load = useCallback(async () => {
    try { setState({ data: await fn() }); } catch (e) { setState({ error: e.message }); }
  }, [fn]);
  useEffect(() => { load(); }, [load]);
  return [state.data, state.error, load];
}
const getExam = () => api('/exam');
const Error_ = ({ children }) => children ? <p className="error" role="alert">{children}</p> : null;

const Loading = ({ error, retry }) => error ? (
  <div className="narrow card center">
    <h3>We could not load this page</h3>
    <p className="error" role="alert">{error}</p>
    <button onClick={retry ?? (() => location.reload())}>Try again</button>
  </div>
) : (
  <div className="loading" role="status"><span className="spinner" />Loading…</div>
);

const seatLabel = (s) =>
  s.status !== 'open' ? 'Closed' : s.remaining === 0 ? 'Full' : s.remaining <= s.capacity * 0.1 ? 'Limited seats' : 'Available';

const day = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', opts);
const seatTone = (s) => ({ Available: 'good', 'Limited seats': 'warn', Full: 'bad', Closed: 'bad' })[seatLabel(s)];

const STEPS = ['Screening', 'Details', 'Date & payment', 'Confirmed'];
function Steps({ current }) {
  return (
    <ol className="steps">
      {STEPS.map((label, i) => (
        <li key={label} className={i < current ? 'done' : i === current ? 'active' : ''} aria-current={i === current ? 'step' : undefined}>
          <span>{i < current ? '✓' : i + 1}</span>{label}
        </li>
      ))}
    </ol>
  );
}

// Puts the last word of a heading in an accent span.
function Title({ text }) {
  const words = text.trim().split(' ');
  const last = words.pop();
  return <>{words.join(' ')} <span className="accent">{last}</span></>;
}

export function Home() {
  const [exam, error] = useLoad(getExam);
  if (!exam) return <Loading error={error} />;
  const { cycle: c, slots } = exam;
  const info = [['Eligibility', c.eligibility_rules], ['Syllabus', c.syllabus], ['Instructions', c.instructions],
    ['Refund and cancellation', c.refund_policy], ['Privacy', c.privacy_notice]].filter(([, text]) => text);
  return (
    <>
      <section className="hero">
        <p className="eyebrow">{c.institute_name}</p>
        <h1><Title text={c.title} /></h1>
        <p className="lead">Register online, book your preferred exam date and download your admit card.</p>
        <p className="actions">
          <Link className="button light" to="/register">Register now</Link>
          {c.screening_required
            ? <Link className="button outline" to="/test">Start screening test</Link>
            : <Link className="button outline" to="/test">Try the screening test</Link>}
        </p>
      </section>

      <div className="facts">
        <div><span>Registration fee</span><strong>{rupees(c.fee_paise)}</strong></div>
        <div><span>First exam date</span><strong>{slots.length ? day(slots[0].exam_date) : 'To be announced'}</strong></div>
        <div><span>Screening test</span><strong>{c.question_count} in {Math.round(c.test_duration_seconds / 60)} min</strong></div>
        <div><span>Pass mark</span><strong>{c.pass_mark} of {c.question_count}</strong></div>
      </div>

      <h2><Title text="How to apply" /></h2>
      <ol className="process">
        {[['Screening test', `${c.question_count} multiple-choice questions, ${Math.round(c.test_duration_seconds / 60)} minutes.`],
          ['Your details', 'Personal, contact and education information.'],
          ['Date and payment', `Your seat is held for ${c.hold_minutes} minutes while you pay.`],
          ['Admit card', 'Get your Roll Number and download the PDF.']].map(([title, text]) => (
          <li key={title} className="card"><strong>{title}</strong><p>{text}</p></li>
        ))}
      </ol>

      <h2><Title text="Choose your exam date" /></h2>
      <div className="dates">
        {slots.map((s) => (
          <article key={s.id} className="card date">
            <div className="date-head">
              <strong>{day(s.exam_date, { day: 'numeric', month: 'short' })}</strong>
              <span>{day(s.exam_date, { weekday: 'long' })}</span>
            </div>
            <p>{s.session} session · report by {s.reporting_time}</p>
            <p className="muted">{s.venue}</p>
            <span className={`badge ${seatTone(s)}`}>{seatLabel(s)}</span>
          </article>
        ))}
      </div>

      <div className="columns">
        <div className="card">
          {info.map(([title, text]) => <section key={title} className="info"><h3>{title}</h3><p>{text}</p></section>)}
        </div>
        <aside>
          <div className="card">
            <h3><Title text="On exam day" /></h3>
            <ul className="checklist">
              <li>Printed admit card</li>
              <li>Original photo ID</li>
              <li>Arrive before the reporting time</li>
            </ul>
          </div>
          {(c.contact_email || c.contact_phone) && (
            <div className="card">
              <h3><Title text="Need help?" /></h3>
              <p>{c.contact_email}<br />{c.contact_phone}</p>
              <p className="muted">The screening test is a preliminary check, not a formal qualification.</p>
            </div>
          )}
        </aside>
      </div>

      <h2><Title text="Frequently asked questions" /></h2>
      <div className="faq">
        {[['How many times can I take the screening test?', `Up to ${c.max_attempts} attempts per email address.`],
          ['How do I return to my application?', 'Use My application in the menu. You can also bookmark your application page; its address is private, so do not share it.'],
          ['What if my payment fails?', 'You can try again while your seat is held. If money was deducted but you have no Roll Number, contact the institute with your payment reference.'],
          ['Can I change my exam date?', 'Before paying, choose another available date. After confirmation, contact the institute.'],
          ['Is the fee refundable?', c.refund_policy]].filter(([, a]) => a).map(([q, a]) => (
          <details key={q}><summary>{q}</summary><p>{a}</p></details>
        ))}
      </div>
    </>
  );
}

export function Test() {
  const [email, setEmail] = useState('');
  const [test, setTest] = useState(null);
  const [answers, setAnswers] = useState({});
  const [left, setLeft] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const latest = useRef({});
  latest.current = answers;

  const submit = useCallback(async (attempt) => {
    try {
      const r = await api('/test/submit', { body: { attempt_id: attempt, answers: latest.current } });
      if (r.passed) sessionStorage.setItem('eligibility', JSON.stringify({ token: r.token, email: r.email }));
      setResult(r);
    } catch (e) { setError(e.message); }
  }, []);

  useEffect(() => {
    if (!test || result) return;
    const end = Date.now() + test.seconds_left * 1000;
    const timer = setInterval(() => {
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) { clearInterval(timer); submit(test.attempt_id); }
    }, 500);
    setLeft(test.seconds_left);
    return () => clearInterval(timer);
  }, [test, result, submit]);

  async function start(e) {
    e.preventDefault();
    setError('');
    try { setTest(await api('/test/start', { body: { email } })); } catch (err) { setError(err.message); }
  }

  if (result) return (
    <div className="narrow card center">
      <div className={`mark ${result.passed ? 'good' : 'bad'}`}>{result.passed ? '✓' : '✕'}</div>
      <h1>{result.passed ? 'You passed' : 'Not passed'}</h1>
      <p className="lead">Score: {result.score} / {result.total}</p>
      {result.passed
        ? <button onClick={() => navigate('/register')}>Continue to registration</button>
        : <button onClick={() => { setResult(null); setTest(null); setAnswers({}); }}>Try again</button>}
    </div>
  );
  if (!test) return (
    <div className="narrow">
      <Steps current={0} />
      <form onSubmit={start} className="card">
        <h1><Title text="Screening test" /></h1>
        <p className="muted">Attempts are limited and the timer starts immediately.</p>
        <label>Email address<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <Error_>{error}</Error_>
        <button className="block">Start test</button>
      </form>
    </div>
  );
  return (
    <form className="narrow" onSubmit={(e) => { e.preventDefault(); submit(test.attempt_id); }}>
      <div className={`timer ${left < 60 ? 'low' : ''}`}>
        <span>Answered {Object.keys(answers).length} of {test.questions.length} · Pass mark {test.pass_mark}</span>
        <strong>Time left {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</strong>
      </div>
      {test.questions.map((q, i) => (
        <fieldset key={q.id}>
          <legend>{i + 1}. {q.prompt}</legend>
          {q.options.map((o, idx) => (
            <label key={idx} className="option">
              <input type="radio" name={q.id} checked={answers[q.id] === idx}
                onChange={() => setAnswers((a) => ({ ...a, [q.id]: idx }))} /> {o}
            </label>
          ))}
        </fieldset>
      ))}
      <Error_>{error}</Error_>
      <button className="block">Submit answers</button>
    </form>
  );
}

const GROUPS = [
  ['Personal details', [['full_name', 'Full name (as on ID)'], ['dob', 'Date of birth', 'date'], ['gender', 'Gender (optional)', 'gender']]],
  ['Contact details', [['email', 'Email address', 'email'], ['phone', 'Mobile number', 'tel'], ['alt_phone', 'Alternate contact (optional)', 'tel'], ['address', 'Address', 'area']]],
  ['Education', [['qualification', 'Highest qualification'], ['school', 'School / college / institute'], ['passing_year', 'Passing year', 'number'], ['marks', 'Marks / percentage', 'number']]],
];

const UPLOADS = [
  ['photo', 'Passport photograph', 'Recent, front-facing, plain background.', { width: 350, height: 450, ratio: 35 / 45 }],
  ['signature', 'Signature', 'Sign in dark ink on white paper and crop close.', { width: 500, height: 200 }],
];

export function Register() {
  const eligibility = JSON.parse(sessionStorage.getItem('eligibility') || 'null');
  const [data, setData] = useState({ email: eligibility?.email ?? '' });
  const [files, setFiles] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const set = (key, value) => setData((d) => ({ ...d, [key]: value }));
  const [exam, examError] = useLoad(getExam);

  async function pick(key, options, input) {
    setError('');
    const file = input.files[0];
    let image;
    try { image = file && (await toJpeg(file, options)); } catch (err) { input.value = ''; setError(err.message); }
    setFiles((f) => ({ ...f, [key]: image }));
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api('/applications', { body: { data, token: eligibility?.token, ...files } });
      navigate(`/application/${r.id}#key=${r.access_token}`);
    } catch (err) { setError(err.message); setBusy(false); }
  }

  if (!exam) return <Loading error={examError} />;
  if (exam.cycle.screening_required && !eligibility) return (
    <div className="narrow">
      <Steps current={0} />
      <div className="card center">
        <h1>Registration</h1>
        <p>Step 1 is a short screening test. The registration form opens when you pass it.</p>
        <Link className="button" to="/test">Start screening test</Link>
        <p className="muted">Already registered? <Link to="/find">Find your application</Link></p>
      </div>
    </div>
  );

  const field = ([key, label, type = 'text']) => (
    <label key={key} className={type === 'area' ? 'wide' : ''}>{label}
      {type === 'gender' ? (
        <select value={data.gender ?? ''} onChange={(e) => set('gender', e.target.value)}>
          <option value="">Prefer not to say</option><option>Female</option><option>Male</option><option>Other</option>
        </select>
      ) : (
        <input type={type === 'area' ? 'text' : type} step={key === 'marks' ? '0.01' : undefined} required={key !== 'alt_phone'}
          readOnly={key === 'email' && !!eligibility} value={data[key] ?? ''} onChange={(e) => set(key, e.target.value)} />
      )}
    </label>
  );

  return (
    <div className="medium">
      <Steps current={1} />
      <h1><Title text="Candidate registration" /></h1>
      <p className="muted">Enter your details exactly as they appear on your photo ID.</p>
      <form onSubmit={save}>
        {GROUPS.map(([title, fields]) => (
          <section key={title} className="card"><h3><span className="num">{String(GROUPS.findIndex((g) => g[0] === title) + 1).padStart(2, '0')}</span>{title}</h3><div className="grid">{fields.map(field)}</div></section>
        ))}
        <section className="card">
          <h3><span className="num">04</span>Photograph and signature</h3>
          <p className="muted">Printed on your admit card and checked at the exam centre.</p>
          <div className="grid">
            {UPLOADS.map(([key, label, hint, options]) => (
              <div key={key} className="upload">
                <label>{label}
                  <input type="file" accept="image/jpeg,image/png,image/webp" required onChange={(e) => pick(key, options, e.target)} />
                </label>
                <div className={`preview ${key}`}>{files[key] ? <img src={files[key]} alt={`Your ${label.toLowerCase()}`} /> : <span>Preview</span>}</div>
                <p className="muted">{hint}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="card">
          <label className="option"><input type="checkbox" required checked={!!data.declaration} onChange={(e) => set('declaration', e.target.checked)} />
            <span>My details are accurate and I accept the exam rules, privacy notice and refund policy in the <Link to="/policies" target="_blank">exam policies</Link>.</span></label>
          <Error_>{error}</Error_>
          <button disabled={busy}>Save and choose date</button>
        </section>
      </form>
    </div>
  );
}

const loadCheckout = () => new Promise((resolve, reject) => {
  if (window.Razorpay) return resolve();
  const s = document.createElement('script');
  s.src = 'https://checkout.razorpay.com/v1/checkout.js';
  s.onload = resolve;
  s.onerror = () => reject(new globalThis.Error('Could not load the payment window.'));
  document.body.appendChild(s);
});

export function Application() {
  const { id } = useParams();
  const key = new URLSearchParams(useLocation().hash.slice(1)).get('key');
  const headers = { 'x-access-token': key };
  const [app, setApp] = useState(null);
  const [exam, setExam] = useState(null);
  const [order, setOrder] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const [a, x] = await Promise.all([api(`/applications/${id}`, { headers }), api('/exam').catch(() => null)]);
    setApp(a); setExam(x);
  };
  useEffect(() => { refresh().catch((e) => setMessage(e.message)); }, [id, key]);

  const run = async (fn) => {
    setBusy(true); setMessage('');
    try { await fn(); } catch (e) { setMessage(e.message); }
    await refresh().catch(() => {});
    setBusy(false);
  };

  const choose = (slot) => run(async () => {
    setOrder(null);
    await api(`/applications/${id}/hold`, { headers, body: { slot_id: slot } });
  });

  const pay = () => run(async () => {
    const o = await api(`/applications/${id}/order`, { headers, body: {} });
    if (o.mock) return setOrder(o);
    await loadCheckout();
    await new Promise((resolve, reject) => {
      new window.Razorpay({
        key: o.key_id, order_id: o.order_id, amount: o.amount, currency: o.currency,
        name: o.name, description: o.description, prefill: o.prefill,
        handler: (r) => api('/payments/verify', { body: {
          order_id: r.razorpay_order_id, payment_id: r.razorpay_payment_id, signature: r.razorpay_signature } })
          .then((v) => { if (v.outcome === 'processing') setMessage('Payment is processing. You will get an email once confirmed.'); resolve(); }, reject),
        modal: { ondismiss: resolve },
      }).open();
    });
  });

  const simulate = (outcome) => run(async () => {
    await api('/payments/mock', { body: { order_id: order.order_id, amount: order.amount, outcome } });
    setOrder(null);
    if (outcome !== 'success') setMessage('Payment failed. You can try again while your seat is held.');
  });

  if (!app) return <Loading error={message} />;
  const held = app.hold_expires_at && new Date(app.hold_expires_at) > new Date();
  const open = ['pending_payment', 'processing', 'failed'].includes(app.status);

  const confirmed = app.status === 'confirmed';
  return (
    <div className="medium">
      <Steps current={confirmed ? 4 : 2} />
      <h1><Title text={confirmed ? 'Registration confirmed' : 'Your application'} /></h1>
      <p className="muted">Reference {app.reference} · Status <span className={`badge ${confirmed ? 'good' : open ? 'warn' : 'bad'}`}>{app.status.replace('_', ' ')}</span></p>
      <Error_>{message}</Error_>
      {confirmed && (
        <div className="card ticket">
          <span className="eyebrow">Roll Number / Exam ID</span>
          <p className="roll">{app.roll_number}</p>
          <dl>
            <div><dt>Candidate</dt><dd>{app.full_name}</dd></div>
            <div><dt>Exam date</dt><dd>{day(app.exam_date)}</dd></div>
            <div><dt>Session</dt><dd>{app.session} · report by {app.reporting_time}</dd></div>
            <div><dt>Venue</dt><dd>{app.venue}</dd></div>
            <div><dt>Fee paid</dt><dd>{rupees(app.paid_paise)}</dd></div>
            <div><dt>Payment reference</dt><dd className="mono">{app.payment_id}</dd></div>
          </dl>
          <button onClick={() => run(async () => download(await api(`/applications/${id}/admit-card`, { headers, blob: true }), `admit-card-${app.roll_number}.pdf`))}>
            Download admit card
          </button>
        </div>
      )}
      {app.status_reason && <p className="card">{app.status_reason}</p>}
      {open && exam && (
        <>
          <div className="card">
            <h3><Title text="Choose a date" /></h3>
            {exam.slots.map((s) => (
              <label key={s.id} className={`choice ${held && app.slot_id === s.id ? 'selected' : ''}`}>
                <input type="radio" name="slot" disabled={busy || s.status !== 'open' || (s.remaining === 0 && app.slot_id !== s.id)}
                  checked={!!held && app.slot_id === s.id} onChange={() => choose(s.id)} />
                <span><strong>{day(s.exam_date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</strong>
                  <span className="muted">{s.session} · {s.venue}</span></span>
                <span className={`badge ${seatTone(s)}`}>{seatLabel(s)}</span>
              </label>
            ))}
          </div>
          <div className="card">
            <div className="total"><span>Registration fee</span><strong>{rupees(app.fee_paise)}</strong></div>
            {app.exam_date && !held && <p>Chosen date: <strong>{day(app.exam_date)}</strong>, {app.session}</p>}
            <p className="muted">{held ? `Seat held until ${new Date(app.hold_expires_at).toLocaleTimeString()}.` : 'Select a date to hold your seat.'}</p>
            {exam.online_payments ? (
              <button className="block" disabled={busy || !held} onClick={pay}>Pay {rupees(app.fee_paise)}</button>
            ) : (
              <p className="notice">Online payment is not open yet. {app.slot_id ? 'Your date is noted. ' : 'Choose your date, then '}
                Pay the fee to the institute, quoting reference <strong>{app.reference}</strong>. Your Roll Number is issued once staff record the payment.</p>
            )}
            {import.meta.env.DEV && order && (
              <div className="notice">
                <p>Test mode: no money moves.</p>
                <button disabled={busy} onClick={() => simulate('success')}>Simulate successful payment</button>
                <button className="ghost" disabled={busy} onClick={() => simulate('failure')}>Simulate failure</button>
              </div>
            )}
          </div>
          <p className="muted">Keep this page's address private; it is your access to the application.</p>
        </>
      )}
    </div>
  );
}

export function Verify() {
  const { token } = useParams();
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api(`/verify/${token}`).then(setR, (e) => setError(e.message)); }, [token]);
  if (!r) return <Loading error={error} />;
  return (
    <div className="narrow card center">
      <div className={`mark ${r.valid ? 'good' : 'bad'}`}>{r.valid ? '✓' : '✕'}</div>
      <h1>{r.valid ? 'Valid admit card' : 'Not a valid admit card'}</h1>
      {r.valid && <><p className="roll">{r.roll_number}</p><p>{r.exam_date} · {r.session}</p></>}
    </div>
  );
}
