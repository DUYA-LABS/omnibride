import { StrictMode, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, get } from './api';
import { Link, Router, navigate, useLocation } from './router';
import type { User } from './types';
import { SessionContext } from './session';
import { Setup, Login } from './pages/Auth';
import { Memories } from './pages/Memories';
import { Projects } from './pages/Projects';
import { Connect } from './pages/Connect';
import { ActivityPage } from './pages/Activity';
import { Settings } from './pages/Settings';
import './styles.css';

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [phase, setPhase] = useState<'loading' | 'setup' | 'login' | 'ready'>('loading');
  const { path } = useLocation();

  const refresh = useCallback(async () => {
    try {
      const status = await get<{ needsOwner: boolean }>('/setup/status');
      if (status.needsOwner) {
        setUser(null);
        setPhase('setup');
        return;
      }
      setUser(await get<User>('/me'));
      setPhase('ready');
    } catch {
      setUser(null);
      setPhase('login');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onSignedOut = () => {
      setUser(null);
      setPhase('login');
    };
    window.addEventListener('ob:signed-out', onSignedOut);
    return () => window.removeEventListener('ob:signed-out', onSignedOut);
  }, [refresh]);

  if (phase === 'loading') return <div className="boot" aria-busy="true" />;
  if (phase === 'setup') return <Setup onDone={refresh} />;
  if (phase === 'login' || !user) return <Login onDone={refresh} />;

  let page: ReactNode;
  if (path === '/projects') page = <Projects />;
  else if (path === '/connect') page = <Connect />;
  else if (path === '/activity') page = <ActivityPage />;
  else if (path === '/settings') page = <Settings />;
  else page = <Memories />;

  return (
    <SessionContext.Provider value={{ user, refresh }}>
      <Shell user={user}>{page}</Shell>
    </SessionContext.Provider>
  );
}

function Shell({ user, children }: { user: User; children: ReactNode }) {
  const { path } = useLocation();
  const signOut = async () => {
    await api('POST', '/logout').catch(() => {});
    window.dispatchEvent(new Event('ob:signed-out'));
    navigate('/', { replace: true });
  };
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link href="/" className="brand" aria-label="Omnibride home">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>Omnibride</span>
        </Link>
        <nav aria-label="Main">
          {[['/', 'Memories'], ['/projects', 'Projects'], ['/connect', 'Connect a tool'], ['/activity', 'Activity'], ['/settings', 'Settings']].map(([href, label]) => (
            <Link key={href} href={href!} aria-current={path === href ? 'page' : undefined}>{label}</Link>
          ))}
        </nav>
        <div className="who">
          <span title={user.email}>{user.name}</span>
          <button className="link" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <main id="main">{children}</main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      <App />
    </Router>
  </StrictMode>,
);
