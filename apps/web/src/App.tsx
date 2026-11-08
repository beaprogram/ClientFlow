import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { homeFor, RequireRole, useLogout, useMe } from './lib/auth';
import { ClientHome } from './routes/client/ClientHome';
import { Login } from './routes/client/Login';
import { Dashboard } from './routes/ops/Dashboard';
import { ReviewWorkspace } from './routes/ops/ReviewWorkspace';

function Header() {
  const { data: user } = useMe();
  const logout = useLogout();
  return (
    <header className="site-header">
      <Link to={user ? homeFor(user.role) : '/login'} className="brand">
        <span className="brand-mark" aria-hidden="true">CF</span> ClientFlow
      </Link>
      {user && (
        <div className="header-user">
          <span>
            {user.name} <span className="muted">· {user.role === 'ops' ? 'Operations' : 'Client'}</span>
          </span>
          <button className="btn btn-ghost" onClick={logout}>Sign out</button>
        </div>
      )}
    </header>
  );
}

function Home() {
  const { data: user, isLoading } = useMe();
  if (isLoading) return null;
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

export function App() {
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <Header />
      <main id="main" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/apply" element={<RequireRole role="client"><ClientHome /></RequireRole>} />
          <Route path="/ops" element={<RequireRole role="ops"><Dashboard /></RequireRole>} />
          <Route path="/ops/applications/:id" element={<RequireRole role="ops"><ReviewWorkspace /></RequireRole>} />
          <Route path="*" element={<div className="container"><h1>Page not found</h1><Link to="/">Go home</Link></div>} />
        </Routes>
      </main>
    </>
  );
}
