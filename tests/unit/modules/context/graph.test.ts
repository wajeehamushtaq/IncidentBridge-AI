import { describe, expect, it } from 'vitest';
import { parseLinkedWork } from '../../../../src/modules/context/application/teamwork-graph-parse';
import {
  buildContextGraph,
  computeImpact,
  type ContextInput,
} from '../../../../src/modules/context/domain/graph';
import type { Incident } from '../../../../src/modules/incident/domain/types';
import type { ServiceConfig } from '../../../../src/platform/configuration/schema';

const svc = (id: string, dependsOn: string[], o: Partial<ServiceConfig> = {}): ServiceConfig => ({
  id,
  name: id.toUpperCase(),
  tier: 1,
  customerFacing: false,
  ownerTeamId: `team-${id}`,
  ownerAccountIds: [],
  dependsOn,
  ...o,
});

// db <- booking <- checkout <- portal ; booking -> payments-provider (external)
const SERVICES: ServiceConfig[] = [
  svc('db', []),
  svc('payments-provider', [], { kind: 'EXTERNAL', ownerTeamId: 'team-payments' }),
  svc('booking', ['db', 'payments-provider'], {
    ownerAccountIds: ['owner-1'],
    runbooks: [{ title: 'Booking runbook', url: 'https://wiki.example/booking' }],
  }),
  svc('checkout', ['booking'], { customerFacing: true }),
  svc('portal', ['checkout'], { customerFacing: true, ownerTeamId: 'team-checkout' }),
];

describe('dependency impact', () => {
  it('walks downstream (may be affected) and upstream (candidate causes) with paths and hops', () => {
    const i = computeImpact(SERVICES, ['booking']);
    expect(i.downstream.map((d) => [d.serviceId, d.hops, d.path.join('>')])).toEqual([
      ['checkout', 1, 'booking>checkout'],
      ['portal', 2, 'booking>checkout>portal'],
    ]);
    expect(i.upstream.map((u) => [u.serviceId, u.external])).toEqual([
      ['db', false],
      ['payments-provider', true],
    ]);
    expect(i.teamsToNotify).toEqual(['team-booking', 'team-checkout']);
    expect(i.customerFacingImpact).toBe(true);
  });

  it('an outage of an external dependency propagates to every internal dependent', () => {
    const i = computeImpact(SERVICES, ['payments-provider']);
    expect(i.downstream.map((d) => d.serviceId)).toEqual(['booking', 'checkout', 'portal']);
    expect(i.teamsToNotify).toEqual(['team-payments', 'team-booking', 'team-checkout']);
  });

  it('handles unknown services and services without dependents', () => {
    const i = computeImpact(SERVICES, ['ghost']);
    expect(i).toMatchObject({ downstream: [], upstream: [], teamsToNotify: [], customerFacingImpact: false });
    expect(computeImpact(SERVICES, ['portal']).downstream).toEqual([]);
  });
});

const incident = (o: Partial<Incident> = {}): Incident => ({
  id: 'inc-1',
  title: 'Booking errors',
  description: '',
  severity: 'P1',
  status: 'INVESTIGATING',
  serviceIds: ['booking'],
  affectedServiceIds: ['booking', 'checkout', 'portal'],
  source: 'ALERT',
  dedupKey: null,
  alertCount: 1,
  alerts: [
    {
      alertId: 'a',
      signal: 'error_rate',
      serviceId: 'booking',
      value: 9,
      threshold: 2,
      summary: '',
      receivedAt: '',
    },
  ],
  evidence: [],
  suspectedCauses: [
    {
      id: 'deployment:d1',
      type: 'DEPLOYMENT',
      ref: 'd1',
      title: 'Deploy',
      confidence: 'HIGH',
      status: 'HYPOTHESIS',
      score: 0.8,
      supportingEvidence: ['e1'],
      contradictingEvidence: [],
    },
    {
      id: 'deployment:d2',
      type: 'DEPLOYMENT',
      ref: 'd2',
      title: 'Other deploy',
      confidence: 'LOW',
      status: 'REJECTED',
      score: 0.2,
      supportingEvidence: [],
      contradictingEvidence: [],
    },
  ],
  classification: 'DEPLOYMENT_CORRELATED',
  classificationReasons: [],
  commanderId: 'ic-1',
  businessImpact: { tier: 1, customerFacing: true, note: '' },
  detectedAt: '2026-12-07T10:00:00.000Z',
  createdBy: 'x',
  createdAt: '',
  updatedAt: '',
  closedAt: null,
  reopenCount: 0,
  recovery: null,
  verificationRounds: 0,
  version: 1,
  ...o,
});

const input = (o: Partial<ContextInput> = {}): ContextInput => ({
  incident: incident(),
  services: SERVICES,
  teams: [{ id: 'team-booking', name: 'Booking team', memberAccountIds: [] }],
  jiraProjectKey: 'NEX',
  deployments: [
    {
      deploymentId: 'd1',
      releaseId: 'r1',
      serviceId: 'booking',
      version: '2.4.0',
      phase: 'COMPLETED',
      startedAt: null,
      completedAt: '2026-12-07T09:50:00.000Z',
      unapproved: false,
      source: 'SIMULATOR',
      changes: {
        pullRequests: [{ id: 'PR-42', title: 'Tune pool', url: 'https://git.example/pr/42' }],
        commits: [{ sha: 'abcdef1234', message: 'pool size 10' }],
        migrations: [{ id: 'm-7', description: 'Add index', reversible: false }],
      },
    },
    {
      deploymentId: 'd2',
      releaseId: null,
      serviceId: 'db',
      version: '1.0',
      phase: 'COMPLETED',
      startedAt: null,
      completedAt: null,
      unapproved: true,
      source: 'SIMULATOR',
    },
  ],
  releases: [
    {
      id: 'r1',
      name: 'Booking 2.4',
      status: 'MONITORING',
      jiraIssues: [{ key: 'NEX-9', summary: 'Pool', status: 'Done' }],
    },
  ],
  tasks: [
    {
      id: 't1',
      teamId: 'team-booking',
      title: 'Investigate',
      status: 'OPEN',
      jiraIssueKey: 'NEX-1',
      acknowledged: true,
    },
  ],
  mitigations: [{ id: 'm1', type: 'ROLLBACK', status: 'APPROVED', description: 'Roll back' }],
  similar: [{ incidentId: 'old', postmortemId: 'pm-old', title: 'Pool exhaustion', score: 0.7 }],
  teamworkGraph: [],
  ...o,
});

const edge = (g: ReturnType<typeof buildContextGraph>, from: string, to: string) =>
  g.edges.find((e) => e.from === from && e.to === to);

describe('incident context graph', () => {
  it('connects the incident to services, owners, teams, runbooks and Jira coordination with a basis', () => {
    const g = buildContextGraph(input());
    expect(edge(g, 'incident:inc-1', 'service:booking')).toMatchObject({
      relation: 'OBSERVED_ON',
      basis: 'OBSERVED',
    });
    expect(edge(g, 'service:booking', 'service:checkout')).toMatchObject({
      relation: 'IMPACTS',
      basis: 'DERIVED',
    });
    expect(edge(g, 'service:booking', 'service:payments-provider')).toMatchObject({
      relation: 'DEPENDS_ON',
      basis: 'CONFIGURED',
    });
    expect(g.nodes.find((n) => n.id === 'service:payments-provider')?.type).toBe('EXTERNAL_DEPENDENCY');
    expect(edge(g, 'service:booking', 'team:team-booking')).toMatchObject({
      relation: 'OWNED_BY',
      basis: 'CONFIGURED',
    });
    expect(edge(g, 'service:booking', 'user:owner-1')?.relation).toBe('OWNER');
    expect(edge(g, 'incident:inc-1', 'user:ic-1')?.relation).toBe('COMMANDED_BY');
    expect(g.nodes.find((n) => n.type === 'RUNBOOK')).toMatchObject({ url: 'https://wiki.example/booking' });
    expect(edge(g, 'incident:inc-1', 'jira:NEX-1')).toMatchObject({
      relation: 'COORDINATED_IN',
      basis: 'OBSERVED',
    });
    expect(edge(g, 'jira:NEX-1', 'project:NEX')?.relation).toBe('IN_PROJECT');
    expect(edge(g, 'incident:inc-1', 'mitigation:m1')?.relation).toBe('MITIGATED_BY');
    expect(edge(g, 'incident:inc-1', 'postmortem:pm-old')).toMatchObject({
      relation: 'SIMILAR_TO',
      basis: 'DERIVED',
    });
  });

  it('never presents correlation as causation; rejected hypotheses get no cause edge', () => {
    let g = buildContextGraph(input());
    const suspected = edge(g, 'deployment:d1', 'incident:inc-1');
    expect(suspected).toMatchObject({ relation: 'SUSPECTED_CAUSE', basis: 'CORRELATED', confidence: 'HIGH' });
    expect(suspected?.evidence).toContain('Correlation is not causation');
    expect(edge(g, 'deployment:d2', 'incident:inc-1')).toBeUndefined();
    expect(g.answers.relatedChanges).toEqual([
      { deploymentId: 'd1', status: 'HYPOTHESIS', confidence: 'HIGH' },
      { deploymentId: 'd2', status: 'REJECTED', confidence: 'LOW' },
    ]);

    const confirmed = incident();
    confirmed.suspectedCauses[0] = {
      ...confirmed.suspectedCauses[0]!,
      status: 'CONFIRMED',
      decidedBy: 'dev-1',
      decisionNote: 'pool regression',
    };
    g = buildContextGraph(input({ incident: confirmed }));
    expect(edge(g, 'deployment:d1', 'incident:inc-1')).toMatchObject({
      relation: 'CONFIRMED_CAUSE',
      basis: 'CONFIRMED',
    });
  });

  it('labels pipeline changes (PRs, commits, migrations) as SIMULATED and links releases to their Jira issues', () => {
    const g = buildContextGraph(input());
    expect(edge(g, 'deployment:d1', 'pr:PR-42')).toMatchObject({ basis: 'SIMULATED' });
    expect(edge(g, 'deployment:d1', 'commit:abcdef1234')).toMatchObject({ basis: 'SIMULATED' });
    expect(edge(g, 'deployment:d1', 'migration:m-7')?.evidence).toContain('NOT reversible');
    expect(edge(g, 'release:r1', 'deployment:d1')?.relation).toBe('DEPLOYED_AS');
    expect(edge(g, 'release:r1', 'jira:NEX-9')?.relation).toBe('TRACKS');
    expect(g.answers).toMatchObject({
      affectedServices: ['booking', 'checkout', 'portal'],
      owningTeams: ['team-booking'],
      serviceOwners: ['owner-1'],
      connectedJiraIssues: ['NEX-9', 'NEX-1'],
      teamsToNotify: ['team-booking', 'team-checkout'],
      downstreamServices: ['checkout', 'portal'],
      similarIncidents: [{ incidentId: 'old', score: 0.7 }],
    });
  });

  it('attaches Teamwork Graph results only to Jira issues already in the graph', () => {
    const g = buildContextGraph(
      input({
        teamworkGraph: [
          {
            issueKey: 'NEX-9',
            pullRequests: [{ id: 'ari-pr', title: 'Real PR' }],
            deployments: [{ id: 'ari-d', name: 'prod #12' }],
          },
          { issueKey: 'OTHER-1', pullRequests: [{ id: 'x', title: 'x' }], deployments: [] },
        ],
      }),
    );
    expect(edge(g, 'jira:NEX-9', 'twg-pr:ari-pr')).toMatchObject({ basis: 'TEAMWORK_GRAPH' });
    expect(edge(g, 'jira:NEX-9', 'twg-dep:ari-d')?.relation).toBe('LINKED_DEPLOYMENT');
    expect(g.nodes.some((n) => n.id === 'twg-pr:x')).toBe(false);
    expect(g.nodes.find((n) => n.id === 'twg-pr:ari-pr')?.source).toBe('TEAMWORK_GRAPH');
  });

  it('bounds the graph size', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      id: `t${i}`,
      teamId: 'team-booking',
      title: 'x',
      status: 'OPEN',
      jiraIssueKey: `NEX-${i + 100}`,
      acknowledged: false,
    }));
    const g = buildContextGraph(input({ tasks: many }));
    expect(g.nodes.length).toBe(120);
    expect(
      g.edges.every((e) => g.nodes.some((n) => n.id === e.from) && g.nodes.some((n) => n.id === e.to)),
    ).toBe(true);
  });

  it('works without Jira mapping, releases or registry entries', () => {
    const g = buildContextGraph(
      input({
        jiraProjectKey: null,
        services: [],
        releases: [],
        incident: incident({ commanderId: null, serviceIds: ['unknown-x'] }),
      }),
    );
    expect(g.nodes.find((n) => n.id === 'service:unknown-x')?.attributes.registered).toBe(false);
    expect(g.nodes.some((n) => n.type === 'JIRA_PROJECT')).toBe(false);
  });
});

describe('Teamwork Graph response parsing', () => {
  it('keeps valid nodes, sanitizes titles and drops non-https URLs and malformed nodes', () => {
    const r = parseLinkedWork('NEX-1', {
      pullRequests: {
        edges: [
          {
            node: {
              id: 'pr-1',
              title: 'Fix token: abc123-not-a-real-secret',
              url: 'https://bitbucket.org/x/pr/1',
            },
          },
          { node: { id: 'pr-2', url: 'javascript:alert(1)' } },
          { node: null },
          { node: { title: 'no id' } },
        ],
      },
      deployments: { edges: [{ node: { id: 'd-1', displayName: 'prod #7', url: 'http://insecure' } }] },
    });
    expect(r.pullRequests).toHaveLength(2);
    expect(r.pullRequests[0]?.url).toBe('https://bitbucket.org/x/pr/1');
    expect(r.pullRequests[0]?.title).toBe('Fix [REDACTED]'); // secret-like text is redacted before display
    expect(r.pullRequests[1]).toEqual({ id: 'pr-2', title: 'Pull request' });
    expect(r.deployments).toEqual([{ id: 'd-1', name: 'prod #7' }]);
    expect(parseLinkedWork('NEX-2', undefined)).toEqual({
      issueKey: 'NEX-2',
      pullRequests: [],
      deployments: [],
    });
  });
});
