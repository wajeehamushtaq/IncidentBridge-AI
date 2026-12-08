import { describe, expect, it } from 'vitest';
import {
  authorityFor,
  holdersOf,
  postmortemSummary,
  recoveryMonitorBrief,
  responsePlan,
  rootCauseExplanation,
} from '../../../src/agents/advisor';
import type { Incident } from '../../../src/modules/incident/domain/types';
import type { Postmortem } from '../../../src/modules/learning/domain/postmortem';
import { createNexaWorkTemplate } from '../../../src/platform/configuration/templates/nexawork';

const config = createNexaWorkTemplate({ adminAccountId: 'admin' });
config.roleAssignments.push(
  { accountId: 'ic', roles: ['INCIDENT_COMMANDER'] },
  { accountId: 'qa', roles: ['QA'] },
  { accountId: 'crm', roles: ['CRM'] },
);

const incident = (over: Partial<Incident> = {}): Incident =>
  ({
    id: 'inc-1',
    title: 't',
    description: '',
    severity: 'P1',
    status: 'INVESTIGATING',
    serviceIds: ['booking-api'],
    affectedServiceIds: ['booking-api'],
    source: 'ALERT',
    dedupKey: null,
    alertCount: 1,
    alerts: [],
    evidence: [],
    suspectedCauses: [],
    classification: 'UNKNOWN',
    classificationReasons: [],
    commanderId: 'ic',
    businessImpact: { tier: 1, customerFacing: null, note: '' },
    detectedAt: '2026-12-07T10:00:00.000Z',
    createdBy: 'system',
    createdAt: '2026-12-07T10:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    closedAt: null,
    reopenCount: 0,
    recovery: null,
    verificationRounds: 0,
    version: 1,
    ...over,
  }) as Incident;

const plan = (i: Incident, extra: Partial<Parameters<typeof responsePlan>[0]> = {}) =>
  responsePlan({
    view: { incident: i },
    config,
    tasks: [],
    blockers: [],
    mitigations: [],
    downstream: [],
    ...extra,
  });
const stepsOf = (p: ReturnType<typeof plan>, role: string) => p.roles.find((r) => r.role === role)!.steps;

describe('authority comes from the live permission table', () => {
  it('names roles and the separation-of-duties condition', () => {
    expect(authorityFor('release.approve')).toMatchObject({
      roles: ['RELEASE_MANAGER', 'ENG_MANAGER', 'QA'],
      conditions: [expect.stringMatching(/cannot approve/)],
    });
    expect(authorityFor('recovery.confirmOwnerCheck').conditions[0]).toMatch(/owner/);
    expect(authorityFor('me.get').roles).toEqual(['ANY_AUTHENTICATED']);
  });

  it('holders exclude people (e.g. the creator) and are capped', () => {
    expect(holdersOf(config, 'INCIDENT_COMMANDER')).toEqual(['ic']);
    expect(holdersOf(config, 'INCIDENT_COMMANDER', ['ic'])).toEqual([]);
  });
});

describe('response plan follows the incident lifecycle', () => {
  it('DETECTED: triage by the authorized roles; customer impact UNKNOWN is said so', () => {
    const p = plan(incident({ status: 'DETECTED' }));
    expect(stepsOf(p, 'Incident Commander')[0]).toMatchObject({
      requiresAuthorization: true,
      permission: { permission: 'incident.triage' },
    });
    expect(stepsOf(p, 'Customer Support')[0]!.why).toMatch(/UNKNOWN/);
    expect(p.roles.find((r) => r.role === 'Customer Support')!.people).toEqual(['crm']);
  });

  it('INVESTIGATING with a deployment hypothesis and no mitigation: DevOps prepares a rollback proposal', () => {
    const p = plan(
      incident({
        suspectedCauses: [
          {
            id: 'deployment:d1',
            type: 'DEPLOYMENT',
            ref: 'd1',
            title: 'Deploy d1',
            confidence: 'HIGH',
            status: 'HYPOTHESIS',
            score: 0.8,
            supportingEvidence: [],
            contradictingEvidence: [],
          },
        ],
      }),
    );
    expect(stepsOf(p, 'DevOps')[0]!.step).toMatch(/rollback proposal for d1/);
    expect(stepsOf(p, 'Backend engineers').map((s) => s.permission?.permission)).toEqual([
      'incident.addEvidence',
      'incident.confirmCause',
    ]);
  });

  it('VERIFYING: QA submits the missing regression check; IC confirms restoration; tasks and blockers are chased', () => {
    const p = plan(
      incident({
        status: 'VERIFYING',
        recovery: {
          round: 1,
          status: 'NOT_READY',
          checks: [
            {
              id: 'QA_REGRESSION_PASSED',
              requirement: 'QA_REGRESSION_PASSED',
              serviceId: null,
              status: 'MISSING',
              evidenceRef: null,
              verifiedBy: null,
              at: null,
            },
          ],
        } as unknown as Incident['recovery'],
      }),
      {
        tasks: [{ teamId: 'qa', title: 'Run', status: 'OPEN', jiraIssueKey: 'NEX-1', acknowledged: false }],
        blockers: [{ teamId: 'qa', waitingOn: ['devops'] }],
        mitigations: [
          { mitigationId: 'm1', type: 'ROLLBACK', status: 'APPROVED', approvalsStillRequired: [] },
        ],
      },
    );
    expect(stepsOf(p, 'QA')[0]!.permission?.permission).toBe('recovery.submitEvidence');
    expect(stepsOf(p, 'Incident Commander').map((s) => s.step)).toEqual([
      expect.stringMatching(/NEX-1/),
      expect.stringMatching(/qa waits on devops/),
      expect.stringMatching(/Confirm restoration/),
    ]);
    expect(stepsOf(p, 'DevOps')[0]!.step).toMatch(/Execute approved mitigation\(s\): m1/);
    expect(p.existingJiraTasks[0]).toMatchObject({ jiraIssueKey: 'NEX-1', title: { untrusted_text: 'Run' } });
  });

  it('RESTORED: postmortem and close; no customer or hold-release steps', () => {
    const p = plan(incident({ status: 'RESTORED' }));
    expect(stepsOf(p, 'Incident Commander')[0]!.permission?.permission).toBe('incident.close');
    expect(stepsOf(p, 'Customer Support')).toEqual([]);
    expect(stepsOf(p, 'Release Manager')).toEqual([]);
  });
});

describe('root cause explanation', () => {
  it('with no hypotheses everything is UNKNOWN, never low risk', () => {
    const r = rootCauseExplanation({ incident: incident(), relatedDeployments: [] });
    expect(r.hypotheses).toEqual([]);
    expect(r.confirmedCause).toBeNull();
    expect(r.unknowns).toEqual([
      'No metric evidence has been recorded.',
      expect.stringMatching(/No hypothesis/),
    ]);
  });

  it('third-party and infrastructure hypotheses list the missing evidence kinds; rejected ones are not explained', () => {
    const base = {
      ref: null,
      confidence: 'LOW' as const,
      score: 0.2,
      supportingEvidence: [],
      contradictingEvidence: [],
    };
    const r = rootCauseExplanation({
      incident: incident({
        suspectedCauses: [
          { ...base, id: 'third-party', type: 'THIRD_PARTY', title: 'Vendor', status: 'HYPOTHESIS' },
          { ...base, id: 'infrastructure', type: 'INFRASTRUCTURE', title: 'Infra', status: 'REJECTED' },
        ],
      }),
      relatedDeployments: [],
    });
    expect(r.hypotheses.map((h) => h.hypothesisId)).toEqual(['third-party']);
    expect(r.hypotheses[0]!.unknowns).toContain(
      'No vendor status evidence has been recorded for the dependency.',
    );
    expect(r.rejectedHypotheses).toEqual(['infrastructure']);
  });
});

describe('postmortem summary', () => {
  const pm: Postmortem = {
    id: 'pm-1',
    incidentId: 'inc-1',
    title: 'Booking outage',
    severity: 'P1',
    serviceIds: ['booking-api'],
    status: 'DRAFT',
    summary: 'Pool exhaustion',
    impact: 'Bookings failed',
    timeline: [
      { at: '2026-12-07T10:00:00.000Z', action: 'incident.triage', actor: 'ic', outcome: 'SUCCESS' },
    ],
    evidence: [{ id: 'ev-1', kind: 'METRIC', summary: 'x' }],
    hypotheses: [{ id: 'deployment:d1', title: 'Deploy', status: 'HYPOTHESIS', confidence: 'HIGH' }],
    confirmedRootCause: '',
    contributingFactors: ['No load test'],
    tags: [],
    mitigationSummary: ['Rollback'],
    preventionActions: [
      {
        id: 'p1',
        title: 'Load test',
        serviceId: 'booking-api',
        releaseRequirement: null,
        taskId: null,
        status: 'OPEN',
      },
    ],
    detectedAt: '2026-12-07T10:00:00.000Z',
    restoredAt: '2026-12-07T10:42:00.000Z',
    authors: [],
    publishedAt: null,
    publishedBy: null,
    createdAt: '2026-12-07T11:00:00.000Z',
    updatedAt: '2026-12-07T11:00:00.000Z',
    version: 1,
  };

  it('a draft is labelled as such; an empty root cause is UNKNOWN; time to restore is computed', () => {
    const s = postmortemSummary('inc-1', { postmortem: pm, similar: [] });
    expect(s).toMatchObject({
      status: 'DRAFT (not yet reviewed or published)',
      timeToRestoreMinutes: 42,
      confirmedRootCause: expect.stringMatching(/^UNKNOWN/),
      openPreventionCount: 1,
      hypotheses: [{ status: 'HYPOTHESIS (not confirmed)' }],
    });
  });

  it('no postmortem yet', () => {
    expect(postmortemSummary('inc-1', { postmortem: null, similar: [] })).toMatchObject({ status: 'NONE' });
  });
});

describe('recovery monitor brief', () => {
  it('is null without a monitor', () => {
    expect(recoveryMonitorBrief(null)).toBeNull();
  });
});
