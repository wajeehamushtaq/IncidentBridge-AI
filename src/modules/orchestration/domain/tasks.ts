/**
 * Team Orchestrator domain (docs/specifications/team-orchestrator.md).
 * Pure planning and status logic. Jira is the source of truth for issue status, and these tasks mirror it.
 */
import { createHash } from 'node:crypto';
import type { OrganizationConfiguration } from '../../../platform/configuration/schema';
import type { Incident } from '../../incident/domain/types';

export type TaskStatus = 'PENDING_CREATE' | 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'ORPHANED' | 'FAILED';
export type JiraStatusCategory = 'new' | 'indeterminate' | 'done';

export interface ResponseTask {
  /** Stable id = idempotency key: `${incidentId}:${policyId}:${taskKey}` or `${incidentId}:mitigation:${mitigationId}`. */
  id: string;
  incidentId: string;
  origin:
    | { kind: 'POLICY'; policyId: string; taskKey: string }
    | { kind: 'MITIGATION'; mitigationId: string }
    | { kind: 'PREVENTION'; postmortemId: string; actionId: string };
  teamId: string;
  title: string;
  instructions: string;
  dependsOn: string[];
  status: TaskStatus;
  jiraIssueKey: string | null;
  assigneeAccountId: string | null;
  /** Jira label used to find an already-created issue after a crash, so issues are never duplicated. */
  idempotencyLabel: string;
  attempts: number;
  lastError: string | null;
  linked: boolean;
  createdAt: string;
  updatedAt: string;
  acknowledgedAt: string | null;
  version: number;
}

export const taskId = (incidentId: string, policyId: string, key: string) =>
  `${incidentId}:${policyId}:${key}`;
export const idempotencyLabel = (id: string) =>
  `ibt-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`;

function render(template: string, incident: Incident, config: OrganizationConfiguration): string {
  const names = incident.serviceIds.map((s) => config.services.find((x) => x.id === s)?.name ?? s).join(', ');
  return template
    .replaceAll('{incident}', incident.title)
    .replaceAll('{severity}', incident.severity)
    .replaceAll('{services}', names)
    .slice(0, 250);
}

function newTask(
  base: Pick<
    ResponseTask,
    'id' | 'incidentId' | 'origin' | 'teamId' | 'title' | 'instructions' | 'dependsOn'
  >,
  config: OrganizationConfiguration,
  now: Date,
): ResponseTask {
  const at = now.toISOString();
  return {
    ...base,
    status: 'PENDING_CREATE',
    jiraIssueKey: null,
    assigneeAccountId: config.teams.find((t) => t.id === base.teamId)?.defaultAssigneeAccountId ?? null,
    idempotencyLabel: idempotencyLabel(base.id),
    attempts: 0,
    lastError: null,
    linked: false,
    createdAt: at,
    updatedAt: at,
    acknowledgedAt: null,
    version: 0,
  };
}

/** Returns only tasks that do not exist yet (by stable id), which makes planning idempotent. */
export function planTasks(
  incident: Incident,
  config: OrganizationConfiguration,
  existing: ReadonlySet<string>,
  now: Date,
): ResponseTask[] {
  const out: ResponseTask[] = [];
  for (const policy of config.responsePolicies) {
    const w = policy.when;
    if (w.severities && !w.severities.includes(incident.severity)) continue;
    if (w.classifications && !w.classifications.includes(incident.classification)) continue;
    for (const t of policy.tasks) {
      const id = taskId(incident.id, policy.id, t.key);
      if (existing.has(id) || out.some((o) => o.id === id)) continue;
      out.push(
        newTask(
          {
            id,
            incidentId: incident.id,
            origin: { kind: 'POLICY', policyId: policy.id, taskKey: t.key },
            teamId: t.teamId,
            title: render(t.title, incident, config),
            instructions: t.instructions,
            dependsOn: t.dependsOn.map((d) => taskId(incident.id, policy.id, d)),
          },
          config,
          now,
        ),
      );
    }
  }
  return out;
}

export function planMitigationTask(
  incident: Incident,
  mitigation: { id: string; type: string; description: string },
  config: OrganizationConfiguration,
  now: Date,
): ResponseTask {
  const ownerTeam = config.services.find((s) => s.id === incident.serviceIds[0])?.ownerTeamId;
  const teamId = config.mitigationExecutorTeamId ?? ownerTeam ?? config.teams[0]?.id ?? 'unassigned';
  return newTask(
    {
      id: taskId(incident.id, 'mitigation', mitigation.id),
      incidentId: incident.id,
      origin: { kind: 'MITIGATION', mitigationId: mitigation.id },
      teamId,
      title: render(`[{severity}] Execute approved ${mitigation.type} for {services}`, incident, config),
      instructions: `${mitigation.description}\nRecord the execution result in IncidentBridge (Mitigation → Record result). IncidentBridge does not run infrastructure changes.`,
      dependsOn: [],
    },
    config,
    now,
  );
}

export interface Blocker {
  taskId: string;
  teamId: string;
  blockedBy: { taskId: string; teamId: string; jiraIssueKey: string | null; crossTeam: boolean }[];
}

export function computeBlockers(tasks: readonly ResponseTask[]): Blocker[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks
    .filter((t) => t.status !== 'DONE')
    .map((t) => ({
      taskId: t.id,
      teamId: t.teamId,
      blockedBy: t.dependsOn
        .map((d) => byId.get(d))
        .filter((d): d is ResponseTask => !!d && d.status !== 'DONE')
        .map((d) => ({
          taskId: d.id,
          teamId: d.teamId,
          jiraIssueKey: d.jiraIssueKey,
          crossTeam: d.teamId !== t.teamId,
        })),
    }))
    .filter((b) => b.blockedBy.length > 0);
}

/** Mirrors the Jira status category onto the task. `null` = the issue no longer exists (or is not visible). */
export function applyJiraStatus(
  task: ResponseTask,
  category: JiraStatusCategory | null,
  now: Date,
): ResponseTask {
  const status: TaskStatus =
    category === null
      ? 'ORPHANED'
      : category === 'done'
        ? 'DONE'
        : category === 'indeterminate'
          ? 'IN_PROGRESS'
          : 'OPEN';
  const acknowledgedAt =
    task.acknowledgedAt ?? (category === 'indeterminate' || category === 'done' ? now.toISOString() : null);
  if (status === task.status && acknowledgedAt === task.acknowledgedAt) return task;
  return { ...task, status, acknowledgedAt, updatedAt: now.toISOString() };
}

/** A preventive engineering task from a published postmortem, owned by the service's owner team. */
export function planPreventionTask(
  pm: { id: string; incidentId: string; title: string },
  action: { id: string; title: string; serviceId: string },
  config: OrganizationConfiguration,
  now: Date,
): ResponseTask {
  const teamId =
    config.services.find((s) => s.id === action.serviceId)?.ownerTeamId ??
    config.teams[0]?.id ??
    'unassigned';
  return newTask(
    {
      id: taskId(pm.incidentId, 'prevention', action.id),
      incidentId: pm.incidentId,
      origin: { kind: 'PREVENTION', postmortemId: pm.id, actionId: action.id },
      teamId,
      title: `[Prevention] ${action.title}`.slice(0, 250),
      instructions: `Preventive action from the postmortem of "${pm.title}". Until this is done, IncidentBridge raises the release risk of ${action.serviceId}.`,
      dependsOn: [],
    },
    config,
    now,
  );
}
