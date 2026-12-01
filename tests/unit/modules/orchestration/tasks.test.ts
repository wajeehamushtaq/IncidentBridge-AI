import { describe, expect, it } from 'vitest';
import {
  applyJiraStatus,
  computeBlockers,
  idempotencyLabel,
  planMitigationTask,
  planTasks,
  taskId,
} from '../../../../src/modules/orchestration/domain/tasks';
import type { Incident } from '../../../../src/modules/incident/domain/types';
import { createNexaWorkTemplate } from '../../../../src/platform/configuration/templates/nexawork';

const NOW = new Date('2026-12-02T10:00:00.000Z');
const cfg = createNexaWorkTemplate({ adminAccountId: 'a' });
cfg.teams = cfg.teams.map((t) =>
  t.id === 'qa' ? { ...t, memberAccountIds: ['qa-1'], defaultAssigneeAccountId: 'qa-1' } : t,
);

const incident = (over: Partial<Incident> = {}): Incident =>
  ({
    id: 'inc-1',
    title: 'Booking API: error rate alert',
    severity: 'P1',
    status: 'TRIAGED',
    serviceIds: ['booking-api'],
    classification: 'DEPLOYMENT_CORRELATED',
    ...over,
  }) as Incident;

describe('task planning (FR-C1, Scenario 2)', () => {
  it('a P1 deployment-correlated incident gets the major-incident tasks plus rollback readiness', () => {
    const tasks = planTasks(incident(), cfg, new Set(), NOW);
    expect(
      tasks.map((t) => `${t.teamId}:${t.origin.kind === 'POLICY' ? t.origin.taskKey : ''}`).sort(),
    ).toEqual([
      'crm:customer-comms',
      'development:investigate',
      'devops:rollback-readiness',
      'operations:stabilise',
      'qa:regression',
    ]);
    const qa = tasks.find((t) => t.teamId === 'qa')!;
    expect(qa).toMatchObject({
      status: 'PENDING_CREATE',
      assigneeAccountId: 'qa-1',
      dependsOn: [taskId('inc-1', 'major-incident', 'investigate')],
      title: '[P1] Prepare regression verification for Booking API',
    });
    expect(tasks.find((t) => t.teamId === 'development')?.title).toBe(
      '[P1] Investigate Booking API: error rate alert',
    );
  });

  it('is idempotent: existing task ids are never re-planned (re-triage creates only missing tasks)', () => {
    const first = planTasks(incident(), cfg, new Set(), NOW);
    expect(planTasks(incident(), cfg, new Set(first.map((t) => t.id)), NOW)).toEqual([]);
    const p3 = planTasks(incident({ severity: 'P3', classification: 'INFRASTRUCTURE' }), cfg, new Set(), NOW);
    expect(p3).toEqual([]);
  });

  it('only P1/P2 trigger the major-incident policy; classification alone can trigger rollback readiness', () => {
    const p3deploy = planTasks(incident({ severity: 'P3' }), cfg, new Set(), NOW);
    expect(p3deploy.map((t) => t.teamId)).toEqual(['devops']);
  });

  it('ids and Jira labels are stable and label-safe', () => {
    expect(taskId('inc-1', 'p', 'k')).toBe('inc-1:p:k');
    expect(idempotencyLabel('inc-1:p:k')).toMatch(/^ibt-[0-9a-f]{16}$/);
    expect(idempotencyLabel('inc-1:p:k')).toBe(idempotencyLabel('inc-1:p:k'));
  });

  it('mitigation execution task goes to the configured executor team', () => {
    const t = planMitigationTask(
      incident(),
      { id: 'mit-1', type: 'ROLLBACK', description: 'Roll back 2.4.0' },
      cfg,
      NOW,
    );
    expect(t).toMatchObject({
      teamId: 'devops',
      id: 'inc-1:mitigation:mit-1',
      origin: { kind: 'MITIGATION', mitigationId: 'mit-1' },
    });
    expect(t.title).toMatch(/Execute approved ROLLBACK/);
  });
});

describe('blockers (FR-C6)', () => {
  it('a task is blocked while a dependency is not DONE; cross-team blockers are flagged', () => {
    const tasks = planTasks(incident(), cfg, new Set(), NOW);
    const blockers = computeBlockers(tasks);
    expect(blockers).toEqual([
      {
        taskId: taskId('inc-1', 'major-incident', 'regression'),
        teamId: 'qa',
        blockedBy: [
          {
            taskId: taskId('inc-1', 'major-incident', 'investigate'),
            teamId: 'development',
            jiraIssueKey: null,
            crossTeam: true,
          },
        ],
      },
    ]);
    const done = tasks.map((t) => (t.teamId === 'development' ? { ...t, status: 'DONE' as const } : t));
    expect(computeBlockers(done)).toEqual([]);
  });
});

describe('Jira status sync (FR-C5, reconcile)', () => {
  const t = planTasks(incident(), cfg, new Set(), NOW)[0]!;
  const open = { ...t, status: 'OPEN' as const, jiraIssueKey: 'NEX-1' };

  it('maps status categories and records acknowledgement once', () => {
    const later = new Date(NOW.getTime() + 60_000);
    const ack = applyJiraStatus(open, 'indeterminate', later);
    expect(ack).toMatchObject({ status: 'IN_PROGRESS', acknowledgedAt: later.toISOString() });
    expect(applyJiraStatus(ack, 'done', new Date(later.getTime() + 1))).toMatchObject({
      status: 'DONE',
      acknowledgedAt: later.toISOString(),
    });
    expect(applyJiraStatus(open, 'new', later).acknowledgedAt).toBeNull();
  });

  it('a deleted Jira issue marks the task ORPHANED (never recreated)', () => {
    expect(applyJiraStatus(open, null, NOW).status).toBe('ORPHANED');
  });

  it('returns the same object when nothing changed (no needless writes)', () => {
    expect(applyJiraStatus(open, 'new', NOW)).toBe(open);
  });
});

describe('fallbacks', () => {
  it('titles fall back to the raw service id for unregistered services', () => {
    const [t] = planTasks(incident({ serviceIds: ['unknown-payments'] }), cfg, new Set(), NOW).filter(
      (x) => x.teamId === 'operations',
    );
    expect(t?.title).toBe('[P1] Monitor and stabilise unknown-payments');
  });

  it('executor team: configured team, else owner team of the first service, else first team, else unassigned', () => {
    const m = { id: 'm', type: 'OPERATIONAL', description: 'x' };
    const noExec = { ...cfg, mitigationExecutorTeamId: null };
    expect(planMitigationTask(incident(), m, noExec, NOW).teamId).toBe('development');
    expect(planMitigationTask(incident({ serviceIds: ['ghost'] }), m, noExec, NOW).teamId).toBe(
      'development',
    ); // first team
    expect(
      planMitigationTask(incident({ serviceIds: ['ghost'] }), m, { ...noExec, teams: [] }, NOW).teamId,
    ).toBe('unassigned');
  });
});
