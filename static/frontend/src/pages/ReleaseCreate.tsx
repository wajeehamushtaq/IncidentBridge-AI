import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import SectionMessage from '@atlaskit/section-message';
import TextArea from '@atlaskit/textarea';
import Textfield from '@atlaskit/textfield';
import { useState, type FormEvent } from 'react';
import { call, type ErrorDetail } from '../api';
import { ErrorState, Loading } from '../components/States';
import type { FormOptions, ReleaseView } from '../release-types';
import { card, muted, row, select } from '../styles';
import { useResource } from '../useResource';

const triState = (v: string): boolean | null => (v === 'yes' ? true : v === 'no' ? false : null);
const splitList = (v: string) =>
  v
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

export function ReleaseCreate({
  onCreated,
  onCancel,
}: {
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const [options, reload] = useResource(() => call<FormOptions>('release.formOptions'));
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [services, setServices] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [complexity, setComplexity] = useState('UNKNOWN');
  const [migration, setMigration] = useState('unknown');
  const [reversible, setReversible] = useState('unknown');
  const [suites, setSuites] = useState('regression');
  const [jiraKeys, setJiraKeys] = useState('');
  const [plannedStart, setPlannedStart] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorDetail | null>(null);

  if (options.status === 'loading') return <Loading label="Loading form…" />;
  if (options.status === 'error') return <ErrorState error={options.error} onRetry={reload} />;
  if (!options.data.canCreate) {
    return <ErrorState error={{ code: 'FORBIDDEN', message: 'Your role cannot create releases.' }} />;
  }

  const toggle = (list: string[], set: (v: string[]) => void, v: string) =>
    set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await call<ReleaseView>('release.create', {
      name,
      description,
      serviceIds: services,
      jiraIssueKeys: splitList(jiraKeys),
      tags,
      changeProfile: {
        complexity,
        hasDbMigration: triState(migration),
        dbMigrationReversible: triState(migration) === true ? triState(reversible) : null,
        requiredQaSuites: splitList(suites).map((s) => s.toLowerCase()),
      },
      plannedStart: plannedStart ? new Date(plannedStart).toISOString() : null,
    });
    setBusy(false);
    if (r.ok) onCreated(r.data.release.id);
    else setError(r.error);
  };

  return (
    <form
      onSubmit={submit}
      style={{ display: 'grid', gap: 16, maxWidth: 760 }}
      aria-labelledby="new-release-h"
    >
      <Heading size="medium" as="h2" id="new-release-h">
        New release candidate
      </Heading>
      <SectionMessage appearance="information">
        <p>
          Anything you leave as <strong>Not declared</strong> is assessed as unknown, which adds risk. It is
          never treated as safe.
        </p>
      </SectionMessage>
      {error && <ErrorState error={error} />}

      <div>
        <label htmlFor="rel-name">Name *</label>
        <Textfield
          id="rel-name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          isRequired
          maxLength={120}
        />
      </div>
      <div>
        <label htmlFor="rel-desc">Description</label>
        <TextArea
          id="rel-desc"
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
          maxLength={2000}
        />
      </div>

      <fieldset style={card}>
        <legend>Services changed *</legend>
        {options.data.services.length === 0 && (
          <p style={muted}>No services registered. Ask an administrator.</p>
        )}
        <div style={row}>
          {options.data.services.map((s) => (
            <label key={s.id} style={{ ...row, marginRight: 12 }}>
              <input
                type="checkbox"
                checked={services.includes(s.id)}
                onChange={() => toggle(services, setServices, s.id)}
              />
              {s.name} <span style={muted}>(tier {s.tier})</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset style={card}>
        <legend>Change tags</legend>
        <p style={muted}>Tags are matched against past incidents to detect recurring risk.</p>
        <div style={row}>
          {options.data.tags.map((t) => (
            <label key={t} style={{ ...row, marginRight: 12 }}>
              <input type="checkbox" checked={tags.includes(t)} onChange={() => toggle(tags, setTags, t)} />
              {t}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset style={{ ...card, display: 'grid', gap: 12 }}>
        <legend>Change profile</legend>
        <label style={row}>
          Complexity
          <select style={select} value={complexity} onChange={(e) => setComplexity(e.currentTarget.value)}>
            <option value="UNKNOWN">Not declared</option>
            <option value="LOW">Low</option>
            <option value="MEDIUM">Medium</option>
            <option value="HIGH">High</option>
          </select>
        </label>
        <label style={row}>
          Database migration
          <select style={select} value={migration} onChange={(e) => setMigration(e.currentTarget.value)}>
            <option value="unknown">Not declared</option>
            <option value="no">No</option>
            <option value="yes">Yes</option>
          </select>
        </label>
        {migration === 'yes' && (
          <label style={row}>
            Migration reversible
            <select style={select} value={reversible} onChange={(e) => setReversible(e.currentTarget.value)}>
              <option value="unknown">Not confirmed</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        )}
        <div>
          <label htmlFor="rel-suites">Required QA suites (comma-separated)</label>
          <Textfield id="rel-suites" value={suites} onChange={(e) => setSuites(e.currentTarget.value)} />
        </div>
        <div>
          <label htmlFor="rel-start">Planned deployment</label>
          <Textfield
            id="rel-start"
            type="datetime-local"
            value={plannedStart}
            onChange={(e) => setPlannedStart(e.currentTarget.value)}
          />
        </div>
      </fieldset>

      <div>
        <label htmlFor="rel-jira">Linked Jira issues (e.g. NEX-12, NEX-15)</label>
        <Textfield id="rel-jira" value={jiraKeys} onChange={(e) => setJiraKeys(e.currentTarget.value)} />
        <p style={muted}>
          Issues are checked with your Jira permissions. You can only link issues you can see.
        </p>
      </div>

      <div style={row}>
        <Button type="submit" appearance="primary" isDisabled={busy || !name || services.length === 0}>
          {busy ? 'Creating…' : 'Create release'}
        </Button>
        <Button appearance="subtle" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
