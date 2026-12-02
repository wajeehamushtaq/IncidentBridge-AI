import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import Textfield from '@atlaskit/textfield';
import { useEffect, useState } from 'react';
import { call, type ErrorDetail } from '../api';
import type { PostmortemView, PreventionAction } from '../incident-types';
import { card, muted, row, select } from '../styles';
import { useResource } from '../useResource';
import { ErrorState, Loading } from './States';

type ActionDraft = { id?: string; title: string; serviceId: string; requirement: string };
const toDraft = (a: PreventionAction): ActionDraft => ({
  id: a.id,
  title: a.title,
  serviceId: a.serviceId,
  requirement: a.releaseRequirement?.evidenceKind ?? '',
});

export function PostmortemPanel({
  incidentId,
  incidentVersion,
}: {
  incidentId: string;
  incidentVersion: number;
}) {
  const [state, reload] = useResource(() => call<PostmortemView>('postmortem.get', { incidentId }));
  const [view, setView] = useState<PostmortemView | null>(null);
  const [summary, setSummary] = useState('');
  const [impact, setImpact] = useState('');
  const [rootCause, setRootCause] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [actions, setActions] = useState<ActionDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(reload, [incidentVersion, reload]);
  const hydrate = (v: PostmortemView) => {
    setView(v);
    const pm = v.postmortem;
    if (pm) {
      setSummary(pm.summary);
      setImpact(pm.impact);
      setRootCause(pm.confirmedRootCause);
      setTags(pm.tags);
      setActions(pm.preventionActions.map(toDraft));
    }
  };
  useEffect(() => {
    if (state.status === 'ready') hydrate(state.data);
  }, [state]);

  if (!view) {
    return state.status === 'error' ? (
      <ErrorState error={state.error} onRetry={reload} />
    ) : (
      <Loading label="Loading postmortem…" />
    );
  }
  const pm = view.postmortem;
  if (!pm && !view.canGenerate && view.similar.length === 0 && view.recurring.length === 0) return null;
  const editable = !!pm && view.canEdit;

  const act = async (name: string, payload: Record<string, unknown>): Promise<PostmortemView | null> => {
    setBusy(true);
    setError(null);
    setSaved(false);
    const r = await call<PostmortemView>(name, payload);
    setBusy(false);
    if (r.ok) {
      hydrate(r.data);
      return r.data;
    }
    setError(r.error);
    return null;
  };
  const save = async () => {
    const r = await act('postmortem.update', {
      incidentId,
      expectedVersion: pm?.version,
      patch: {
        summary,
        impact,
        confirmedRootCause: rootCause,
        tags,
        preventionActions: actions
          .filter((a) => a.title.trim())
          .map((a) => ({
            ...(a.id ? { id: a.id } : {}),
            title: a.title,
            serviceId: a.serviceId,
            // Release requirements apply to future changes with the same tags as this incident.
            releaseRequirement: a.requirement ? { evidenceKind: a.requirement, tagsAny: tags } : null,
          })),
      },
    });
    if (r) setSaved(true);
    return r;
  };
  const publish = async () => {
    const r = await save();
    if (r?.postmortem) await act('postmortem.publish', { incidentId, expectedVersion: r.postmortem.version });
  };
  const setAction = (i: number, patch: Partial<ActionDraft>) =>
    setActions(actions.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <section style={{ ...card, display: 'grid', gap: 10 }} aria-labelledby="pm-h">
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="small" as="h3" id="pm-h">
          Postmortem and prevention
        </Heading>
        {pm && <Lozenge appearance={pm.status === 'PUBLISHED' ? 'success' : 'moved'}>{pm.status}</Lozenge>}
      </div>
      {error && <ErrorState error={error} />}
      {view.recurring.length > 0 && (
        <SectionMessage appearance="warning" title="Recurring pattern">
          <ul>
            {view.recurring.map((r) => (
              <li key={`${r.serviceId}-${r.tag}`}>
                {r.serviceId} · {r.tag}: {r.count} incidents in the last 180 days
              </li>
            ))}
          </ul>
        </SectionMessage>
      )}
      {view.similar.length > 0 && (
        <div>
          <strong>Similar past incidents</strong>
          <ul>
            {view.similar.map((s) => (
              <li key={s.postmortemId}>
                {s.title} <span style={muted}>similarity {Math.round(s.score * 100)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!pm && view.canGenerate && (
        <div>
          <p>Generate a structured draft from the recorded timeline, evidence, hypotheses and mitigation.</p>
          <Button
            appearance="primary"
            isDisabled={busy}
            onClick={() => void act('postmortem.generate', { incidentId })}
          >
            Generate postmortem draft
          </Button>
        </div>
      )}
      {pm && (
        <>
          <div>
            <strong>Hypotheses considered</strong>
            <ul>
              {pm.hypotheses.map((h) => (
                <li key={h.id}>
                  <Lozenge
                    appearance={
                      h.status === 'CONFIRMED' ? 'success' : h.status === 'REJECTED' ? 'removed' : 'default'
                    }
                  >
                    {h.status}
                  </Lozenge>{' '}
                  {h.title}
                </li>
              ))}
            </ul>
            {pm.mitigationSummary.length > 0 && (
              <p style={muted}>Mitigation: {pm.mitigationSummary.join(' · ')}</p>
            )}
            <p style={muted}>
              Detected {new Date(pm.detectedAt).toLocaleString()}
              {pm.restoredAt && ` · restored ${new Date(pm.restoredAt).toLocaleString()}`} ·{' '}
              {pm.timeline.length} timeline entries
            </p>
          </div>
          <label htmlFor="pm-root">Confirmed root cause *</label>
          <TextArea
            id="pm-root"
            value={rootCause}
            isReadOnly={!editable}
            onChange={(e) => setRootCause(e.currentTarget.value)}
          />
          <label htmlFor="pm-summary">Summary</label>
          <TextArea
            id="pm-summary"
            value={summary}
            isReadOnly={!editable}
            onChange={(e) => setSummary(e.currentTarget.value)}
          />
          <label htmlFor="pm-impact">Impact</label>
          <Textfield
            id="pm-impact"
            value={impact}
            isReadOnly={!editable}
            onChange={(e) => setImpact(e.currentTarget.value)}
          />
          <fieldset disabled={!editable}>
            <legend>Tags * (drive recurrence detection and release risk)</legend>
            <div style={row}>
              {view.allowedTags.map((t) => (
                <label key={t} style={{ ...row, marginRight: 10 }}>
                  <input
                    type="checkbox"
                    checked={tags.includes(t)}
                    onChange={() => setTags(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t])}
                  />
                  {t}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset disabled={!editable} style={{ display: 'grid', gap: 8 }}>
            <legend>
              Prevention actions * (each becomes a Jira task; open ones raise the release risk of the service)
            </legend>
            {actions.map((a, i) => (
              <div
                key={a.id ?? `new-${i}`}
                style={{
                  display: 'grid',
                  gap: 4,
                  borderLeft: '3px solid var(--ds-border, #DFE1E6)',
                  paddingLeft: 8,
                }}
              >
                <Textfield
                  aria-label="Prevention action"
                  value={a.title}
                  placeholder="e.g. Load-test pool limits before connection changes"
                  onChange={(e) => setAction(i, { title: e.currentTarget.value })}
                />
                <div style={row}>
                  <select
                    aria-label="Service"
                    style={select}
                    value={a.serviceId}
                    onChange={(e) => setAction(i, { serviceId: e.currentTarget.value })}
                  >
                    {view.services.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Release requirement"
                    style={select}
                    value={a.requirement}
                    onChange={(e) => setAction(i, { requirement: e.currentTarget.value })}
                  >
                    <option value="">No release requirement</option>
                    <option value="LOAD_TEST">Require load test for future releases</option>
                    <option value="QA_RESULT">Require QA result for future releases</option>
                    <option value="ROLLBACK_PLAN">Require rollback plan for future releases</option>
                  </select>
                  {a.requirement && <span style={muted}>for changes tagged: {tags.join(', ') || 'any'}</span>}
                  {pm.preventionActions.find((p) => p.id === a.id)?.status === 'DONE' && (
                    <Lozenge appearance="success">done</Lozenge>
                  )}
                </div>
              </div>
            ))}
            {editable && (
              <div>
                <Button
                  onClick={() =>
                    setActions([
                      ...actions,
                      { title: '', serviceId: view.services[0]?.id ?? '', requirement: '' },
                    ])
                  }
                >
                  Add prevention action
                </Button>
              </div>
            )}
          </fieldset>
          {editable && (
            <div style={row}>
              <Button isDisabled={busy} onClick={() => void save()}>
                Save draft
              </Button>
              {view.canPublish && (
                <Button appearance="primary" isDisabled={busy} onClick={() => void publish()}>
                  Publish postmortem
                </Button>
              )}
              {saved && <span style={muted}>Saved.</span>}
            </div>
          )}
          {pm.status === 'PUBLISHED' && (
            <p style={muted}>
              Published {pm.publishedAt && new Date(pm.publishedAt).toLocaleString()}. Prevention tasks appear
              under Team responsibilities. Release requirements were sent to administrators as policy
              proposals.
            </p>
          )}
        </>
      )}
    </section>
  );
}
