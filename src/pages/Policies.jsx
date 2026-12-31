import { Link } from 'react-router-dom';
import { useExam } from '../exam.js';

const SECTIONS = [['eligibility_rules', 'Eligibility'], ['instructions', 'Examination rules'], ['refund_policy', 'Refund and cancellation'], ['privacy_notice', 'Privacy']];

export default function Policies() {
  const exam = useExam();
  const c = exam?.cycle;
  const shown = c ? SECTIONS.filter(([key]) => c[key]) : [];
  return (
    <div className="medium">
      <h1>Exam <span className="accent">policies</span></h1>
      <div className="card">
        {shown.map(([key, title]) => <section key={key} className="info"><h3>{title}</h3><p className="pre">{c[key]}</p></section>)}
        {!shown.length && <p>The policies will be published shortly.</p>}
        {(c?.contact_email || c?.contact_phone) && <p className="muted">Questions: {[c.contact_email, c.contact_phone].filter(Boolean).join(' · ')}</p>}
      </div>
      <p><Link to="/">Back to the exam page</Link></p>
    </div>
  );
}
