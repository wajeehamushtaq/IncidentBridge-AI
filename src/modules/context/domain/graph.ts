/**
 * Incident Context Graph (docs/specifications/context-graph.md). Pure: builds nodes and edges from data the
 * caller already loaded through authorized services. Every edge states its *basis* and the evidence behind it,
 * so a correlation is never presented as a confirmed cause (CLAUDE.md rule 11).
 */
import type { ServiceConfig, TeamConfig } from '../../../platform/configuration/schema';
import type { DeploymentRecord, Incident } from '../../incident/domain/types';

export const NODE_TYPES = [
  'INCIDENT',
  'SERVICE',
  'EXTERNAL_DEPENDENCY',
  'TEAM',
  'USER',
  'DEPLOYMENT',
  'RELEASE',
  'PULL_REQUEST',
  'COMMIT',
  'MIGRATION',
  'JIRA_ISSUE',
  'JIRA_PROJECT',
  'RUNBOOK',
  'POSTMORTEM',
  'MITIGATION',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/**
 * Why an edge exists:
 * - CONFIGURED: the admin's service/team registry; OBSERVED: recorded by IncidentBridge (alerts, tasks, mitigations);
 * - CORRELATED: a hypothesis from deployment correlation (NOT a cause); CONFIRMED: a human confirmed it;
 * - DERIVED: computed (dependency impact, similarity); SIMULATED: from simulated pipeline/monitoring data;
 * - TEAMWORK_GRAPH: returned by the Atlassian Teamwork Graph API for the current user.
 */
export type EdgeBasis =
  'CONFIGURED' | 'OBSERVED' | 'CORRELATED' | 'CONFIRMED' | 'DERIVED' | 'SIMULATED' | 'TEAMWORK_GRAPH';

export type NodeSource = 'INCIDENTBRIDGE' | 'CONFIGURATION' | 'JIRA' | 'SIMULATOR' | 'TEAMWORK_GRAPH';

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  source: NodeSource;
  /** Jira issue key (opened in Jira) or an https URL (runbooks, PRs). */
  jiraKey?: string;
  url?: string;
  attributes: Record<string, string | number | boolean | null>;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  basis: EdgeBasis;
  /** Human-readable evidence for the connection. */
  evidence: string;
  confidence?: 'LOW' | 'MEDIUM' | 'HIGH';
}

export type SourceStatus = 'AVAILABLE' | 'EMPTY' | 'UNAVAILABLE' | 'NOT_CONFIGURED';
export interface SourceReport {
  source: string;
  status: SourceStatus;
  detail: string;
}

export interface ImpactEntry {
  serviceId: string;
  hops: number;
  /** Dependency path from an observed service, e.g. [booking-api, customer-portal]. */
  path: string[];
  ownerTeamId: string | null;
  customerFacing: boolean;
  external: boolean;
}

export interface ServiceImpact {
  observed: string[];
  /** Services that (transitively) depend on an observed service: they may be affected. */
  downstream: ImpactEntry[];
  /** Services the observed services (transitively) depend on: candidate upstream causes. */
  upstream: ImpactEntry[];
  /** Owner teams of observed and downstream services, observed first. */
  teamsToNotify: string[];
  customerFacingImpact: boolean;
}

/** Breadth-first dependency impact with paths (deterministic: services in registry order). */
export function computeImpact(
  services: readonly ServiceConfig[],
  observed: readonly string[],
): ServiceImpact {
  const byId = new Map(services.map((s) => [s.id, s]));
  const entry = (id: string, path: string[]): ImpactEntry => {
    const s = byId.get(id);
    return {
      serviceId: id,
      hops: path.length - 1,
      path,
      ownerTeamId: s?.ownerTeamId ?? null,
      customerFacing: s?.customerFacing ?? false,
      external: s?.kind === 'EXTERNAL',
    };
  };
  const walk = (next: (id: string) => string[]) => {
    const seen = new Set(observed);
    const out: ImpactEntry[] = [];
    const queue: string[][] = observed.map((o) => [o]);
    while (queue.length > 0) {
      const path = queue.shift() as string[];
      for (const n of next(path.at(-1) as string)) {
        if (seen.has(n)) continue;
        seen.add(n);
        out.push(entry(n, [...path, n]));
        queue.push([...path, n]);
      }
    }
    return out;
  };
  const downstream = walk((id) => services.filter((s) => s.dependsOn.includes(id)).map((s) => s.id));
  const upstream = walk((id) => byId.get(id)?.dependsOn ?? []);
  const teams: string[] = [];
  for (const id of [...observed, ...downstream.map((d) => d.serviceId)]) {
    const t = byId.get(id)?.ownerTeamId;
    if (t && !teams.includes(t)) teams.push(t);
  }
  return {
    observed: [...observed],
    downstream,
    upstream,
    teamsToNotify: teams,
    customerFacingImpact: [...observed, ...downstream.map((d) => d.serviceId)].some(
      (id) => byId.get(id)?.customerFacing === true,
    ),
  };
}

export interface ContextInput {
  incident: Incident;
  services: readonly ServiceConfig[];
  teams: readonly TeamConfig[];
  jiraProjectKey: string | null;
  deployments: readonly DeploymentRecord[];
  releases: readonly {
    id: string;
    name: string;
    status: string;
    jiraIssues: { key: string; summary: string; status: string }[];
  }[];
  tasks: readonly {
    id: string;
    teamId: string;
    title: string;
    status: string;
    jiraIssueKey: string | null;
    acknowledged: boolean;
  }[];
  mitigations: readonly { id: string; type: string; status: string; description: string }[];
  similar: readonly { incidentId: string; postmortemId: string; title: string; score: number }[];
  /** Results from the Teamwork Graph adapter, keyed by Jira issue key. */
  teamworkGraph: readonly {
    issueKey: string;
    pullRequests: { id: string; title: string; url?: string; status?: string }[];
    deployments: { id: string; name: string; url?: string; state?: string; environment?: string }[];
  }[];
}

export interface ContextGraph {
  incidentId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  impact: ServiceImpact;
  answers: ContextAnswers;
}

export interface ContextAnswers {
  affectedServices: string[];
  owningTeams: string[];
  serviceOwners: string[];
  relatedChanges: {
    deploymentId: string;
    status: 'HYPOTHESIS' | 'CONFIRMED' | 'REJECTED' | 'RECENT';
    confidence: string | null;
  }[];
  connectedJiraIssues: string[];
  runbooks: { serviceId: string; title: string; url: string }[];
  teamsToNotify: string[];
  downstreamServices: string[];
  similarIncidents: { incidentId: string; score: number }[];
}

const MAX_NODES = 120;

export function buildContextGraph(input: ContextInput): ContextGraph {
  const { incident } = input;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const svcById = new Map(input.services.map((s) => [s.id, s]));
  const teamById = new Map(input.teams.map((t) => [t.id, t]));
  const node = (n: GraphNode) => {
    if (!nodes.has(n.id) && nodes.size < MAX_NODES) nodes.set(n.id, n);
    return nodes.has(n.id);
  };
  const edge = (e: Omit<GraphEdge, 'id'>) => {
    if (!nodes.has(e.from) || !nodes.has(e.to)) return;
    const id = `${e.from}|${e.relation}|${e.to}`;
    if (!edges.has(id)) edges.set(id, { id, ...e });
  };
  const incId = `incident:${incident.id}`;
  node({
    id: incId,
    type: 'INCIDENT',
    label: incident.title,
    source: 'INCIDENTBRIDGE',
    attributes: {
      severity: incident.severity,
      status: incident.status,
      classification: incident.classification,
      detectedAt: incident.detectedAt,
      recovery: incident.recovery?.monitor?.status ?? incident.recovery?.status ?? null,
    },
  });

  const impact = computeImpact(input.services, incident.serviceIds);
  const serviceNode = (id: string) => {
    const s = svcById.get(id);
    return node({
      id: `service:${id}`,
      type: s?.kind === 'EXTERNAL' ? 'EXTERNAL_DEPENDENCY' : 'SERVICE',
      label: s?.name ?? id,
      source: s ? 'CONFIGURATION' : 'INCIDENTBRIDGE',
      attributes: {
        serviceId: id,
        tier: s?.tier ?? null,
        customerFacing: s?.customerFacing ?? null,
        registered: !!s,
      },
    });
  };

  // Observed, downstream (impact) and upstream (dependency) services.
  for (const id of incident.serviceIds) {
    serviceNode(id);
    const alerts = incident.alerts.filter((a) => a.serviceId === id).length;
    edge({
      from: incId,
      to: `service:${id}`,
      relation: 'OBSERVED_ON',
      basis: 'OBSERVED',
      evidence: alerts > 0 ? `${alerts} alert(s) on this service` : 'Named when the incident was declared',
    });
  }
  for (const d of impact.downstream) {
    serviceNode(d.serviceId);
    edge({
      from: `service:${d.path.at(-2)}`,
      to: `service:${d.serviceId}`,
      relation: 'IMPACTS',
      basis: 'DERIVED',
      evidence: `${d.serviceId} depends on ${d.path.at(-2)} (registry); may be affected (${d.hops} hop${d.hops > 1 ? 's' : ''})`,
    });
  }
  for (const u of impact.upstream) {
    serviceNode(u.serviceId);
    edge({
      from: `service:${u.path.at(-2)}`,
      to: `service:${u.serviceId}`,
      relation: 'DEPENDS_ON',
      basis: 'CONFIGURED',
      evidence: `${u.path.at(-2)} depends on ${u.serviceId} in the service registry`,
    });
  }

  // Ownership: teams and owners of every service shown.
  const owners = new Set<string>();
  for (const id of [
    ...incident.serviceIds,
    ...impact.downstream.map((d) => d.serviceId),
    ...impact.upstream.map((u) => u.serviceId),
  ]) {
    const s = svcById.get(id);
    if (!s) continue;
    const team = teamById.get(s.ownerTeamId);
    if (
      node({
        id: `team:${s.ownerTeamId}`,
        type: 'TEAM',
        label: team?.name ?? s.ownerTeamId,
        source: 'CONFIGURATION',
        attributes: { teamId: s.ownerTeamId, notify: impact.teamsToNotify.includes(s.ownerTeamId) },
      })
    ) {
      edge({
        from: `service:${id}`,
        to: `team:${s.ownerTeamId}`,
        relation: 'OWNED_BY',
        basis: 'CONFIGURED',
        evidence: `Registry: ${s.name} is owned by ${team?.name ?? s.ownerTeamId}`,
      });
    }
    if (incident.serviceIds.includes(id)) {
      for (const a of s.ownerAccountIds) {
        owners.add(a);
        node({
          id: `user:${a}`,
          type: 'USER',
          label: a,
          source: 'CONFIGURATION',
          attributes: { accountId: a, role: 'Service owner' },
        });
        edge({
          from: `service:${id}`,
          to: `user:${a}`,
          relation: 'OWNER',
          basis: 'CONFIGURED',
          evidence: `Registered owner of ${s.name}`,
        });
      }
    }
    for (const rb of s.runbooks ?? []) {
      node({
        id: `runbook:${rb.url}`,
        type: 'RUNBOOK',
        label: rb.title,
        source: 'CONFIGURATION',
        url: rb.url,
        attributes: { serviceId: id },
      });
      edge({
        from: `service:${id}`,
        to: `runbook:${rb.url}`,
        relation: 'DOCUMENTED_BY',
        basis: 'CONFIGURED',
        evidence: `Runbook configured for ${s.name}`,
      });
    }
  }
  if (incident.commanderId) {
    node({
      id: `user:${incident.commanderId}`,
      type: 'USER',
      label: incident.commanderId,
      source: 'INCIDENTBRIDGE',
      attributes: { accountId: incident.commanderId, role: 'Incident commander' },
    });
    edge({
      from: incId,
      to: `user:${incident.commanderId}`,
      relation: 'COMMANDED_BY',
      basis: 'OBSERVED',
      evidence: 'Assigned at triage',
    });
  }

  // Deployments: hypotheses from correlation, confirmed/rejected by humans, plus other recent deployments.
  const causes = new Map(
    incident.suspectedCauses.filter((c) => c.type === 'DEPLOYMENT' && c.ref).map((c) => [c.ref as string, c]),
  );
  const relatedChanges: ContextAnswers['relatedChanges'] = [];
  for (const d of input.deployments) {
    const cause = causes.get(d.deploymentId);
    const dId = `deployment:${d.deploymentId}`;
    node({
      id: dId,
      type: 'DEPLOYMENT',
      label: `${svcById.get(d.serviceId)?.name ?? d.serviceId} ${d.version}`,
      source: 'SIMULATOR',
      attributes: {
        deploymentId: d.deploymentId,
        phase: d.phase,
        completedAt: d.completedAt,
        environment: d.environment ?? 'production',
        unapproved: d.unapproved,
        simulated: true,
      },
    });
    edge({
      from: dId,
      to: `service:${d.serviceId}`,
      relation: 'DEPLOYED_TO',
      basis: 'SIMULATED',
      evidence: `Deployment event (${d.phase}) from the simulated pipeline`,
    });
    if (cause && cause.status !== 'REJECTED') {
      edge({
        from: dId,
        to: incId,
        relation: cause.status === 'CONFIRMED' ? 'CONFIRMED_CAUSE' : 'SUSPECTED_CAUSE',
        basis: cause.status === 'CONFIRMED' ? 'CONFIRMED' : 'CORRELATED',
        confidence: cause.confidence,
        evidence:
          cause.status === 'CONFIRMED'
            ? `Confirmed by ${cause.decidedBy ?? 'a person'}${cause.decisionNote ? `: ${cause.decisionNote}` : ''}`
            : `Hypothesis (${cause.confidence}): ${cause.supportingEvidence.length} supporting, ${cause.contradictingEvidence.length} contradicting evidence item(s). Correlation is not causation.`,
      });
    }
    relatedChanges.push({
      deploymentId: d.deploymentId,
      status: cause ? cause.status : 'RECENT',
      confidence: cause?.confidence ?? null,
    });
    for (const pr of d.changes?.pullRequests ?? []) {
      node({
        id: `pr:${pr.id}`,
        type: 'PULL_REQUEST',
        label: pr.title,
        source: 'SIMULATOR',
        ...(pr.url ? { url: pr.url } : {}),
        attributes: {
          id: pr.id,
          author: pr.author ?? null,
          repository: pr.repository ?? null,
          simulated: true,
        },
      });
      edge({
        from: dId,
        to: `pr:${pr.id}`,
        relation: 'CONTAINS_CHANGE',
        basis: 'SIMULATED',
        evidence: 'Listed in the deployment event (simulated pipeline)',
      });
    }
    for (const c of d.changes?.commits ?? []) {
      node({
        id: `commit:${c.sha}`,
        type: 'COMMIT',
        label: `${c.sha.slice(0, 7)} ${c.message}`,
        source: 'SIMULATOR',
        attributes: { sha: c.sha, simulated: true },
      });
      edge({
        from: dId,
        to: `commit:${c.sha}`,
        relation: 'CONTAINS_CHANGE',
        basis: 'SIMULATED',
        evidence: 'Listed in the deployment event (simulated pipeline)',
      });
    }
    for (const m of d.changes?.migrations ?? []) {
      node({
        id: `migration:${m.id}`,
        type: 'MIGRATION',
        label: m.description,
        source: 'SIMULATOR',
        attributes: { id: m.id, reversible: m.reversible, simulated: true },
      });
      edge({
        from: dId,
        to: `migration:${m.id}`,
        relation: 'RUNS_MIGRATION',
        basis: 'SIMULATED',
        evidence: `Database migration ${m.reversible ? '(reversible)' : '(NOT reversible)'} in the deployment event`,
      });
    }
    if (d.releaseId) {
      const r = input.releases.find((x) => x.id === d.releaseId);
      node({
        id: `release:${d.releaseId}`,
        type: 'RELEASE',
        label: r?.name ?? d.releaseId,
        source: 'INCIDENTBRIDGE',
        attributes: { releaseId: d.releaseId, status: r?.status ?? null },
      });
      edge({
        from: `release:${d.releaseId}`,
        to: dId,
        relation: 'DEPLOYED_AS',
        basis: 'OBSERVED',
        evidence: 'Deployment event references this release',
      });
      for (const j of r?.jiraIssues ?? []) {
        node({
          id: `jira:${j.key}`,
          type: 'JIRA_ISSUE',
          label: `${j.key} ${j.summary}`,
          source: 'JIRA',
          jiraKey: j.key,
          attributes: { status: j.status, origin: 'Linked to the release' },
        });
        edge({
          from: `release:${d.releaseId}`,
          to: `jira:${j.key}`,
          relation: 'TRACKS',
          basis: 'OBSERVED',
          evidence: 'Jira issue linked to the release (verified in Jira when linked)',
        });
      }
    }
  }

  // Coordination: real Jira tasks created for the incident.
  if (input.jiraProjectKey) {
    node({
      id: `project:${input.jiraProjectKey}`,
      type: 'JIRA_PROJECT',
      label: input.jiraProjectKey,
      source: 'CONFIGURATION',
      attributes: { key: input.jiraProjectKey },
    });
  }
  for (const t of input.tasks) {
    if (!t.jiraIssueKey) continue;
    node({
      id: `jira:${t.jiraIssueKey}`,
      type: 'JIRA_ISSUE',
      label: `${t.jiraIssueKey} ${t.title}`,
      source: 'JIRA',
      jiraKey: t.jiraIssueKey,
      attributes: {
        status: t.status,
        teamId: t.teamId,
        acknowledged: t.acknowledged,
        origin: 'Response task',
      },
    });
    edge({
      from: incId,
      to: `jira:${t.jiraIssueKey}`,
      relation: 'COORDINATED_IN',
      basis: 'OBSERVED',
      evidence: 'Response task created in Jira by IncidentBridge',
    });
    edge({
      from: `jira:${t.jiraIssueKey}`,
      to: `team:${t.teamId}`,
      relation: 'ASSIGNED_TO_TEAM',
      basis: 'OBSERVED',
      evidence: `Response policy assigned it to ${teamById.get(t.teamId)?.name ?? t.teamId}`,
    });
    if (input.jiraProjectKey)
      edge({
        from: `jira:${t.jiraIssueKey}`,
        to: `project:${input.jiraProjectKey}`,
        relation: 'IN_PROJECT',
        basis: 'OBSERVED',
        evidence: 'Created in the configured Jira project',
      });
  }
  for (const m of input.mitigations) {
    node({
      id: `mitigation:${m.id}`,
      type: 'MITIGATION',
      label: `${m.type}: ${m.description}`.slice(0, 120),
      source: 'INCIDENTBRIDGE',
      attributes: { status: m.status, type: m.type },
    });
    edge({
      from: incId,
      to: `mitigation:${m.id}`,
      relation: 'MITIGATED_BY',
      basis: 'OBSERVED',
      evidence: `Mitigation proposal (${m.status})`,
    });
  }
  for (const s of input.similar) {
    node({
      id: `postmortem:${s.postmortemId}`,
      type: 'POSTMORTEM',
      label: s.title,
      source: 'INCIDENTBRIDGE',
      attributes: { incidentId: s.incidentId, similarity: s.score },
    });
    edge({
      from: incId,
      to: `postmortem:${s.postmortemId}`,
      relation: 'SIMILAR_TO',
      basis: 'DERIVED',
      evidence: `Similarity ${s.score} (shared services and tags). Similar is not the same cause.`,
    });
  }

  // Teamwork Graph (current user's permissions).
  for (const r of input.teamworkGraph) {
    const from = `jira:${r.issueKey}`;
    if (!nodes.has(from)) continue;
    for (const pr of r.pullRequests) {
      node({
        id: `twg-pr:${pr.id}`,
        type: 'PULL_REQUEST',
        label: pr.title,
        source: 'TEAMWORK_GRAPH',
        ...(pr.url ? { url: pr.url } : {}),
        attributes: { status: pr.status ?? null },
      });
      edge({
        from,
        to: `twg-pr:${pr.id}`,
        relation: 'LINKED_PULL_REQUEST',
        basis: 'TEAMWORK_GRAPH',
        evidence: `Linked to ${r.issueKey} in Atlassian Teamwork Graph`,
      });
    }
    for (const dep of r.deployments) {
      node({
        id: `twg-dep:${dep.id}`,
        type: 'DEPLOYMENT',
        label: dep.name,
        source: 'TEAMWORK_GRAPH',
        ...(dep.url ? { url: dep.url } : {}),
        attributes: { state: dep.state ?? null, environment: dep.environment ?? null },
      });
      edge({
        from,
        to: `twg-dep:${dep.id}`,
        relation: 'LINKED_DEPLOYMENT',
        basis: 'TEAMWORK_GRAPH',
        evidence: `Linked to ${r.issueKey} in Atlassian Teamwork Graph`,
      });
    }
  }

  const all = [...nodes.values()];
  return {
    incidentId: incident.id,
    nodes: all,
    edges: [...edges.values()],
    impact,
    answers: {
      affectedServices: [...incident.serviceIds, ...impact.downstream.map((d) => d.serviceId)],
      owningTeams: [
        ...new Set(
          incident.serviceIds.map((id) => svcById.get(id)?.ownerTeamId).filter((x): x is string => !!x),
        ),
      ],
      serviceOwners: [...owners],
      relatedChanges,
      connectedJiraIssues: all.filter((n) => n.type === 'JIRA_ISSUE').map((n) => n.jiraKey as string),
      runbooks: all
        .filter((n) => n.type === 'RUNBOOK')
        .map((n) => ({ serviceId: String(n.attributes.serviceId), title: n.label, url: n.url as string })),
      teamsToNotify: impact.teamsToNotify,
      downstreamServices: impact.downstream.map((d) => d.serviceId),
      similarIncidents: input.similar.map((s) => ({ incidentId: s.incidentId, score: s.score })),
    },
  };
}
