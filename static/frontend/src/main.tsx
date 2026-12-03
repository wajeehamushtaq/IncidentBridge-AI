import '@atlaskit/css-reset';
import { view } from '@forge/bridge';
import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Loading } from './components/States';

// Each Jira module loads only its own code (code splitting).
const AdminApp = lazy(() => import('./pages/AdminApp').then((m) => ({ default: m.AdminApp })));
const GlobalApp = lazy(() => import('./pages/GlobalApp').then((m) => ({ default: m.GlobalApp })));

function App() {
  const [moduleKey, setModuleKey] = useState<string | null>(null);

  useEffect(() => {
    // Follow the Jira light/dark theme via design tokens.
    view.theme.enable().catch(() => undefined);
    view
      .getContext()
      .then((ctx) => setModuleKey(ctx.moduleKey))
      .catch(() => setModuleKey('incidentbridge-home'));
  }, []);

  if (moduleKey === null) return <Loading label="Starting IncidentBridge…" />;
  return (
    <Suspense fallback={<Loading label="Starting IncidentBridge…" />}>
      {moduleKey === 'incidentbridge-admin' ? <AdminApp /> : <GlobalApp />}
    </Suspense>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
