import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { Home, Test, Register, Application, Verify } from './pages/Candidate.jsx';
import Admin from './pages/Admin.jsx';
import Find from './pages/Find.jsx';
import Policies from './pages/Policies.jsx';
import { useExam } from './exam.js';
import '@fontsource-variable/fraunces/full.css';
import '@fontsource-variable/fraunces/full-italic.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import './theme.css';

const TITLES = { '': 'Exam information', test: 'Screening test', register: 'Registration', find: 'Find my application', application: 'Your application', verify: 'Verify admit card', admin: 'Admin', policies: 'Policies' };

// New page: update the tab title and start at the top.
function PageChange({ name }) {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = `${TITLES[pathname.split('/')[1]] ?? 'Page not found'} · ${name}`;
  }, [pathname, name]);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}

const NotFound = () => (
  <div className="narrow card center">
    <p className="code">404</p>
    <h1>Page not found</h1>
    <p className="muted">The address may be mistyped, or the page has moved.</p>
    <Link className="button" to="/">Go to the exam page</Link>
  </div>
);

function App() {
  const { pathname } = useLocation();
  // Reloaded on each page change, so a new name shows up after saving Settings.
  const institute = useExam(pathname)?.cycle.institute_name;
  const name = institute || 'Examination Registration';
  return (
    <>
    <PageChange name={name} />
    <a className="skip" href="#content">Skip to content</a>
    <header className="topbar">
      <div className="wrap">
        <Link to="/" className="brand">
          <span className="logo">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 3 1 8.5 12 14l9-4.5V16h2V8.5zM5 13.2V17c0 1.7 3.1 3.5 7 3.5s7-1.8 7-3.5v-3.8L12 16.7z" /></svg>
          </span>
          <span>{institute ? institute : <>Examination <span className="accent">Registration</span></>}</span>
        </Link>
        <nav className="links" aria-label="Main">
          <NavLink to="/" end>Exam info</NavLink><NavLink to="/test">Screening test</NavLink><NavLink to="/find">My application</NavLink><NavLink to="/register" className="cta">Register</NavLink>
        </nav>
      </div>
    </header>
    <main id="content" className="wrap">
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/test" element={<Test />} />
        <Route path="/register" element={<Register />} />
        <Route path="/application/:id" element={<Application />} />
        <Route path="/find" element={<Find />} />
        <Route path="/policies" element={<Policies />} />
        <Route path="/verify/:token" element={<Verify />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </main>
    <footer>
      <div className="wrap foot">
        <div><strong>{name}</strong><p>Online screening, registration, seat booking and admit cards.</p></div>
        <div><strong>Candidates</strong><Link to="/">Exam information</Link><Link to="/test">Screening test</Link><Link to="/register">Register</Link><Link to="/find">Find my application</Link></div>
        <div><strong>Institute</strong><Link to="/policies">Policies</Link><Link to="/admin">Staff sign in</Link></div>
      </div>
      <div className="wrap legal">© {new Date().getFullYear()} {name}</div>
    </footer>
    <SpeedInsights />
    </>
  );
}

createRoot(document.getElementById('root')).render(
  <BrowserRouter basename={import.meta.env.BASE_URL}><App /></BrowserRouter>,
);
