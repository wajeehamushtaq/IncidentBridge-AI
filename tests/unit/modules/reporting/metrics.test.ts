import { describe, expect, it } from 'vitest';
import type { DeploymentRecord, Incident } from '../../../../src/modules/incident/domain/types';
import type { ResponseTask } from '../../../../src/modules/orchestration/domain/tasks';
import type { Release } from '../../../../src/modules/release/domain/types';
import {
  computeReport,
  isSimulated,
  type DashboardFilters,
} from '../../../../src/modules/reporting/domain/metrics';
import { createNexaWorkTemplate } from '../../../../src/platform/configuration/templates/nexawork';
import { toFilters, dashboardInput } from '../../../../src/contracts/dashboard';

const services = createNexaWorkTemplate({ adminAccountId: 'a' }).services;
const F: DashboardFilters = {
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-08T00:00:00.000Z',
  severities: [],
  serviceId: null,
  teamId: null,
  environment: null,
  origin: 'ALL',
};
const t = (m: number) => new Date(Date.parse('2026-12-05T10:00:00.000Z') + m * 60_000).toISOString();

const inc = (id: string, o: Partial<Incident> = {}): Incident =>
  ({
    id,
    title: id,
    description: '',
    severity: 'P1',
    status: 'CLOSED',
    serviceIds: ['booking-api'],
    affectedServiceIds: ['booking-api'],
    source: 'MANUAL',
    dedupKey: null,
    alertCount: 0,
    alerts: [],
    evidence: [],
    suspectedCauses: [],
    classification: 'UNKNOWN',
    classificationReasons: [],
    commanderId: null,
    businessImpact: { tier: 1, customerFacing: true, note: '' },
    detectedAt: t(0),
    createdBy: 'x',
    createdAt: t(0),
    updatedAt: t(0),
    closedAt: null,
    reopenCount: 0,
    recovery: null,
    verificationRounds: 0,
    version: 1,
    ...o,
  }) as Incident;

const dep = (id: string, o: Partial<DeploymentRecord> = {}): DeploymentRecord => ({
  deploymentId: id,
  releaseId: null,
  serviceId: 'booking-api',
  version: '1',
  phase: 'COMPLETED',
  startedAt: t(-20),
  completedAt: t(-10),
  unapproved: false,
  source: 'SIMULATOR',
  ...o,
});

const empty = { incidents: [], releases: [], deployments: [], tasks: [], services, truncated: false };

describe('reliability metrics', () => {
  it('without data every rate and mean is UNKNOWN (null, n = 0), never zero', () => {
    const r = computeReport(empty, F);
    for (const m of [
      r.mtta,
      r.mttr,
      r.changeFailureRate,
      r.recoverySuccessRate,
      r.releasesBlockedByPolicy.rate,
    ]) {
      expect(m).toMatchObject({ value: null, n: 0 });
      expect(m.definition.length).toBeGreaterThan(20);
    }
    expect(r.incidents.total).toBe(0);
    expect(r.dataOrigin.containsSimulatedData).toBe(false);
  });

  it('MTTA and MTTR from recorded timestamps; demo-reset archives never count as resolved', () => {
    const r = computeReport(
      {
        ...empty,
        incidents: [
          inc('a', { acknowledgedAt: t(4), restoredAt: t(40) }),
          inc('b', { acknowledgedAt: t(6), restoredAt: t(80), severity: 'P2' }),
          inc('c', { severity: 'P3', status: 'INVESTIGATING' }),
          inc('d', { demoArchived: { at: t(5), by: 'admin' }, acknowledgedAt: t(1), source: 'ALERT' }),
        ],
      },
      F,
    );
    expect(r.mtta).toMatchObject({ value: 5, n: 2, unit: 'minutes' });
    expect(r.mttr).toMatchObject({ value: 60, n: 2 });
    expect(r.incidents).toMatchObject({ total: 4, open: 1, p1p2: 3, archivedByDemoReset: 1 });
    expect(r.incidents.bySeverity).toEqual({ P1: 2, P2: 1, P3: 1, P4: 0 });
  });

  it('filters by date range, severity, service, team and origin', () => {
    const incidents = [
      inc('in', {}),
      inc('old', { detectedAt: '2026-11-01T00:00:00.000Z' }),
      inc('p3', { severity: 'P3' }),
      inc('auth', { serviceIds: ['auth-service'] }),
      inc('db', { serviceIds: ['database-infrastructure'] }),
      inc('sim', { source: 'ALERT' }),
    ];
    const ids = (f: Partial<DashboardFilters>) =>
      computeReport({ ...empty, incidents }, { ...F, ...f })
        .affectedServices.map((s) => s.serviceId)
        .join(',') +
      '|' +
      computeReport({ ...empty, incidents }, { ...F, ...f }).incidents.total;
    expect(ids({})).toBe('booking-api,auth-service,database-infrastructure|5');
    expect(ids({ severities: ['P3'] })).toBe('booking-api|1');
    expect(ids({ serviceId: 'auth-service' })).toBe('auth-service|1');
    expect(ids({ teamId: 'operations' })).toBe('database-infrastructure|1');
    expect(ids({ origin: 'SIMULATED' })).toBe('booking-api|1');
    expect(ids({ origin: 'NOT_SIMULATED' })).toBe('booking-api,auth-service,database-infrastructure|4');
    expect(
      isSimulated(inc('x', { evidence: [{ source: 'SIMULATOR' } as Incident['evidence'][number]] })),
    ).toBe(true);
  });

  it('change failure rate counts failed, rolled back and human-confirmed causes; suspected causes are reported apart', () => {
    const r = computeReport(
      {
        ...empty,
        incidents: [
          inc('i1', {
            suspectedCauses: [
              { id: 'deployment:d1', status: 'CONFIRMED' },
              { id: 'deployment:d2', status: 'HYPOTHESIS' },
            ] as Incident['suspectedCauses'],
          }),
        ],
        deployments: [
          dep('d1'),
          dep('d2'),
          dep('d3', { phase: 'ROLLED_BACK' }),
          dep('d4'),
          dep('d5', { phase: 'STARTED' }),
          dep('d6', { environment: 'staging', phase: 'FAILED' }),
        ],
      },
      F,
    );
    expect(r.changeFailureRate).toMatchObject({ value: 60, n: 5 }); // d1 (confirmed), d3 (rolled back), d6 (failed) of d1..d4 + d6; d5 only started
    expect(r.deploymentsWithSuspectedCause).toBe(1);
    const prod = computeReport(
      { ...empty, deployments: [dep('a'), dep('b', { environment: 'staging', phase: 'FAILED' })] },
      {
        ...F,
        environment: 'production',
      },
    );
    expect(prod.changeFailureRate).toMatchObject({ value: 0, n: 1 });
  });

  it('releases blocked by policy use the latest gate decision and name the blocking gates', () => {
    const rel = (id: string, decision: 'BLOCKED' | 'ELIGIBLE' | null, gate = 'g1'): Release =>
      ({
        id,
        serviceIds: ['booking-api'],
        createdAt: t(0),
        assessment: decision
          ? {
              decision,
              gateResults: [
                { gateId: gate, mandatory: true, status: decision === 'BLOCKED' ? 'UNKNOWN' : 'PASS' },
              ],
            }
          : null,
      }) as unknown as Release;
    const r = computeReport(
      {
        ...empty,
        releases: [rel('r1', 'BLOCKED'), rel('r2', 'BLOCKED', 'g2'), rel('r3', 'ELIGIBLE'), rel('r4', null)],
      },
      F,
    );
    expect(r.releasesBlockedByPolicy).toMatchObject({ blocked: 2, assessed: 3 });
    expect(r.releasesBlockedByPolicy.rate.value).toBeCloseTo(66.7);
    expect(r.releasesBlockedByPolicy.topBlockingGates).toEqual([
      { gateId: 'g1', count: 1 },
      { gateId: 'g2', count: 1 },
    ]);
  });

  it('recovery success rate, reopen after regression and cross-team activity', () => {
    const h = (outcome: 'CONFIRMED' | 'FAILED' | 'REGRESSED_AFTER_RESTORE') => ({
      round: 1,
      outcome,
      monitorStatus: null,
      at: t(30),
      reasons: [],
    });
    const task = (id: string, incidentId: string, teamId: string, ackMin: number | null): ResponseTask =>
      ({
        id,
        incidentId,
        teamId,
        status: 'OPEN',
        createdAt: t(0),
        acknowledgedAt: ackMin === null ? null : t(ackMin),
      }) as ResponseTask;
    const r = computeReport(
      {
        ...empty,
        incidents: [
          inc('a', { recoveryHistory: [h('FAILED'), h('CONFIRMED')] as Incident['recoveryHistory'] }),
          inc('b', {
            reopenCount: 1,
            recoveryHistory: [h('CONFIRMED'), h('REGRESSED_AFTER_RESTORE')] as Incident['recoveryHistory'],
          }),
        ],
        tasks: [
          task('1', 'a', 'qa', 10),
          task('2', 'a', 'devops', null),
          task('3', 'b', 'qa', 20),
          task('x', 'zzz', 'qa', 1),
        ],
      },
      F,
    );
    expect(r.recoverySuccessRate).toMatchObject({ value: 50, n: 4 });
    expect(r.reopenedAfterRegression).toMatchObject({ count: 1, reopenedTotal: 1 });
    expect(r.crossTeam.tasks).toBe(3);
    expect(r.crossTeam.teamsPerIncident).toMatchObject({ value: 1.5 });
    expect(r.crossTeam.timeToAcknowledge).toMatchObject({ value: 15, n: 2 });
    expect(r.crossTeam.byTeam[0]).toEqual({ teamId: 'qa', tasks: 2, acknowledged: 2, done: 0 });
  });
});

describe('dashboard input contract', () => {
  it('end date is inclusive; ranges are validated; unknown fields are rejected', () => {
    const f = toFilters(dashboardInput.parse({ from: '2026-12-01', to: '2026-12-07' }));
    expect(f).toMatchObject({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-08T00:00:00.000Z',
      origin: 'ALL',
    });
    expect(dashboardInput.safeParse({ from: '2026-12-08', to: '2026-12-01' }).success).toBe(false);
    expect(dashboardInput.safeParse({ from: '2025-01-01', to: '2026-12-01' }).success).toBe(false);
    expect(dashboardInput.safeParse({ from: '2026-12-01', to: '2026-12-02', accountId: 'x' }).success).toBe(
      false,
    );
  });
});
