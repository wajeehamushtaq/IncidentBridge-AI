import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { Recovery } from '../src/components/Recovery';
import type { IncidentView, RecoveryMonitor } from '../src/incident-types';
import { expectNoA11yViolations } from './a11y';
import { calls, handlers, ok } from './bridge-mock';
import { incidentView } from './fixtures';

const T = (m: number) => new Date(Date.parse('2026-12-07T10:00:00.000Z') + m * 60_000).toISOString();

const monitor = (status: RecoveryMonitor['status'], healthy = 6): RecoveryMonitor => ({
  configVersion: 7,
  startedAt: T(0),
  notBefore: T(0),
  status,
  evaluatedAt: T(healthy),
  restoredAt: null,
  unmonitoredServiceIds: ['notification-service'],
  services: [
    {
      serviceId: 'booking-api',
      policy: {
        id: 'booking-api-recovery',
        name: 'Booking API recovery',
        conditions: [
          { metric: 'error_rate_5xx_pct', operator: 'LT', threshold: 1, regressionThreshold: 5 },
          { metric: 'latency_p95_ms', operator: 'LT', threshold: 300 },
        ],
        healthyWindowMinutes: 5,
        minConsecutiveHealthy: 5,
        regressionConsecutive: 2,
        recoveryTimeoutMinutes: 30,
        postRestoreWatchMinutes: 30,
        maxSampleGapMinutes: 3,
      },
      samples: Array.from({ length: healthy }, (_, i) => ({
        sampleId: `sim:booking-api:${i}`,
        serviceId: 'booking-api',
        observedAt: T(i + 1),
        receivedAt: T(i + 1),
        metrics: { error_rate_5xx_pct: 0.3, latency_p95_ms: 200 },
        sourceKind: 'SIMULATED' as const,
        provider: 'incidentbridge-simulator',
      })),
      status: status === 'MONITORING' ? 'MONITORING' : status,
      decidedAt: status === 'MONITORING' ? null : T(healthy),
      streak: { count: 3, since: T(1), spanMinutes: 2 },
      latest: {
        sampleId: 'x',
        observedAt: T(healthy),
        verdict: 'HEALTHY',
        conditions: [
          {
            metric: 'error_rate_5xx_pct',
            operator: 'LT',
            threshold: 1,
            regressionThreshold: 5,
            value: 0.3,
            outcome: 'HEALTHY',
          },
          {
            metric: 'latency_p95_ms',
            operator: 'LT',
            threshold: 300,
            regressionThreshold: null,
            value: 200,
            outcome: 'HEALTHY',
          },
        ],
      },
      reasons: ["Recovered under policy 'booking-api-recovery': 6 consecutive healthy samples."],
    },
  ],
});

const verifying = (status: RecoveryMonitor['status'], actions: IncidentView['allowedActions'] = []) => {
  const v = incidentView({
    status: 'VERIFYING',
    recovery: {
      round: 1,
      startedAt: T(0),
      notBefore: T(0),
      status: status === 'RECOVERED' ? 'READY' : 'NOT_READY',
      confirmedBy: null,
      confirmedAt: null,
      checks: [
        {
          id: 'MONITORING_HEALTHY',
          requirement: 'MONITORING_HEALTHY',
          serviceId: null,
          status: status === 'RECOVERED' ? 'PASSED' : 'MISSING',
          evidenceRef: null,
          verifiedBy: status === 'RECOVERED' ? 'system' : null,
          at: null,
          note: '',
        },
      ],
      monitor: monitor(status),
    },
  });
  v.allowedActions = actions;
  return v;
};

describe('Recovery verification engine panel', () => {
  beforeEach(() => handlers.clear());

  it('shows the policy decision, thresholds, simulated label and evidence, accessibly', async () => {
    const { container } = render(
      <Recovery view={verifying('RECOVERED', ['confirmRestoration'])} onChanged={() => undefined} />,
    );
    expect(screen.getAllByText('RECOVERED').length).toBeGreaterThan(0);
    expect(screen.getByText('Simulated telemetry')).toBeTruthy();
    expect(screen.getByText(/Recovery verified by policy/)).toBeTruthy();
    expect(screen.getByText('HTTP 5xx error rate')).toBeTruthy();
    expect(screen.getByText('Monitoring healthy (decided by the recovery policy)')).toBeTruthy();
    expect(screen.getByText(/No recovery policy covers: notification-service/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm service restored' })).toBeTruthy();
    expect(screen.getAllByRole('img', { name: /; healthy / })).toHaveLength(2); // one trend per condition
    await expectNoA11yViolations(container);
  });

  it('shows progress while monitoring and collects telemetry through the resolver', async () => {
    const changed: IncidentView[] = [];
    handlers.set('recovery.collectTelemetry', () =>
      ok({ result: { accepted: 2, duplicates: 0, status: 'MONITORING' }, view: verifying('MONITORING') }),
    );
    render(
      <Recovery view={verifying('MONITORING', ['collectTelemetry'])} onChanged={(v) => changed.push(v)} />,
    );
    expect(screen.getByText(/restoration stays blocked/)).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Consecutive healthy samples: 3 of 5' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Collect telemetry' }));
    await waitFor(() => expect(changed).toHaveLength(1));
    expect(calls.at(-1)).toMatchObject({
      name: 'recovery.collectTelemetry',
      payload: { incidentId: 'inc-1' },
    });
    expect(screen.getByText('2 new sample(s), 0 already recorded.')).toBeTruthy();
  });

  it('explains a regression and hides restoration', () => {
    render(<Recovery view={verifying('REGRESSED')} onChanged={() => undefined} />);
    expect(screen.getByText(/Regression detected/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm service restored' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Collect telemetry' })).toBeNull();
  });
});
