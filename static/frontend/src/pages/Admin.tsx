import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import { useEffect, useState } from 'react';
import { call, type DraftView, type ErrorDetail, type SelfTestCheck, type ValidationResult } from '../api';
import { ErrorState, Loading } from '../components/States';
import { useResource } from '../useResource';

function Issues({ result }: { result: ValidationResult }) {
  if (result.errors.length === 0 && result.warnings.length === 0) {
    return (
      <SectionMessage appearance="success" title="Configuration is valid">
        <p>Ready to activate.</p>
      </SectionMessage>
    );
  }
  return (
    <>
      {result.errors.length > 0 && (
        <SectionMessage
          appearance="error"
          title={`${result.errors.length} problem(s) must be fixed before activation`}
        >
          <ul>
            {result.errors.map((e) => (
              <li key={`${e.path}-${e.message}`}>
                <code>{e.path}</code>: {e.message}
              </li>
            ))}
          </ul>
        </SectionMessage>
      )}
      {result.warnings.length > 0 && (
        <SectionMessage appearance="warning" title="Warnings">
          <ul>
            {result.warnings.map((w) => (
              <li key={`${w.path}-${w.message}`}>
                <code>{w.path}</code>: {w.message}
              </li>
            ))}
          </ul>
        </SectionMessage>
      )}
    </>
  );
}

export function ConfigurationAdmin() {
  const [draftState, reload] = useResource(() => call<DraftView>('config.getDraft'));
  const [text, setText] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [busy, setBusy] = useState<'save' | 'activate' | 'selftest' | null>(null);
  const [actionError, setActionError] = useState<ErrorDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checks, setChecks] = useState<SelfTestCheck[] | null>(null);

  useEffect(() => {
    if (draftState.status === 'ready') {
      setText(JSON.stringify(draftState.data.draft, null, 2));
      setValidation(draftState.data.validation);
    }
  }, [draftState]);

  if (draftState.status === 'loading') return <Loading label="Loading configuration…" />;
  if (draftState.status === 'error') {
    return (
      <div>
        <ErrorState error={draftState.error} onRetry={reload} />
      </div>
    );
  }
  const activeVersion = draftState.data.activeVersion;

  const save = async (): Promise<boolean> => {
    setActionError(null);
    setNotice(null);
    let draft: unknown;
    try {
      draft = JSON.parse(text);
      setParseError(null);
    } catch (e) {
      setParseError(e instanceof Error ? e.message : 'Invalid JSON');
      return false;
    }
    setBusy('save');
    const r = await call<ValidationResult>('config.saveDraft', { draft, baseVersion: activeVersion });
    setBusy(null);
    if (!r.ok) {
      setActionError(r.error);
      return false;
    }
    setValidation(r.data);
    setNotice('Draft saved.');
    return r.data.valid;
  };

  const activate = async () => {
    if (!(await save())) return;
    setBusy('activate');
    const r = await call<{ version: number }>('config.activate', { expectedVersion: activeVersion });
    setBusy(null);
    if (!r.ok) {
      setActionError(r.error);
      return;
    }
    setNotice(`Configuration v${r.data.version} is now active.`);
    reload();
  };

  const loadTemplate = async () => {
    setActionError(null);
    const r = await call<{ draft: unknown }>('config.loadTemplate', { template: 'nexawork' });
    if (!r.ok) {
      setActionError(r.error);
      return;
    }
    setText(JSON.stringify(r.data.draft, null, 2));
    setNotice('NexaWork demo template loaded into the editor. Review it, then save and activate.');
  };

  const seedHistory = async () => {
    setActionError(null);
    setBusy('selftest');
    const r = await call<{ seeded: string[] }>('demo.seedHistory');
    setBusy(null);
    if (r.ok) setNotice(`Synthetic demo history seeded: ${r.data.seeded.join(', ')}.`);
    else setActionError(r.error);
  };

  const selfTest = async () => {
    setBusy('selftest');
    setActionError(null);
    const r = await call<{ checks: SelfTestCheck[] }>('ops.selfTest');
    setBusy(null);
    if (r.ok) setChecks(r.data.checks);
    else setActionError(r.error);
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <p>
        Active configuration:{' '}
        {activeVersion === 0 ? (
          <Lozenge appearance="moved">not activated</Lozenge>
        ) : (
          <Lozenge appearance="success">{`v${activeVersion}`}</Lozenge>
        )}
        {draftState.data.savedAt && (
          <span> · draft saved {new Date(draftState.data.savedAt).toLocaleString()}</span>
        )}
      </p>

      <SectionMessage appearance="information" title="Phase 1 editor">
        <p>
          You can edit the configuration as JSON for now. Forms for services, teams, roles and policies are
          planned for later phases. Every change is checked on the server before it can be activated, and each
          activation creates a new immutable version that is recorded in the audit log.
        </p>
      </SectionMessage>

      {notice && (
        <SectionMessage appearance="success">
          <p>{notice}</p>
        </SectionMessage>
      )}
      {draftState.data.stale && (
        <SectionMessage appearance="warning" title="This draft is out of date">
          <p>
            The active configuration changed after this draft was saved (for example, a policy proposal was
            activated). Activating it would undo those changes. Click Discard draft to start from the active
            configuration.
          </p>
        </SectionMessage>
      )}
      {actionError && <ErrorState error={actionError} />}
      {validation && <Issues result={validation} />}

      <label htmlFor="config-json">
        <strong>Configuration draft (JSON)</strong>
      </label>
      <TextArea
        id="config-json"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        minimumRows={20}
        maxHeight="60vh"
        isMonospaced
        isInvalid={parseError !== null}
        aria-describedby={parseError ? 'json-error' : undefined}
      />
      {parseError && (
        <p id="json-error" role="alert" style={{ color: 'var(--ds-text-danger, #AE2E24)' }}>
          JSON syntax error: {parseError}
        </p>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={save} isDisabled={busy !== null}>
          {busy === 'save' ? 'Saving…' : 'Save & validate'}
        </Button>
        <Button appearance="primary" onClick={activate} isDisabled={busy !== null}>
          {busy === 'activate' ? 'Activating…' : 'Activate configuration'}
        </Button>
        <Button
          appearance="subtle"
          onClick={async () => {
            await call('config.discardDraft');
            setNotice('Draft discarded. Showing the active configuration.');
            reload();
          }}
          isDisabled={busy !== null}
        >
          Discard draft
        </Button>
      </div>

      <section aria-labelledby="demo-h" style={{ display: 'grid', gap: 8 }}>
        <Heading size="small" as="h2" id="demo-h">
          Demo environment (NexaWork, synthetic data)
        </Heading>
        <p>
          The template loads a fictional organization (5 services, 8 teams) into the editor. Demo history adds
          one synthetic past incident and an open prevention action, which ReleaseGuard uses for recurrence
          warnings. Seeding only works while <code>organization.demoMode</code> is true.
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button onClick={loadTemplate} isDisabled={busy !== null}>
            Load NexaWork template
          </Button>
          <Button onClick={seedHistory} isDisabled={busy !== null}>
            Seed demo incident history
          </Button>
        </div>
      </section>

      <section aria-labelledby="diag">
        <Heading size="small" as="h2" id="diag">
          Platform diagnostics
        </Heading>
        <p>
          Checks that conditional writes and version checks behave as IncidentBridge expects on this site.
        </p>
        <Button onClick={selfTest} isDisabled={busy !== null}>
          {busy === 'selftest' ? 'Running…' : 'Run storage self-test'}
        </Button>
        {checks && (
          <ul>
            {checks.map((c) => (
              <li key={c.name}>
                <Lozenge appearance={c.passed ? 'success' : 'removed'}>{c.passed ? 'pass' : 'fail'}</Lozenge>{' '}
                {c.name} - <code>{c.detail}</code>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
