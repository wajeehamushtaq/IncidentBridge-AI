import '@atlaskit/css-reset';
import { view } from '@forge/bridge';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Loading } from './components/States';
import { AdminApp } from './pages/AdminApp';
import { GlobalApp } from './pages/GlobalApp';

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
  return moduleKey === 'incidentbridge-admin' ? <AdminApp /> : <GlobalApp />;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
