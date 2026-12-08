import { describe, expect, it } from 'vitest';
import { correlate, type CorrelationInput } from '../../../../src/modules/incident/domain/correlation';
import { dedupKey } from '../../../../src/modules/incident/domain/dedup';
import { rankEvidence } from '../../../../src/modules/incident/domain/ranking';
import { affectedServices, mapSeverity } from '../../../../src/modules/incident/domain/severity';
import type { DeploymentRecord, IncidentEvidence } from '../../../../src/modules/incident/domain/types';
import { createNexaWorkTemplate } from '../../../../src/platform/configuration/templates/nexawork';

const cfg = createNexaWorkTemplate({ adminAccountId: 'a' });
const T0 = '2026-12-02T10:00:00.000Z'; // first alert
const minutesBefore = (m: number) => new Date(Date.parse(T0) - m * 60_000).toISOString();

const deploy = (over: Partial<DeploymentRecord> = {}): DeploymentRecord => ({
  deploymentId: 'd1',
  releaseId: 'r1',
  serviceId: 'booking-api',
  version: '2.4.0',
  phase: 'COMPLETED',
  startedAt: minutesBefore(15),
  completedAt: minutesBefore(12),
  unapproved: false,
  source: 'SIMULATOR',
  ...over,
});

const ev = (over: Partial<IncidentEvidence>): IncidentEvidence => ({
  id: 'e',
  kind: 'MANUAL_NOTE',
  source: 'USER',
  summary: '',
  serviceId: null,
  observedAt: T0,
  submittedBy: 'u',
  ...over,
});

const input = (over: Partial<CorrelationInput> = {}): CorrelationInput => ({
  serviceIds: ['booking-api'],
  detectedAt: T0,
  signals: ['error_rate'],
  deployments: [],
  evidence: [],
  services: cfg.services,
  correlationWindowMinutes: 120,
  previousCauses: [],
  ...over,
});

describe('deployment correlation (docs/workflows/incident.md, Scenario 2)', () => {
  it('same service, 12 minutes before the alert => HIGH-confidence HYPOTHESIS, DEPLOYMENT_CORRELATED', () => {
    const r = correlate(input({ deployments: [deploy()] }));
    expect(r.classification).toBe('DEPLOYMENT_CORRELATED');
    expect(r.suspectedCauses[0]).toMatchObject({
      id: 'deployment:d1',
      type: 'DEPLOYMENT',
      confidence: 'HIGH',
      status: 'HYPOTHESIS',
    });
    expect(r.reasons.join(' ')).toMatch(/correlation, not confirmed causation/i);
  });

  it('same service within the window but older than 30 minutes => MEDIUM', () => {
    const r = correlate(input({ deployments: [deploy({ completedAt: minutesBefore(90) })] }));
    expect(r.suspectedCauses[0]?.confidence).toBe('MEDIUM');
  });

  it('a dependency deployed within 30 minutes => MEDIUM; a dependency deployed earlier => LOW', () => {
    const dep = deploy({ serviceId: 'auth-service', deploymentId: 'd2', completedAt: minutesBefore(10) });
    expect(correlate(input({ deployments: [dep] })).suspectedCauses[0]?.confidence).toBe('MEDIUM');
    const old = { ...dep, completedAt: minutesBefore(100) };
    expect(correlate(input({ deployments: [old] })).suspectedCauses[0]?.confidence).toBe('LOW');
  });

  it('ignores deployments outside the window, after the alert, unrelated services, or never completed', () => {
    const r = correlate(
      input({
        deployments: [
          deploy({ deploymentId: 'old', completedAt: minutesBefore(200) }),
          deploy({ deploymentId: 'after', completedAt: new Date(Date.parse(T0) + 60_000).toISOString() }),
          deploy({ deploymentId: 'other', serviceId: 'notification-service' }),
          deploy({ deploymentId: 'failed', phase: 'FAILED', completedAt: null }),
        ],
      }),
    );
    expect(r.suspectedCauses).toEqual([]);
  });

  it('flags unapproved deployments in the hypothesis title', () => {
    const r = correlate(input({ deployments: [deploy({ unapproved: true })] }));
    expect(r.suspectedCauses[0]?.title).toMatch(/not approved/);
  });
});

describe('classification without blaming releases (Scenario 3)', () => {
  it('no recent deployment + infra alert => INFRASTRUCTURE, no deployment suspects', () => {
    const r = correlate(input({ serviceIds: ['database-infrastructure'], signals: ['infra'] }));
    expect(r.classification).toBe('INFRASTRUCTURE');
    expect(r.suspectedCauses.map((c) => c.type)).toEqual(['INFRASTRUCTURE']);
  });

  it('vendor status evidence => THIRD_PARTY', () => {
    const r = correlate(
      input({ evidence: [ev({ id: 'v1', kind: 'VENDOR_STATUS', summary: 'Payment provider outage' })] }),
    );
    expect(r.classification).toBe('THIRD_PARTY');
  });

  it('nothing to go on => INSUFFICIENT_EVIDENCE (never a guessed cause)', () => {
    const r = correlate(input());
    expect(r.classification).toBe('INSUFFICIENT_EVIDENCE');
    expect(r.suspectedCauses).toEqual([]);
  });
});

describe('contradictory evidence (Scenario 4)', () => {
  it('equal weight for two different causes => INSUFFICIENT_EVIDENCE with both hypotheses listed', () => {
    const r = correlate(
      input({
        deployments: [deploy({ completedAt: minutesBefore(90) })], // MEDIUM = 2
        evidence: [
          ev({
            id: 'i1',
            kind: 'INFRA_EVENT',
            summary: 'Disk latency spike',
            serviceId: 'database-infrastructure',
          }),
        ], // 2
      }),
    );
    expect(r.classification).toBe('INSUFFICIENT_EVIDENCE');
    expect(r.suspectedCauses.map((c) => c.type).sort()).toEqual(['DEPLOYMENT', 'INFRASTRUCTURE']);
    expect(r.reasons.join(' ')).toMatch(/competing hypotheses/i);
  });

  it('contradicting evidence lowers a hypothesis and is listed on it', () => {
    const r = correlate(
      input({
        deployments: [deploy()],
        evidence: [
          ev({
            id: 'c1',
            summary: 'Errors started before the deploy',
            stance: { hypothesis: 'DEPLOYMENT', direction: 'CONTRADICTS' },
          }),
          ev({
            id: 'c2',
            summary: 'Rollback did not help',
            stance: { hypothesis: 'DEPLOYMENT', direction: 'CONTRADICTS' },
          }),
          ev({ id: 'c3', summary: 'more', stance: { hypothesis: 'DEPLOYMENT', direction: 'CONTRADICTS' } }),
        ],
      }),
    );
    const cause = r.suspectedCauses.find((c) => c.type === 'DEPLOYMENT');
    expect(cause?.contradictingEvidence).toEqual(['c1', 'c2', 'c3']);
    expect(r.classification).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('supporting stance evidence strengthens a hypothesis', () => {
    const r = correlate(
      input({
        evidence: [ev({ id: 's1', stance: { hypothesis: 'INFRASTRUCTURE', direction: 'SUPPORTS' } })],
      }),
    );
    expect(r.classification).toBe('INFRASTRUCTURE');
    expect(r.suspectedCauses[0]?.supportingEvidence).toContain('s1');
  });
});

describe('human decisions are preserved (rule 11)', () => {
  it('a CONFIRMED or REJECTED cause keeps its status when correlation re-runs', () => {
    const first = correlate(input({ deployments: [deploy()] }));
    const confirmed = first.suspectedCauses.map((c) => ({
      ...c,
      status: 'CONFIRMED' as const,
      decidedBy: 'ic',
    }));
    const again = correlate(input({ deployments: [deploy()], previousCauses: confirmed }));
    expect(again.suspectedCauses[0]).toMatchObject({ status: 'CONFIRMED', decidedBy: 'ic' });
    const rejected = first.suspectedCauses.map((c) => ({ ...c, status: 'REJECTED' as const }));
    const r3 = correlate(input({ deployments: [deploy()], previousCauses: rejected }));
    expect(r3.suspectedCauses[0]?.status).toBe('REJECTED');
    expect(r3.classification).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('a confirmed cause decides the classification', () => {
    const base = correlate(
      input({
        deployments: [deploy({ completedAt: minutesBefore(90) })],
        evidence: [ev({ id: 'i1', kind: 'INFRA_EVENT', serviceId: 'database-infrastructure' })],
      }),
    );
    const prev = base.suspectedCauses.map((c) =>
      c.type === 'INFRASTRUCTURE' ? { ...c, status: 'CONFIRMED' as const } : c,
    );
    const r = correlate(
      input({
        deployments: [deploy({ completedAt: minutesBefore(90) })],
        evidence: [ev({ id: 'i1', kind: 'INFRA_EVENT', serviceId: 'database-infrastructure' })],
        previousCauses: prev,
      }),
    );
    expect(r.classification).toBe('INFRASTRUCTURE');
  });

  it('is deterministic', () => {
    expect(correlate(input({ deployments: [deploy()] }))).toEqual(
      correlate(input({ deployments: [deploy()] })),
    );
  });
});

describe('evidence ranking (FR-B8)', () => {
  it('ranks recent, same-service, reliable evidence first and is deterministic', () => {
    const ranked = rankEvidence(
      [
        ev({ id: 'old-note', observedAt: minutesBefore(300), serviceId: 'booking-api' }),
        ev({ id: 'sim-metric', kind: 'METRIC', source: 'SIMULATOR', serviceId: 'booking-api' }),
        ev({ id: 'dep-note', serviceId: 'database-infrastructure' }),
        ev({ id: 'unrelated', serviceId: 'notification-service' }),
      ],
      {
        serviceIds: ['booking-api'],
        affectedServiceIds: ['booking-api', 'customer-portal'],
        detectedAt: T0,
        services: cfg.services,
      },
    );
    // sim-metric 1*1*0.9; dep-note 1*0.6*0.6; old-note ~0.34*1*0.6; unrelated 1*0.3*0.6
    expect(ranked.map((r) => r.id)).toEqual(['sim-metric', 'dep-note', 'old-note', 'unrelated']);
    expect(ranked[0]?.rank).toBeCloseTo(0.9);
  });

  it('decays recency to a floor of 0.2 after 6 hours', () => {
    const [r] = rankEvidence(
      [ev({ id: 'x', observedAt: minutesBefore(600), serviceId: 'booking-api', source: 'SIMULATOR' })],
      {
        serviceIds: ['booking-api'],
        affectedServiceIds: ['booking-api'],
        detectedAt: T0,
        services: cfg.services,
      },
    );
    expect(r?.rank).toBeCloseTo(0.2 * 1 * 0.9);
  });
});

describe('severity mapping and impact (FR-B3, FR-B5)', () => {
  it('maps tier-1 customer-facing error rate to P1 and infra to P2, default otherwise', () => {
    expect(mapSeverity(cfg, { signal: 'error_rate', serviceId: 'booking-api' })).toBe('P1');
    expect(mapSeverity(cfg, { signal: 'infra', serviceId: 'notification-service' })).toBe('P2');
    expect(mapSeverity(cfg, { signal: 'latency', serviceId: 'notification-service' })).toBe('P3');
    expect(mapSeverity(cfg, { signal: 'latency', serviceId: 'unregistered' })).toBe('P3');
  });

  it('affected services include transitive dependents', () => {
    expect(affectedServices(cfg.services, ['database-infrastructure']).sort()).toEqual([
      'auth-service',
      'booking-api',
      'customer-portal',
      'database-infrastructure',
      'notification-service',
      'payment-api',
    ]);
  });

  it('an external vendor outage impacts the services that depend on it', () => {
    expect(affectedServices(cfg.services, ['payment-provider']).sort()).toEqual([
      'customer-portal',
      'payment-api',
      'payment-provider',
    ]);
  });
});

describe('dedup key (FR-B4)', () => {
  it('is stable for the same source/fingerprint/service and differs otherwise', () => {
    const a = dedupKey({ source: 'SIMULATOR', alertId: 'A1', fingerprint: 'fp', serviceId: 'booking-api' });
    expect(a).toBe(
      dedupKey({ source: 'SIMULATOR', alertId: 'A2', fingerprint: 'fp', serviceId: 'booking-api' }),
    );
    expect(a).not.toBe(
      dedupKey({ source: 'SIMULATOR', alertId: 'A1', fingerprint: 'fp', serviceId: 'auth-service' }),
    );
    expect(dedupKey({ source: 'SIMULATOR', alertId: 'A1', serviceId: 's' })).not.toBe(
      dedupKey({ source: 'SIMULATOR', alertId: 'A2', serviceId: 's' }),
    );
  });
});
