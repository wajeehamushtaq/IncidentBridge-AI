import Heading from '@atlaskit/heading';
import { useState, type CSSProperties } from 'react';
import { Home } from './Home';
import { ReleaseCreate } from './ReleaseCreate';
import { ReleaseDetail } from './ReleaseDetail';
import { ReleaseList } from './ReleaseList';

type Route =
  { page: 'overview' } | { page: 'releases' } | { page: 'newRelease' } | { page: 'release'; id: string };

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

export function GlobalApp() {
  const [route, setRoute] = useState<Route>({ page: 'overview' });
  const section = route.page === 'overview' ? 'overview' : 'releases';

  return (
    <main style={{ padding: 24, maxWidth: 1200, display: 'grid', gap: 16 }}>
      <header>
        <Heading size="large" as="h1">
          IncidentBridge AI
        </Heading>
        <p>Prevent. Detect. Coordinate. Resolve. Learn.</p>
      </header>
      <nav
        aria-label="IncidentBridge sections"
        style={{ borderBottom: '1px solid var(--ds-border, #DFE1E6)' }}
      >
        <button
          type="button"
          style={tab(section === 'overview')}
          aria-current={section === 'overview' ? 'page' : undefined}
          onClick={() => setRoute({ page: 'overview' })}
        >
          Overview
        </button>
        <button
          type="button"
          style={tab(section === 'releases')}
          aria-current={section === 'releases' ? 'page' : undefined}
          onClick={() => setRoute({ page: 'releases' })}
        >
          Releases
        </button>
      </nav>

      {route.page === 'overview' && <Home />}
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
    </main>
  );
}
