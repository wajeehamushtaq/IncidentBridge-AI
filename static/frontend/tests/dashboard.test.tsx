import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { Dashboard, formatMetric, type DashboardView } from '../src/pages/Dashboard';
import { expectNoA11yViolations } from './a11y';
import { calls, handlers, ok } from './bridge-mock';

const m = (value: number | null, unit: 'minutes' | 'percent' | 'count', n: number) => ({
  value,
  unit,
  n,
  definition: 'A definition long enough to read.',
});

const VIEW: DashboardView = {
  filters: {},
  dataOrigin: {
    simulatedIncidents: 2,
    otherIncidents: 1,
    containsSimulatedData: true,
    note: 'Simulated note.',
  },
  truncated: false,
  incidents: {
    total: 3,
    open: 1,
    bySeverity: { P1: 2, P2: 0, P3: 1, P4: 0 },
    p1p2: 2,
    archivedByDemoReset: 1,
  },
  mtta: m(4.5, 'minutes', 2),
  mttr: m(150, 'minutes', 2),
  affectedServices: [{ serviceId: 'booking-api', name: 'Booking API', incidents: 2 }],
  changeFailureRate: m(null, 'percent', 0),
  deploymentsWithSuspectedCause: 1,
  releasesBlockedByPolicy: {
    blocked: 1,
    assessed: 2,
    rate: m(50, 'percent', 2),
    topBlockingGates: [{ gateId: 'g1-load-test-for-db-migration', count: 1 }],
  },
  recoverySuccessRate: m(66.7, 'percent', 3),
  reopenedAfterRegression: { count: 1, reopenedTotal: 1, definition: 'x' },
  crossTeam: {
    tasks: 4,
    teamsPerIncident: m(2, 'count', 3),
    timeToAcknowledge: m(12, 'minutes', 3),
    byTeam: [{ teamId: 'qa', tasks: 2, acknowledged: 1, done: 0 }],
  },
  generatedAt: '2026-12-07T10:00:00.000Z',
  configVersion: 4,
  options: { services: [{ id: 'booking-api', name: 'Booking API' }], teams: [{ id: 'qa', name: 'QA' }] },
};

beforeEach(() => {
  handlers.set('dashboard.get', () => ok(VIEW));
});

describe('Reliability impact dashboard', () => {
  it('formats metrics and shows Unknown without data', () => {
    expect(formatMetric(m(null, 'percent', 0))).toBe('Unknown');
    expect(formatMetric(m(150, 'minutes', 1))).toBe('2.5 h');
    expect(formatMetric(m(66.7, 'percent', 1))).toBe('66.7%');
  });

  it('renders tiles with sample sizes, the simulated-data label and the tables, accessibly', async () => {
    const { container } = render(<Dashboard now={() => new Date('2026-12-07T12:00:00.000Z')} />);
    await screen.findByText('Booking API', { selector: 'td' });
    await expectNoA11yViolations(container);
    expect(screen.getByText('Includes simulated data')).toBeTruthy();
    expect(screen.getByText(/2 of 3 incident\(s\) in this view are simulated/)).toBeTruthy();
    expect(screen.getByText('4.5 min')).toBeTruthy();
    expect(screen.getByText('Unknown')).toBeTruthy(); // change failure rate without deployments
    expect(screen.getByText('g1-load-test-for-db-migration')).toBeTruthy();
    expect(screen.getByText(/archived by a demo reset/)).toBeTruthy();
    expect(calls.find((c) => c.name === 'dashboard.get')?.payload).toMatchObject({
      from: '2026-11-08',
      to: '2026-12-07',
      origin: 'ALL',
      serviceId: null,
    });
  });

  it('applies filters', async () => {
    render(<Dashboard now={() => new Date('2026-12-07T12:00:00.000Z')} />);
    await screen.findByText('Booking API', { selector: 'td' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'P1' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Service' }), { target: { value: 'booking-api' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Data origin' }), {
      target: { value: 'NOT_SIMULATED' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.name === 'dashboard.get').at(-1)?.payload).toMatchObject({
        severities: ['P1'],
        serviceId: 'booking-api',
        origin: 'NOT_SIMULATED',
      }),
    );
  });
});
