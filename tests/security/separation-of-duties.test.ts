/**
 * Separation of duties, through the real services (threat: one person pushing a risky change through alone).
 * - The person who proposes a mitigation cannot approve it, even with an approver role.
 * - Each required role must be satisfied by a different person; nobody approves twice.
 * - A release creator cannot approve their own release.
 * - Simulated-incident archiving (demo reset) is admin-only and never applies to real incidents.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, USERS as U, type Harness } from '../support/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});

async function investigating() {
  const { incidentId } = (await h.route(
    h.ev('MonitoringAlert', {
      alertId: 'S1',
      service: 'booking-api',
      signal: 'error_rate',
      value: 9,
      threshold: 2,
      status: 'FIRING',
      summary: '5xx',
    }),
  )) as { incidentId: string };
  const v = await h.incidents.triage(await h.actor(U.IC), incidentId, 1, 'P1', U.IC);
  await h.incidents.startInvestigation(await h.actor(U.IC), incidentId, v.incident.version);
  return incidentId;
}

const denied = (action: string) =>
  [...h.inner.audit].filter((a) => a.action === action && a.outcome === 'DENIED');

describe('mitigation approval', () => {
  it('the proposer cannot approve their own mitigation even though their role may approve', async () => {
    const id = await investigating();
    const m = await h.mitigations.propose(await h.actor(U.IC), {
      incidentId: id,
      type: 'ROLLBACK',
      description: 'Roll back',
      riskNote: '',
      evidenceRefs: [],
    });
    await expect(
      h.mitigations.approve(await h.actor(U.IC), m.proposal.id, m.proposal.version),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(denied('mitigation.approve')).toHaveLength(1);
  });

  it('one person cannot satisfy two required roles or approve twice', async () => {
    const id = await investigating();
    const m = await h.mitigations.propose(await h.actor(U.DEVOPS), {
      incidentId: id,
      type: 'ROLLBACK',
      description: 'Roll back',
      riskNote: '',
      evidenceRefs: [],
    });
    const once = await h.mitigations.approve(await h.actor(U.RM), m.proposal.id, m.proposal.version);
    expect(once.remainingRoles.length).toBeGreaterThan(0);
    await expect(
      h.mitigations.approve(await h.actor(U.RM), once.proposal.id, once.proposal.version),
    ).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|PRECONDITION_FAILED/) });
    expect(once.proposal.status).not.toBe('APPROVED');
  });
});

describe('release approval', () => {
  it('creating and approving are distinct permissions (QA may approve but not create); self-approval is covered in tests/e2e/ai-governance.test.ts', async () => {
    const qa = await h.actor(U.QA);
    // QA may approve releases but not create them: the permission table makes creator and approver distinct roles here.
    await expect(
      h.releases.create(qa, {
        name: 'x',
        description: 'x',
        serviceIds: ['booking-api'],
        jiraIssueKeys: [],
        tags: [],
        changeProfile: {
          complexity: 'LOW',
          hasDbMigration: false,
          dbMigrationReversible: null,
          requiredQaSuites: [],
        },
        plannedStart: null,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('demo archive guard', () => {
  it('only an admin can archive, and only incidents created by a demo run', async () => {
    const r = await h.demo.runScenario(await h.actor(U.ADMIN), 'alert-storm');
    const id = r.incidentIds[0]!;
    await expect(h.incidents.archiveSimulated(await h.actor(U.IC), id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const real = await investigating(); // an alert from the signed webhook, not from a demo run
    await expect(h.incidents.archiveSimulated(await h.actor(U.ADMIN), real)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(denied('incident.archiveSimulated')).toHaveLength(2);
    expect((await h.incidents.archiveSimulated(await h.actor(U.ADMIN), id)).incident.status).toBe('CLOSED');
  });
});
