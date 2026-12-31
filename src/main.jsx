import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router-dom';
import { Home, Test, Register, Application, Verify } from './pages/Candidate.jsx';
import Admin from './pages/Admin.jsx';
import '@fontsource-variable/fraunces/full.css';
import '@fontsource-variable/fraunces/full-italic.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <header className="topbar">
      <div className="wrap">
        <Link to="/" className="brand">
          <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path fill="currentColor" d="M12 3 1 8.5 12 14l9-4.5V16h2V8.5zM5 13.2V17c0 1.7 3.1 3.5 7 3.5s7-1.8 7-3.5v-3.8L12 16.7z" /></svg>
          <span>Examination <span className="accent">Registration</span></span>
        </Link>
        <nav className="links">
          <NavLink to="/" end>Exam info</NavLink><NavLink to="/register">Register</NavLink><NavLink to="/admin">Admin</NavLink>
        </nav>
      </div>
    </header>
    <main className="wrap">
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/test" element={<Test />} />
        <Route path="/register" element={<Register />} />
        <Route path="/application/:id" element={<Application />} />
        <Route path="/verify/:token" element={<Verify />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="*" element={<p>Page not found.</p>} />
      </Routes>
    </main>
    <footer><div className="wrap">Online examination registration · Payments processed securely by Razorpay</div></footer>
  </BrowserRouter>,
);
