/**
 * Organizational Context bounded context: assembles the Incident Context Graph from authorized sources.
 * Read-only. Every source reports its own status, so a missing source is visible (UNKNOWN), never silently empty.
 */
import { assertAuthorized } from '../../../platform/authorization/authorize';
import type { ActorContext } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type { EntityQuery, TransactionalStore, Clock } from '../../../shared/ports';
import { AppError } from '../../../shared/result';
import { DEPLOYMENT_ENTITY, type IncidentService } from '../../incident/application/incident-service';
import { dependenciesOf } from '../../incident/domain/severity';
import type { DeploymentRecord } from '../../incident/domain/types';
import type { LearningService } from '../../learning/application/learning-service';
import type { MitigationService } from '../../mitigation/application/mitigation-service';
import type { OrchestrationService } from '../../orchestration/application/orchestration-service';
import { RELEASE_ENTITY } from '../../release/application/release-service';
import type { Release } from '../../release/domain/types';
import { buildContextGraph, type ContextGraph, type ContextInput, type SourceReport } from '../domain/graph';
import type { TeamworkGraphGateway } from './ports';

const MAX_DEPLOYMENTS = 8;
const MAX_TWG_ISSUES = 5;

export interface ContextServiceDeps {
  incidents: Pick<IncidentService, 'get'>;
  orchestration: Pick<OrchestrationService, 'listForIncident'>;
  mitigations: Pick<MitigationService, 'listForIncident'>;
  learning: Pick<LearningService, 'get'>;
  store: TransactionalStore;
  query: EntityQuery;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  clock: Clock;
}

export type ContextGraphView = ContextGraph & { sources: SourceReport[]; generatedAt: string };

export class ContextService {
  constructor(private readonly deps: ContextServiceDeps) {}

  async forIncident(
    actor: ActorContext,
    incidentId: string,
    teamworkGraph: TeamworkGraphGateway | null = null,
  ): Promise<ContextGraphView> {
    assertAuthorized(actor, 'context.get');
    const view = await this.deps.incidents.get(actor, incidentId); // also checks incident.get
    const active = await this.deps.config.getActive();
    if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured yet.');
    const { incident } = view;
    const sources: SourceReport[] = [
      {
        source: 'Service and team registry',
        status: active.config.services.length ? 'AVAILABLE' : 'EMPTY',
        detail: `Configuration v${active.version}: ${active.config.services.length} services, ${active.config.teams.length} teams.`,
      },
    ];

    // Deployments: the correlated ones, plus recent ones on observed services and their dependencies.
    const deployments = new Map(view.relatedDeployments.map((d) => [d.deploymentId, d]));
    const windowStart = Date.parse(incident.detectedAt) - active.config.windows.correlationMinutes * 60_000;
    const candidates = [
      ...new Set([...incident.serviceIds, ...dependenciesOf(active.config.services, incident.serviceIds)]),
    ];
    const pages = await Promise.all(
      candidates.map((s) =>
        this.deps.query.list<DeploymentRecord>(DEPLOYMENT_ENTITY, {
          index: 'by-service-updated',
          partition: [s],
          limit: 5,
          sort: 'DESC',
        }),
      ),
    );
    for (const d of pages.flatMap((p) => p.items.map((i) => i.payload))) {
      const t = Date.parse(d.completedAt ?? d.startedAt ?? '');
      if (Number.isFinite(t) && t >= windowStart && t <= Date.parse(incident.detectedAt) + 60 * 60_000) {
        deployments.set(d.deploymentId, d);
      }
    }
    const deps = [...deployments.values()].slice(0, MAX_DEPLOYMENTS);
    sources.push({
      source: 'Deployments (simulated CI/CD pipeline)',
      status: deps.length ? 'AVAILABLE' : 'EMPTY',
      detail: deps.length
        ? `${deps.length} deployment(s) in the correlation window (${active.config.windows.correlationMinutes} min).`
        : 'No deployment recorded in the correlation window.',
    });

    const releaseIds = [...new Set(deps.map((d) => d.releaseId).filter((x): x is string => !!x))];
    const releases = (
      await Promise.all(releaseIds.map((id) => this.deps.store.getEntity<Release>(RELEASE_ENTITY, id)))
    ).flatMap((r) =>
      r
        ? [
            {
              id: r.payload.id,
              name: r.payload.name,
              status: r.payload.status,
              jiraIssues: r.payload.jiraIssues,
            },
          ]
        : [],
    );

    const tasks = await this.optional(sources, 'Jira response tasks', async () => {
      const { tasks } = await this.deps.orchestration.listForIncident(actor, incidentId);
      return tasks.map((t) => ({
        id: t.id,
        teamId: t.teamId,
        title: t.title,
        status: t.status,
        jiraIssueKey: t.jiraIssueKey,
        acknowledged: t.acknowledgedAt !== null,
      }));
    });
    const mitigations = await this.optional(sources, 'Mitigations', async () =>
      (await this.deps.mitigations.listForIncident(actor, incidentId)).map(({ proposal: p }) => ({
        id: p.id,
        type: p.type,
        status: p.status,
        description: p.description,
      })),
    );
    const similar = await this.optional(sources, 'Published postmortems (similar incidents)', async () =>
      (await this.deps.learning.get(actor, incidentId)).similar.map((s) => ({
        incidentId: s.incidentId,
        postmortemId: s.postmortemId,
        title: s.title,
        score: s.score,
      })),
    );

    let twg: ContextInput['teamworkGraph'] = [];
    const issueKeys = [
      ...new Set([
        ...releases.flatMap((r) => r.jiraIssues.map((j) => j.key)),
        ...tasks.map((t) => t.jiraIssueKey).filter((k): k is string => !!k),
      ]),
    ].slice(0, MAX_TWG_ISSUES);
    if (!teamworkGraph) {
      sources.push({
        source: 'Atlassian Teamwork Graph',
        status: 'NOT_CONFIGURED',
        detail: 'Not called in this environment.',
      });
    } else if (issueKeys.length === 0) {
      sources.push({
        source: 'Atlassian Teamwork Graph',
        status: 'EMPTY',
        detail: 'No Jira issues are connected to this incident yet, so there is nothing to look up.',
      });
    } else {
      try {
        const r = await teamworkGraph.linkedWork(issueKeys);
        twg = r.results;
        sources.push({ source: 'Atlassian Teamwork Graph', status: r.status, detail: r.detail });
      } catch (err) {
        sources.push({
          source: 'Atlassian Teamwork Graph',
          status: 'UNAVAILABLE',
          detail: err instanceof Error ? err.message.slice(0, 200) : 'Request failed.',
        });
      }
    }

    const graph = buildContextGraph({
      incident,
      services: active.config.services,
      teams: active.config.teams,
      jiraProjectKey: active.config.jira?.projectKey ?? null,
      deployments: deps,
      releases,
      tasks,
      mitigations,
      similar,
      teamworkGraph: twg,
    });
    return { ...graph, sources, generatedAt: this.deps.clock.now().toISOString() };
  }

  /** Loads an optional source; a failure is reported (UNAVAILABLE) instead of failing the whole graph. */
  private async optional<T>(sources: SourceReport[], name: string, load: () => Promise<T[]>): Promise<T[]> {
    try {
      const items = await load();
      sources.push({
        source: name,
        status: items.length ? 'AVAILABLE' : 'EMPTY',
        detail: `${items.length} item(s).`,
      });
      return items;
    } catch (err) {
      sources.push({
        source: name,
        status: 'UNAVAILABLE',
        detail: err instanceof AppError ? err.message : 'Could not be loaded.',
      });
      return [];
    }
  }
}
