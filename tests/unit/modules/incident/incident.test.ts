import { describe, expect, it } from 'vitest';
import {
  addEvidence,
  applyCorrelation,
  createIncident,
  decideCause,
  dismiss,
  mergeAlert,
  MAX_ALERTS,
  startInvestigation,
  triage,
} from '../../../../src/modules/incident/domain/incident';
import type { AlertRecord, Incident, IncidentEvidence } from '../../../../src/modules/incident/domain/types';

const NOW = new Date('2026-12-02T10:00:00.000Z');

const base = (): Incident =>
  createIncident(
    {
      title: 'Booking API error rate',
      description: '',
      severity: 'P1',
      serviceIds: ['booking-api'],
      affectedServiceIds: ['booking-api', 'customer-portal'],
      source: 'ALERT',
      dedupKey: 'k1',
      detectedAt: NOW.toISOString(),
      businessImpact: { tier: 1, customerFacing: true, note: '' },
    },
    { id: 'inc-1', actorId: 'system:simulator', now: NOW },
  );

const alert = (id: string): AlertRecord => ({
  alertId: id,
  signal: 'error_rate',
  serviceId: 'booking-api',
  value: 12,
  threshold: 2,
  summary: 'Error rate 12%',
  receivedAt: NOW.toISOString(),
});

const evidence = (id: string): IncidentEvidence => ({
  id,
  kind: 'MANUAL_NOTE',
  source: 'USER',
  summary: 'note',
  serviceId: null,
  observedAt: NOW.toISOString(),
  submittedBy: 'u',
});

describe('incident aggregate (docs/workflows/incident.md)', () => {
  it('starts DETECTED with insufficient evidence and no commander', () => {
    expect(base()).toMatchObject({
      status: 'DETECTED',
      classification: 'INSUFFICIENT_EVIDENCE',
      commanderId: null,
      alertCount: 0,
      version: 0,
    });
  });

  it('merging duplicate alerts increments the count and keeps a bounded alert list (I1)', () => {
    let inc = base();
    for (let i = 0; i < MAX_ALERTS + 5; i += 1) inc = mergeAlert(inc, alert(`a${i}`), NOW);
    expect(inc.alertCount).toBe(MAX_ALERTS + 5);
    expect(inc.alerts).toHaveLength(MAX_ALERTS);
    expect(inc.alerts.at(-1)?.alertId).toBe(`a${MAX_ALERTS + 4}`);
  });

  it('a closed incident cannot absorb alerts or evidence', () => {
    const closed = dismiss(base(), 'ic', 'Monitoring false positive', NOW);
    expect(closed.status).toBe('CLOSED');
    expect(() => mergeAlert(closed, alert('x'), NOW)).toThrow(/closed/);
    expect(() => addEvidence(closed, evidence('e'), NOW)).toThrow(/closed/);
  });

  it('triage sets severity and commander and moves to TRIAGED, then investigation', () => {
    const t = triage(base(), { severity: 'P2', commanderId: 'ic-1', now: NOW });
    expect(t).toMatchObject({ status: 'TRIAGED', severity: 'P2', commanderId: 'ic-1' });
    expect(startInvestigation(t, NOW).status).toBe('INVESTIGATING');
    expect(() => triage(t, { severity: 'P1', commanderId: 'ic-1', now: NOW })).toThrow(/not allowed/);
  });

  it('dismissal requires a reason and is only possible while DETECTED', () => {
    expect(() => dismiss(base(), 'ic', 'no', NOW)).toThrow(/reason/);
    const t = triage(base(), { severity: 'P2', commanderId: 'ic-1', now: NOW });
    expect(() => dismiss(t, 'ic', 'False positive alert', NOW)).toThrow(/not allowed/);
  });

  it('evidence ids are unique and bounded', () => {
    const one = addEvidence(base(), evidence('e1'), NOW);
    expect(() => addEvidence(one, evidence('e1'), NOW)).toThrow(/already/);
  });

  describe('cause decisions (I2: only humans confirm)', () => {
    const withCause = (): Incident =>
      applyCorrelation(base(), {
        classification: 'DEPLOYMENT_CORRELATED',
        reasons: ['r'],
        suspectedCauses: [
          {
            id: 'deployment:d1',
            type: 'DEPLOYMENT',
            ref: 'd1',
            title: 't',
            confidence: 'HIGH',
            status: 'HYPOTHESIS',
            score: 3,
            supportingEvidence: [],
            contradictingEvidence: [],
          },
        ],
      });

    it('confirms with actor and note recorded', () => {
      const c = decideCause(withCause(), 'deployment:d1', 'CONFIRMED', 'ic-1', 'Rollback fixed it', NOW);
      expect(c.suspectedCauses[0]).toMatchObject({
        status: 'CONFIRMED',
        decidedBy: 'ic-1',
        decisionNote: 'Rollback fixed it',
      });
    });

    it('refuses unknown causes, short notes, and re-deciding', () => {
      expect(() => decideCause(withCause(), 'nope', 'CONFIRMED', 'ic', 'good note', NOW)).toThrow(
        /not found/,
      );
      expect(() => decideCause(withCause(), 'deployment:d1', 'CONFIRMED', 'ic', 'x', NOW)).toThrow(/note/);
      const once = decideCause(withCause(), 'deployment:d1', 'REJECTED', 'ic', 'Errors predate deploy', NOW);
      expect(() => decideCause(once, 'deployment:d1', 'CONFIRMED', 'ic', 'changed mind', NOW)).toThrow(
        /already/,
      );
    });
  });
});
