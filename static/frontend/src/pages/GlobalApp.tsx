import { lazy, Suspense, useState, type CSSProperties } from 'react';
import { Loading } from '../components/States';
import { Home } from './Home';
import { IncidentList } from './IncidentList';
import { ReleaseList } from './ReleaseList';

// Detail and form pages load on first use.
const IncidentDetail = lazy(() => import('./IncidentDetail').then((m) => ({ default: m.IncidentDetail })));
const ReleaseCreate = lazy(() => import('./ReleaseCreate').then((m) => ({ default: m.ReleaseCreate })));
const Dashboard = lazy(() => import('./Dashboard').then((m) => ({ default: m.Dashboard })));
const ReleaseDetail = lazy(() => import('./ReleaseDetail').then((m) => ({ default: m.ReleaseDetail })));

type Route =
  | { page: 'overview' }
  | { page: 'dashboard' }
  | { page: 'releases' }
  | { page: 'newRelease' }
  | { page: 'release'; id: string }
  | { page: 'incidents' }
  | { page: 'incident'; id: string };

type Section = 'overview' | 'dashboard' | 'releases' | 'incidents';

const sectionOf = (r: Route): Section =>
  r.page === 'overview'
    ? 'overview'
    : r.page === 'dashboard'
      ? 'dashboard'
      : r.page === 'incidents' || r.page === 'incident'
        ? 'incidents'
        : 'releases';

const tab = (active: boolean): CSSProperties => ({
  background: 'none',
  border: 'none',
  borderBottom: `3px solid ${active ? 'var(--ds-border-selected, #0C66E4)' : 'transparent'}`,
  color: active ? 'var(--ds-text-selected, #0C66E4)' : 'var(--ds-text-subtle, #44546F)',
  padding: '8px 4px',
  marginRight: 16,
  font: 'inherit',
  fontWeight: 600,
  cursor: 'pointer',
});

const TABS: { section: Section; label: string; route: Route }[] = [
  { section: 'overview', label: 'Overview', route: { page: 'overview' } },
  { section: 'releases', label: 'Releases', route: { page: 'releases' } },
  { section: 'dashboard', label: 'Reliability impact', route: { page: 'dashboard' } },
  { section: 'incidents', label: 'Incidents', route: { page: 'incidents' } },
];

export function GlobalApp() {
  const [route, setRoute] = useState<Route>({ page: 'overview' });
  const section = sectionOf(route);

  return (
    <main style={{ padding: 24, maxWidth: 1200, display: 'grid', gap: 16 }}>
      {/* Jira already renders the module title ("IncidentBridge AI") as the page heading. */}
      <p style={{ color: 'var(--ds-text-subtle, #44546F)' }}>Prevent. Detect. Coordinate. Resolve. Learn.</p>
      <nav
        aria-label="IncidentBridge sections"
        style={{ borderBottom: '1px solid var(--ds-border, #DFE1E6)' }}
      >
        {TABS.map((t) => (
          <button
            key={t.section}
            type="button"
            style={tab(section === t.section)}
            aria-current={section === t.section ? 'page' : undefined}
            onClick={() => setRoute(t.route)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <Suspense fallback={<Loading label="Loading…" />}>
        {route.page === 'overview' && <Home />}
        {route.page === 'dashboard' && <Dashboard />}
        {route.page === 'releases' && (
          <ReleaseList
            onOpen={(id) => setRoute({ page: 'release', id })}
            onCreate={() => setRoute({ page: 'newRelease' })}
          />
        )}
        {route.page === 'newRelease' && (
          <ReleaseCreate
            onCreated={(id) => setRoute({ page: 'release', id })}
            onCancel={() => setRoute({ page: 'releases' })}
          />
        )}
        {route.page === 'release' && (
          <ReleaseDetail releaseId={route.id} onBack={() => setRoute({ page: 'releases' })} />
        )}
        {route.page === 'incidents' && <IncidentList onOpen={(id) => setRoute({ page: 'incident', id })} />}
        {route.page === 'incident' && (
          <IncidentDetail incidentId={route.id} onBack={() => setRoute({ page: 'incidents' })} />
        )}
      </Suspense>
    </main>
  );
}
