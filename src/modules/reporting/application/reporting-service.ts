/**
 * Reliability Impact Dashboard: loads recorded data through the entity indexes and computes metrics (read-only).
 * Bounded: at most MAX_INCIDENTS incidents and MAX_RELEASES releases (most recently updated first). When a bound is
 * hit the report says so (`truncated`), so a partial number is never presented as complete.
 */
import { assertAuthorized } from '../../../platform/authorization/authorize';
import type { ActorContext } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type { Clock, EntityQuery } from '../../../shared/ports';
import { AppError } from '../../../shared/result';
import { DEPLOYMENT_ENTITY, INCIDENT_ENTITY } from '../../incident/application/incident-service';
import type { DeploymentRecord, Incident } from '../../incident/domain/types';
import { TASK_ENTITY } from '../../orchestration/application/orchestration-service';
import type { ResponseTask, TaskStatus } from '../../orchestration/domain/tasks';
import { RELEASE_ENTITY } from '../../release/application/release-service';
import type { Release } from '../../release/domain/types';
import { computeReport, type DashboardFilters, type ReliabilityReport } from '../domain/metrics';

const MAX_INCIDENTS = 500;
const MAX_RELEASES = 300;
const MAX_TASKS_PER_STATUS = 300;
const MAX_DEPLOYMENTS_PER_SERVICE = 100;
const PAGE = 100;
const TASK_STATUSES: TaskStatus[] = ['PENDING_CREATE', 'OPEN', 'IN_PROGRESS', 'DONE', 'ORPHANED', 'FAILED'];

export class ReportingService {
  constructor(
    private readonly deps: {
      query: EntityQuery;
      config: { getActive(): Promise<ActiveConfiguration | undefined> };
      clock: Clock;
    },
  ) {}

  async dashboard(
    actor: ActorContext,
    f: DashboardFilters,
  ): Promise<
    ReliabilityReport & {
      generatedAt: string;
      configVersion: number;
      options: { services: { id: string; name: string }[]; teams: { id: string; name: string }[] };
    }
  > {
    assertAuthorized(actor, 'dashboard.get');
    if (Date.parse(f.from) >= Date.parse(f.to)) {
      throw new AppError('VALIDATION_ERROR', 'The start of the date range must be before its end.');
    }
    const active = await this.deps.config.getActive();
    if (!active) throw new AppError('PRECONDITION_FAILED', 'IncidentBridge is not configured yet.');
    const services = active.config.services;

    const [incidents, releases, tasks, deployments] = await Promise.all([
      this.all<Incident>(INCIDENT_ENTITY, { index: 'by-updated' }, MAX_INCIDENTS),
      this.all<Release>(RELEASE_ENTITY, { index: 'by-updated' }, MAX_RELEASES),
      Promise.all(
        TASK_STATUSES.map((s) =>
          this.all<ResponseTask>(
            TASK_ENTITY,
            { index: 'by-status-updated', partition: [s] },
            MAX_TASKS_PER_STATUS,
          ),
        ),
      ),
      Promise.all(
        services.map((s) =>
          this.all<DeploymentRecord>(
            DEPLOYMENT_ENTITY,
            { index: 'by-service-updated', partition: [s.id] },
            MAX_DEPLOYMENTS_PER_SERVICE,
          ),
        ),
      ),
    ]);
    const report = computeReport(
      {
        incidents: incidents.items,
        releases: releases.items,
        tasks: tasks.flatMap((t) => t.items),
        deployments: deployments.flatMap((d) => d.items),
        services,
        truncated:
          incidents.truncated ||
          releases.truncated ||
          tasks.some((t) => t.truncated) ||
          deployments.some((d) => d.truncated),
      },
      f,
    );
    return {
      ...report,
      generatedAt: this.deps.clock.now().toISOString(),
      configVersion: active.version,
      options: {
        services: services.map((s) => ({ id: s.id, name: s.name })),
        teams: active.config.teams.map((t) => ({ id: t.id, name: t.name })),
      },
    };
  }

  private async all<P>(
    entity: string,
    o: { index: string; partition?: string[] },
    max: number,
  ): Promise<{ items: P[]; truncated: boolean }> {
    const items: P[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.deps.query.list<P>(entity, {
        ...o,
        limit: Math.min(PAGE, max - items.length),
        sort: 'DESC',
        ...(cursor ? { cursor } : {}),
      });
      items.push(...page.items.map((i) => i.payload));
      cursor = page.cursor;
    } while (cursor && items.length < max);
    return { items, truncated: !!cursor };
  }
}
