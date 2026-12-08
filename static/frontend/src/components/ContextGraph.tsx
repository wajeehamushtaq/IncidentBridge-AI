/**
 * Incident Context Graph: interactive graph + accessible list view of how an incident connects to services,
 * teams, people, changes, Jira work and documentation. Every connection shows its basis and evidence.
 */
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import { view as bridgeView } from '@forge/bridge';
import { useEffect, useMemo, useState } from 'react';
import { call } from '../api';
import { card, muted, row, table, td, th } from '../styles';
import { useResource } from '../useResource';
import { ErrorState, Loading } from './States';

export interface GraphNode {
  id: string;
  type: string;
  label: string;
  source: 'INCIDENTBRIDGE' | 'CONFIGURATION' | 'JIRA' | 'SIMULATOR' | 'TEAMWORK_GRAPH';
  jiraKey?: string;
  url?: string;
  attributes: Record<string, string | number | boolean | null>;
}
export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  basis: 'CONFIGURED' | 'OBSERVED' | 'CORRELATED' | 'CONFIRMED' | 'DERIVED' | 'SIMULATED' | 'TEAMWORK_GRAPH';
  evidence: string;
  confidence?: string;
}
export interface ContextGraphView {
  incidentId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  sources: {
    source: string;
    status: 'AVAILABLE' | 'EMPTY' | 'UNAVAILABLE' | 'NOT_CONFIGURED';
    detail: string;
  }[];
  answers: {
    affectedServices: string[];
    owningTeams: string[];
    serviceOwners: string[];
    relatedChanges: { deploymentId: string; status: string; confidence: string | null }[];
    connectedJiraIssues: string[];
    runbooks: { serviceId: string; title: string; url: string }[];
    teamsToNotify: string[];
    downstreamServices: string[];
    similarIncidents: { incidentId: string; score: number }[];
  };
  generatedAt: string;
}

const TYPE_STYLE: Record<string, { color: string; label: string; ring: number }> = {
  INCIDENT: { color: 'var(--ds-background-danger-bold, #C9372C)', label: 'Incident', ring: 0 },
  SERVICE: { color: 'var(--ds-background-brand-bold, #0C66E4)', label: 'Service', ring: 1 },
  EXTERNAL_DEPENDENCY: {
    color: 'var(--ds-background-accent-orange-bolder, #C25100)',
    label: 'External dependency',
    ring: 1,
  },
  DEPLOYMENT: { color: 'var(--ds-background-accent-purple-bolder, #6E5DC6)', label: 'Deployment', ring: 1 },
  MITIGATION: { color: 'var(--ds-background-accent-teal-bolder, #1D7F8C)', label: 'Mitigation', ring: 1 },
  TEAM: { color: 'var(--ds-background-accent-green-bolder, #1F845A)', label: 'Team', ring: 2 },
  USER: { color: 'var(--ds-background-accent-lime-bolder, #4C6B1F)', label: 'Person', ring: 2 },
  RELEASE: { color: 'var(--ds-background-accent-magenta-bolder, #AE4787)', label: 'Release', ring: 2 },
  PULL_REQUEST: {
    color: 'var(--ds-background-accent-purple-bolder, #6E5DC6)',
    label: 'Pull request',
    ring: 2,
  },
  COMMIT: { color: 'var(--ds-background-accent-gray-bolder, #626F86)', label: 'Commit', ring: 2 },
  MIGRATION: { color: 'var(--ds-background-accent-red-bolder, #C9372C)', label: 'DB migration', ring: 2 },
  JIRA_ISSUE: { color: 'var(--ds-background-brand-bold, #0C66E4)', label: 'Jira issue', ring: 2 },
  JIRA_PROJECT: { color: 'var(--ds-background-neutral-bold, #44546F)', label: 'Jira project', ring: 2 },
  RUNBOOK: { color: 'var(--ds-background-accent-yellow-bolder, #946F00)', label: 'Runbook', ring: 2 },
  POSTMORTEM: {
    color: 'var(--ds-background-accent-gray-bolder, #626F86)',
    label: 'Past postmortem',
    ring: 2,
  },
};
const BASIS: Record<
  GraphEdge['basis'],
  {
    label: string;
    dash: string;
    appearance: 'success' | 'inprogress' | 'moved' | 'default' | 'new' | 'removed';
  }
> = {
  CONFIRMED: { label: 'Confirmed by a person', dash: '', appearance: 'success' },
  OBSERVED: { label: 'Observed', dash: '', appearance: 'inprogress' },
  CONFIGURED: { label: 'Configured', dash: '', appearance: 'default' },
  CORRELATED: { label: 'Correlated (hypothesis)', dash: '6 4', appearance: 'moved' },
  DERIVED: { label: 'Derived', dash: '2 3', appearance: 'default' },
  SIMULATED: { label: 'Simulated source', dash: '1 3', appearance: 'new' },
  TEAMWORK_GRAPH: { label: 'Teamwork Graph', dash: '', appearance: 'inprogress' },
};
const SOURCE_APPEARANCE = {
  AVAILABLE: 'success',
  EMPTY: 'default',
  UNAVAILABLE: 'removed',
  NOT_CONFIGURED: 'default',
} as const;

const W = 760;
const H = 520;
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Deterministic radial layout: incident in the centre, then two rings grouped by node type. */
export function layout(nodes: GraphNode[]): Map<string, { x: number; y: number }> {
  const pos = new Map<string, { x: number; y: number }>();
  const rings: GraphNode[][] = [[], [], []];
  const order = Object.keys(TYPE_STYLE);
  for (const n of [...nodes].sort(
    (a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.id.localeCompare(b.id),
  )) {
    rings[TYPE_STYLE[n.type]?.ring ?? 2]?.push(n);
  }
  const radius = [0, 140, 235];
  rings.forEach((ring, r) =>
    ring.forEach((n, i) => {
      const angle =
        (2 * Math.PI * i) / Math.max(ring.length, 1) -
        Math.PI / 2 +
        (r === 2 ? Math.PI / Math.max(ring.length, 1) : 0);
      pos.set(n.id, {
        x: W / 2 + (radius[r] ?? 235) * Math.cos(angle),
        y: H / 2 + (radius[r] ?? 235) * Math.sin(angle) * 0.9,
      });
    }),
  );
  return pos;
}

export function ContextGraph({ incidentId, version }: { incidentId: string; version: number }) {
  const [state, reload] = useResource(() => call<ContextGraphView>('context.get', { incidentId }));
  const [mode, setMode] = useState<'graph' | 'list'>('graph');
  const [selected, setSelected] = useState<string | null>(null);
  const [siteUrl, setSiteUrl] = useState<string | null>(null);
  useEffect(reload, [version, reload]);
  useEffect(() => {
    bridgeView
      .getContext()
      .then((c) => setSiteUrl((c as { siteUrl?: string }).siteUrl ?? null))
      .catch(() => setSiteUrl(null));
  }, []);
  const data = state.status === 'ready' ? state.data : null;
  const pos = useMemo(() => (data ? layout(data.nodes) : new Map()), [data]);

  const nodeById = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const name = (id: string) => nodeById.get(id)?.label ?? id;
  const link = (n: GraphNode) =>
    n.jiraKey && siteUrl
      ? `${siteUrl}/browse/${n.jiraKey}`
      : n.url && /^https:\/\//.test(n.url)
        ? n.url
        : null;

  return (
    <section style={{ ...card, display: 'grid', gap: 12 }} aria-labelledby="ctx-h">
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <Heading size="small" as="h3" id="ctx-h">
          Incident context graph
        </Heading>
        <span style={row} role="group" aria-label="View">
          <Button
            appearance={mode === 'graph' ? 'primary' : 'default'}
            onClick={() => setMode('graph')}
            aria-pressed={mode === 'graph'}
          >
            Graph
          </Button>
          <Button
            appearance={mode === 'list' ? 'primary' : 'default'}
            onClick={() => setMode('list')}
            aria-pressed={mode === 'list'}
          >
            List
          </Button>
          <Button onClick={reload}>Refresh</Button>
        </span>
      </div>
      {state.status === 'loading' && <Loading label="Building the context graph…" />}
      {state.status === 'error' && <ErrorState error={state.error} onRetry={reload} />}
      {data && (
        <>
          <Answers data={data} name={name} />
          {mode === 'graph' ? (
            <div
              style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 3fr) minmax(220px, 1fr)' }}
            >
              <svg
                viewBox={`0 0 ${W} ${H}`}
                style={{ width: '100%', height: 'auto', maxHeight: 560 }}
                role="group"
                aria-label={`Context graph with ${data.nodes.length} nodes and ${data.edges.length} connections. Use the list view for a table.`}
              >
                {data.edges.map((e) => {
                  const a = pos.get(e.from);
                  const b = pos.get(e.to);
                  if (!a || !b) return null;
                  const active = selected === e.from || selected === e.to;
                  return (
                    <line
                      key={e.id}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke={
                        e.basis === 'CONFIRMED'
                          ? 'var(--ds-border-success, #22A06B)'
                          : e.basis === 'CORRELATED'
                            ? 'var(--ds-border-warning, #E56910)'
                            : 'var(--ds-border, #8590A2)'
                      }
                      strokeWidth={active ? 2.5 : 1.2}
                      strokeOpacity={selected && !active ? 0.25 : 0.9}
                      strokeDasharray={BASIS[e.basis].dash}
                    />
                  );
                })}
                {data.nodes.map((n) => {
                  const p = pos.get(n.id);
                  if (!p) return null;
                  const style = TYPE_STYLE[n.type] ?? TYPE_STYLE.COMMIT!;
                  const isSel = selected === n.id;
                  return (
                    <g
                      key={n.id}
                      transform={`translate(${p.x},${p.y})`}
                      role="button"
                      tabIndex={0}
                      aria-label={`${style.label}: ${n.label}${n.source === 'SIMULATOR' ? ' (simulated)' : ''}`}
                      aria-pressed={isSel}
                      onClick={() => setSelected(isSel ? null : n.id)}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          setSelected(isSel ? null : n.id);
                        }
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <circle
                        r={n.type === 'INCIDENT' ? 22 : 12}
                        fill={style.color}
                        stroke={isSel ? 'var(--ds-border-focused, #388BFF)' : 'var(--ds-surface, #FFFFFF)'}
                        strokeWidth={isSel ? 4 : 2}
                        strokeDasharray={n.source === 'SIMULATOR' ? '3 2' : ''}
                      />
                      <text
                        y={n.type === 'INCIDENT' ? 36 : 26}
                        textAnchor="middle"
                        fontSize={11}
                        fill="var(--ds-text, #172B4D)"
                      >
                        {trunc(n.type === 'INCIDENT' ? 'Incident' : n.label, 22)}
                      </text>
                    </g>
                  );
                })}
              </svg>
              <NodeDetails
                node={selected ? (nodeById.get(selected) ?? null) : null}
                edges={data.edges}
                name={name}
                link={link}
              />
            </div>
          ) : (
            <EdgeList data={data} name={name} />
          )}
          <Legend />
          <details>
            <summary>Data sources ({data.sources.length})</summary>
            <ul style={{ display: 'grid', gap: 4, paddingLeft: 16 }}>
              {data.sources.map((s) => (
                <li key={s.source}>
                  <Lozenge appearance={SOURCE_APPEARANCE[s.status]}>{s.status.replace('_', ' ')}</Lozenge>{' '}
                  <strong>{s.source}</strong> <span style={muted}>{s.detail}</span>
                </li>
              ))}
            </ul>
          </details>
          <p style={muted}>
            Built {new Date(data.generatedAt).toLocaleTimeString()} from data you are allowed to see. Dashed
            lines are hypotheses or simulated sources; only a person can confirm a cause.
          </p>
        </>
      )}
    </section>
  );
}

function Answers({ data, name }: { data: ContextGraphView; name: (id: string) => string }) {
  const a = data.answers;
  const svc = (id: string) => name(`service:${id}`);
  const team = (id: string) => name(`team:${id}`);
  const items: [string, string][] = [
    ['Affected services', a.affectedServices.map(svc).join(', ') || 'Unknown'],
    ['Owning teams', a.owningTeams.map(team).join(', ') || 'None registered'],
    ['Teams to notify', a.teamsToNotify.map(team).join(', ') || 'None'],
    ['Downstream impact', a.downstreamServices.map(svc).join(', ') || 'No registered dependents'],
    [
      'Possibly related changes',
      a.relatedChanges.length
        ? a.relatedChanges
            .map(
              (c) =>
                `${name(`deployment:${c.deploymentId}`)} (${c.status === 'RECENT' ? 'recent, not correlated' : c.status.toLowerCase()}${c.confidence ? `, ${c.confidence.toLowerCase()} confidence` : ''})`,
            )
            .join('; ')
        : 'None in the correlation window',
    ],
    ['Connected Jira issues', a.connectedJiraIssues.join(', ') || 'None yet'],
    ['Runbooks', a.runbooks.map((r) => r.title).join(', ') || 'None configured'],
    [
      'Similar past incidents',
      a.similarIncidents.map((s) => `${s.incidentId} (${s.score})`).join(', ') || 'None found',
    ],
  ];
  return (
    <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 12px', margin: 0 }}>
      {items.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt style={{ fontWeight: 600 }}>{k}</dt>
          <dd style={{ margin: 0 }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function NodeDetails({
  node,
  edges,
  name,
  link,
}: {
  node: GraphNode | null;
  edges: GraphEdge[];
  name: (id: string) => string;
  link: (n: GraphNode) => string | null;
}) {
  if (!node)
    return (
      <p style={muted}>
        Select a node (click, or Tab then Enter) to see its details and the evidence for each connection.
      </p>
    );
  const related = edges.filter((e) => e.from === node.id || e.to === node.id);
  const href = link(node);
  return (
    <aside aria-live="polite" style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
      <strong>{node.label}</strong>
      <span style={row}>
        <Lozenge>{TYPE_STYLE[node.type]?.label ?? node.type}</Lozenge>
        <Lozenge
          appearance={
            node.source === 'SIMULATOR' ? 'new' : node.source === 'TEAMWORK_GRAPH' ? 'inprogress' : 'default'
          }
        >
          {node.source === 'SIMULATOR' ? 'Simulated' : node.source.replace('_', ' ').toLowerCase()}
        </Lozenge>
      </span>
      {href && (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {node.jiraKey ? `Open ${node.jiraKey} in Jira` : 'Open resource'}
        </a>
      )}
      <ul style={{ ...muted, paddingLeft: 16, margin: 0 }}>
        {Object.entries(node.attributes)
          .filter(([, v]) => v !== null && v !== '')
          .map(([k, v]) => (
            <li key={k}>
              {k}: {String(v)}
            </li>
          ))}
      </ul>
      <strong>Connections ({related.length})</strong>
      <ul style={{ paddingLeft: 16, margin: 0, display: 'grid', gap: 4 }}>
        {related.map((e) => (
          <li key={e.id}>
            {e.relation.replace(/_/g, ' ').toLowerCase()} {e.from === node.id ? '→' : '←'}{' '}
            {trunc(name(e.from === node.id ? e.to : e.from), 40)}{' '}
            <Lozenge appearance={BASIS[e.basis].appearance}>{BASIS[e.basis].label}</Lozenge>
            <div style={muted}>{e.evidence}</div>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function EdgeList({ data, name }: { data: ContextGraphView; name: (id: string) => string }) {
  return (
    <table style={table}>
      <caption style={{ ...muted, textAlign: 'left' }}>
        All {data.edges.length} connections, with the basis and evidence for each.
      </caption>
      <thead>
        <tr>
          <th style={th}>From</th>
          <th style={th}>Relation</th>
          <th style={th}>To</th>
          <th style={th}>Basis</th>
          <th style={th}>Evidence</th>
        </tr>
      </thead>
      <tbody>
        {data.edges.map((e) => (
          <tr key={e.id}>
            <td style={td}>{name(e.from)}</td>
            <td style={td}>{e.relation.replace(/_/g, ' ').toLowerCase()}</td>
            <td style={td}>{name(e.to)}</td>
            <td style={td}>
              <Lozenge appearance={BASIS[e.basis].appearance}>{BASIS[e.basis].label}</Lozenge>
              {e.confidence && <span style={muted}> {e.confidence.toLowerCase()} confidence</span>}
            </td>
            <td style={{ ...td, ...muted }}>{e.evidence}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Legend() {
  return (
    <div style={{ ...row, ...muted }} aria-label="Legend">
      {Object.entries(BASIS).map(([k, b]) => (
        <span key={k} style={row}>
          <svg width={28} height={6} aria-hidden="true">
            <line
              x1={0}
              x2={28}
              y1={3}
              y2={3}
              stroke="var(--ds-border-bold, #758195)"
              strokeWidth={2}
              strokeDasharray={b.dash}
            />
          </svg>
          {b.label}
        </span>
      ))}
    </div>
  );
}
