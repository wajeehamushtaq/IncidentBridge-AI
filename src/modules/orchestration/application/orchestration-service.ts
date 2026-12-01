/**
 * Team Orchestrator application service (docs/specifications/team-orchestrator.md).
 * - planFor(): pure planning plus strongly consistent existence checks (no duplicates even when index queries lag).
 * - createJiraIssues(): idempotent side effect run by the queue consumer (adopt by label, else create).
 * - sync(): mirrors Jira status back (acknowledgement, done, deleted issues become ORPHANED).
 */
import type { CommandRunner } from '../../../platform/application/command-runner';
import { assertAuthorized } from '../../../platform/authorization/authorize';
import { SIMULATOR_ACTOR, type ActorContext } from '../../../platform/authorization/roles';
import type { ActiveConfiguration } from '../../../platform/configuration/configuration-service';
import type { AnyNewEvent } from '../../../platform/events/registry';
import type {
  Clock,
  EntityQuery,
  EntityRecord,
  EntityWrite,
  TransactionalStore,
} from '../../../shared/ports';
import { AppError } from '../../../shared/result';
import { sanitizeText } from '../../../shared/text';
import type { Incident } from '../../incident/domain/types';
import { applyJiraStatus, computeBlockers, planTasks, type ResponseTask } from '../domain/tasks';
import { TransientJiraError, type JiraTaskGateway } from './ports';

export const TASK_ENTITY = 'tasks';
const MAX_SYNC = 50;
type NewEvt = Omit<AnyNewEvent, 'correlationId' | 'actor'>;

export const toTaskRecord = (t: ResponseTask): EntityRecord<ResponseTask> => ({
  version: t.version,
  updatedAt: t.updatedAt,
  payload: t,
  incidentId: t.incidentId,
  teamId: t.teamId,
  status: t.status,
});

export const taskWrite = (t: ResponseTask, previousVersion: number | null): EntityWrite => ({
  entityName: TASK_ENTITY,
  key: t.id,
  record: toTaskRecord(t),
  expectedVersion: previousVersion,
});

export const tasksPlannedEvent = (incidentId: string, taskIds: string[], version: number): NewEvt =>
  ({
    key: 'ResponseTasksPlanned@1',
    aggregateType: 'Incident',
    aggregateId: incidentId,
    aggregateVersion: version,
    payload: { incidentId, taskIds },
  }) as NewEvt;

export interface OrchestrationDeps {
  runner: CommandRunner;
  store: TransactionalStore;
  query: EntityQuery;
  jira: JiraTaskGateway;
  config: { getActive(): Promise<ActiveConfiguration | undefined> };
  clock: Clock;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
  /** Called after a task reaches DONE (e.g. Continuous Learning marks a prevention action complete). */
  onTaskDone?: (task: ResponseTask) => Promise<void>;
}

export class OrchestrationService {
  constructor(private readonly deps: OrchestrationDeps) {}

  /** New tasks for an incident (version 1). Callers include the writes in their own unit of work. */
  async planFor(
    incident: Incident,
    active: ActiveConfiguration,
  ): Promise<{ writes: EntityWrite[]; events: NewEvt[] }> {
    if (incident.status === 'DETECTED' || incident.status === 'CLOSED') return { writes: [], events: [] };
    const candidates = planTasks(incident, active.config, new Set(), this.deps.clock.now());
    if (candidates.length === 0) return { writes: [], events: [] };
    const existing = await Promise.all(candidates.map((t) => this.deps.store.getEntity(TASK_ENTITY, t.id)));
    const fresh = candidates.filter((_, i) => !existing[i]).map((t) => ({ ...t, version: 1 }));
    if (fresh.length === 0) return { writes: [], events: [] };
    return {
      writes: fresh.map((t) => taskWrite(t, null)),
      events: [
        tasksPlannedEvent(
          incident.id,
          fresh.map((t) => t.id),
          incident.version + 1,
        ),
      ],
    };
  }

  async listForIncident(actor: ActorContext, incidentId: string) {
    assertAuthorized(actor, 'incident.get');
    const tasks = await this.tasksOf(incidentId);
    return { tasks, blockers: computeBlockers(tasks) };
  }

  /** Idempotent Jira issue creation for PENDING_CREATE tasks. Throws TransientJiraError if any task should be retried. */
  async createJiraIssues(
    taskIds: string[],
  ): Promise<{ created: string[]; adopted: string[]; failed: string[] }> {
    const active = await this.deps.config.getActive();
    const result = { created: [] as string[], adopted: [] as string[], failed: [] as string[] };
    let transient = false;
    const done: ResponseTask[] = [];

    for (const id of taskIds) {
      const rec = await this.deps.store.getEntity<ResponseTask>(TASK_ENTITY, id);
      if (!rec) continue;
      const task = rec.payload;
      if (task.status !== 'PENDING_CREATE') {
        done.push(task);
        continue;
      }
      const now = this.deps.clock.now();
      if (!active?.config.jira) {
        await this.save(
          task,
          { ...task, lastError: 'No Jira project mapping is configured.', updatedAt: now.toISOString() },
          null,
        );
        result.failed.push(id);
        continue;
      }
      try {
        const existingKey = await this.deps.jira.findByLabel(task.idempotencyLabel);
        const key =
          existingKey ??
          (
            await this.deps.jira.createIssue({
              projectKey: active.config.jira.projectKey,
              issueTypeName: active.config.jira.taskIssueTypeName,
              summary: task.title,
              description: `${task.instructions}\n\nIncidentBridge incident ${task.incidentId} · team ${task.teamId}.`,
              labels: [active.config.jira.label, task.idempotencyLabel],
              assigneeAccountId: task.assigneeAccountId,
            })
          ).key;
        const next: ResponseTask = {
          ...task,
          status: 'OPEN',
          jiraIssueKey: key,
          lastError: null,
          attempts: task.attempts + 1,
          updatedAt: now.toISOString(),
        };
        await this.save(task, next, {
          key: 'ResponseTaskAssigned@1',
          aggregateType: 'Incident',
          aggregateId: task.incidentId,
          aggregateVersion: next.version + 1,
          payload: { incidentId: task.incidentId, taskId: task.id, teamId: task.teamId, jiraIssueKey: key },
        } as NewEvt);
        (existingKey ? result.adopted : result.created).push(id);
        done.push({ ...next, version: task.version + 1 });
      } catch (err) {
        transient ||= err instanceof TransientJiraError;
        const message = sanitizeText(err instanceof Error ? err.message : String(err), 300);
        await this.save(
          task,
          { ...task, attempts: task.attempts + 1, lastError: message, updatedAt: now.toISOString() },
          null,
        ).catch(() => undefined);
        result.failed.push(id);
        this.deps.log?.('jira task creation failed', { action: 'tasks.create', error: message });
      }
    }

    if (active?.config.jira) await this.linkDependencies(done, active.config.jira.linkTypeName);
    if (transient)
      throw new TransientJiraError(`Jira temporarily unavailable for ${result.failed.length} task(s).`);
    return result;
  }

  /** Mirrors Jira status for one incident (manual "Sync with Jira") and retries pending creations. */
  async syncIncident(actor: ActorContext, incidentId: string) {
    assertAuthorized(actor, 'incident.syncTasks');
    await this.syncTasks(await this.tasksOf(incidentId));
    return this.listForIncident(actor, incidentId);
  }

  /** Scheduled reconcile: pending creations and status of non-final tasks (bounded). */
  async reconcile(): Promise<{ synced: number }> {
    const statuses = ['PENDING_CREATE', 'OPEN', 'IN_PROGRESS'] as const;
    const pages = await Promise.all(
      statuses.map((s) =>
        this.deps.query.list<ResponseTask>(TASK_ENTITY, {
          index: 'by-status-updated',
          partition: [s],
          limit: MAX_SYNC,
          sort: 'DESC',
        }),
      ),
    );
    const tasks = pages.flatMap((p) => p.items.map((i) => i.payload)).slice(0, MAX_SYNC);
    await this.syncTasks(tasks);
    return { synced: tasks.length };
  }

  private async syncTasks(tasks: ResponseTask[]) {
    const pending = tasks.filter((t) => t.status === 'PENDING_CREATE').map((t) => t.id);
    if (pending.length > 0) await this.createJiraIssues(pending).catch(() => undefined);
    const linked = tasks.filter((t) => t.jiraIssueKey && ['OPEN', 'IN_PROGRESS', 'DONE'].includes(t.status));
    if (linked.length === 0) return;
    const statuses = await this.deps.jira.getStatuses(linked.map((t) => t.jiraIssueKey as string));
    const now = this.deps.clock.now();
    for (const t of linked) {
      const rec = await this.deps.store.getEntity<ResponseTask>(TASK_ENTITY, t.id);
      if (!rec) continue;
      const current = rec.payload;
      const next = applyJiraStatus(current, statuses.get(current.jiraIssueKey as string) ?? null, now);
      if (next === current) continue;
      const event: NewEvt | null =
        !current.acknowledgedAt && next.acknowledgedAt
          ? ({
              key: 'ResponseTaskAcknowledged@1',
              aggregateType: 'Incident',
              aggregateId: t.incidentId,
              aggregateVersion: current.version + 1,
              payload: {
                incidentId: t.incidentId,
                taskId: t.id,
                jiraIssueKey: current.jiraIssueKey ?? '',
                status: next.status,
              },
            } as NewEvt)
          : null;
      const saved = await this.save(current, next, event).then(
        () => true,
        (err: unknown) => {
          if (!(err instanceof AppError && err.code === 'CONFLICT')) throw err;
          return false;
        },
      );
      if (saved && next.status === 'DONE' && current.status !== 'DONE' && this.deps.onTaskDone) {
        await this.deps.onTaskDone(next).catch((err: unknown) =>
          this.deps.log?.('onTaskDone failed', {
            action: 'tasks.done',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  }

  private async linkDependencies(tasks: ResponseTask[], linkTypeName: string) {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    for (const t of tasks) {
      if (t.linked || !t.jiraIssueKey || t.dependsOn.length === 0) continue;
      const deps = t.dependsOn.map((d) => byId.get(d)).filter((d): d is ResponseTask => !!d?.jiraIssueKey);
      if (deps.length !== t.dependsOn.length) continue; // wait until every dependency has an issue
      try {
        for (const d of deps)
          await this.deps.jira.linkIssues(d.jiraIssueKey as string, t.jiraIssueKey, linkTypeName);
        const rec = await this.deps.store.getEntity<ResponseTask>(TASK_ENTITY, t.id);
        if (rec)
          await this.save(
            rec.payload,
            { ...rec.payload, linked: true, updatedAt: this.deps.clock.now().toISOString() },
            null,
          );
      } catch (err) {
        this.deps.log?.('jira link failed', {
          action: 'tasks.link',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private async tasksOf(incidentId: string): Promise<ResponseTask[]> {
    const page = await this.deps.query.list<ResponseTask>(TASK_ENTITY, {
      index: 'by-incident-updated',
      partition: [incidentId],
      limit: 50,
      sort: 'ASC',
    });
    // Index reads are eventually consistent: re-read each task by key for the authoritative state.
    const fresh = await Promise.all(
      page.items.map((i) => this.deps.store.getEntity<ResponseTask>(TASK_ENTITY, i.payload.id)),
    );
    return fresh.flatMap((r) => (r ? [r.payload] : []));
  }

  private async save(prev: ResponseTask, next: ResponseTask, event: NewEvt | null) {
    const saved = { ...next, version: prev.version + 1 };
    await this.deps.runner.execute(
      {
        actor: SIMULATOR_ACTOR,
        actorType: 'system',
        action: 'tasks.update',
        targetType: 'ResponseTask',
        targetId: prev.id,
        correlationId: `incident:${prev.incidentId}`,
      },
      async () => ({
        result: null,
        writes: [taskWrite(saved, prev.version)],
        events: event ? [event] : [],
        reasons: [
          saved.jiraIssueKey ? `${saved.status} ${saved.jiraIssueKey}` : (saved.lastError ?? saved.status),
        ],
      }),
    );
  }
}
