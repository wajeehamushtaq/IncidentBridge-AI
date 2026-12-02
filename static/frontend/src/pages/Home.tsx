import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { rovo } from '@forge/bridge';
import { useEffect, useState } from 'react';
import { call, type MeView } from '../api';
import { ErrorState, Loading } from '../components/States';
import { useResource } from '../useResource';

type RovoStatus = 'checking' | 'enabled' | 'disabled' | 'unknown';

export function Home() {
  const [me, reload] = useResource(() => call<MeView>('me.get'));
  const [rovoStatus, setRovoStatus] = useState<RovoStatus>('checking');

  useEffect(() => {
    rovo
      .isEnabled()
      .then((on) => setRovoStatus(on ? 'enabled' : 'disabled'))
      .catch(() => setRovoStatus('unknown'));
  }, []);

  return (
    <div>
      {me.status === 'loading' && <Loading label="Loading your workspace…" />}
      {me.status === 'error' && <ErrorState error={me.error} onRetry={reload} />}
      {me.status === 'ready' && (
        <section aria-labelledby="whoami" style={{ display: 'grid', gap: 16, marginTop: 16 }}>
          {me.data.bootstrap ? (
            <SectionMessage appearance="information" title="Setup required">
              <p>
                IncidentBridge has not been configured yet.{' '}
                {me.data.isJiraAdmin
                  ? 'As a Jira administrator, open Jira settings → Apps → IncidentBridge AI to activate the first configuration.'
                  : 'Ask a Jira administrator to configure IncidentBridge AI.'}
              </p>
            </SectionMessage>
          ) : me.data.roles.length === 0 ? (
            <SectionMessage appearance="warning" title="No IncidentBridge role">
              <p>
                You can sign in, but no role has been assigned to you yet. Ask an IncidentBridge
                administrator.
              </p>
            </SectionMessage>
          ) : null}

          <div>
            <Heading size="small" as="h2" id="whoami">
              Your access
            </Heading>
            <p>
              Roles:{' '}
              {me.data.roles.length > 0
                ? me.data.roles.map((r) => (
                    <span key={r} style={{ marginRight: 4 }}>
                      <Lozenge appearance="inprogress">{r}</Lozenge>
                    </span>
                  ))
                : 'none'}
            </p>
            <p>
              Configuration version:{' '}
              {me.data.configVersion === 0 ? 'not activated' : `v${me.data.configVersion}`}
            </p>
          </div>

          <div>
            <Heading size="small" as="h2">
              Reliability Commander (Rovo)
            </Heading>
            <p>
              Rovo on this site:{' '}
              {rovoStatus === 'checking' ? (
                'checking…'
              ) : (
                <Lozenge appearance={rovoStatus === 'enabled' ? 'success' : 'default'}>{rovoStatus}</Lozenge>
              )}
            </p>
            <p>
              The agent is planned for Phase 6. Every IncidentBridge feature works without Rovo, and the agent
              only explains and recommends.
            </p>
          </div>

          <SectionMessage appearance="discovery" title="Build status">
            <p>
              Implemented: configuration, authorization, ReleaseGuard, Incident Intelligence, Team
              Orchestrator (real Jira tasks), governed mitigation, RecoveryGuard, a hash-chained audit trail
              and IncidentMemory (postmortems feeding future release risk). Planned: Rovo Reliability
              Commander.
            </p>
          </SectionMessage>
        </section>
      )}
    </div>
  );
}
