import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_SCENARIO_KEYS } from '../../../src/platform/demo/scenarios';
import { DemoScenarios, SCENARIOS } from '../src/pages/DemoScenarios';
import { RolesAdmin } from '../src/pages/RolesAdmin';
import { expectNoA11yViolations } from './a11y';
import { calls, handlers, ok, users } from './bridge-mock';
import { ALICE, BOB } from './fixtures';

const ROLES = [
  'ADMIN',
  'INCIDENT_COMMANDER',
  'RELEASE_MANAGER',
  'ENG_MANAGER',
  'QA',
  'DEVOPS',
  'DEVELOPER',
  'OPS',
  'CRM',
  'PRODUCT',
  'VIEWER',
];

beforeEach(() => {
  users.set(ALICE, 'Wajeeha M');
  users.set(BOB, 'Bob Builder');
  handlers.set('config.getRoles', () =>
    ok({ version: 7, assignments: [{ accountId: ALICE, roles: ['ADMIN'] }], roles: ROLES }),
  );
  handlers.set('config.setRoles', () => ok({ version: 8 }));
  handlers.set('demo.runScenario', () =>
    ok({ scenario: 'deployment-regression', incidentIds: ['inc-9'], results: [] }),
  );
});

describe('Roles tab', () => {
  it('adds a person found in Jira, assigns roles and saves with the expected version', async () => {
    const { container } = render(<RolesAdmin />);
    await screen.findByText('Wajeeha M');
    await expectNoA11yViolations(container);

    fireEvent.change(screen.getByRole('textbox', { name: /search Jira users/ }), {
      target: { value: 'bob' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await screen.findByText('Bob Builder');

    const bobBox = screen.getAllByRole('checkbox', { name: 'RELEASE_MANAGER' })[1]!;
    fireEvent.click(bobBox);
    fireEvent.click(screen.getByRole('button', { name: 'Save roles' }));
    await screen.findByText(/configuration v8/);

    const save = calls.find((c) => c.name === 'config.setRoles')!;
    expect(save.payload).toEqual({
      expectedVersion: 7,
      assignments: [
        { accountId: ALICE, roles: ['ADMIN'] },
        { accountId: BOB, roles: ['VIEWER', 'RELEASE_MANAGER'] },
      ],
    });
    await expectNoA11yViolations(container);
  });

  it('shows server refusals (e.g. lockout protection)', async () => {
    handlers.set('config.setRoles', () => ({
      ok: false,
      error: { code: 'VALIDATION_ERROR', message: 'You cannot remove your own ADMIN role.' },
    }));
    render(<RolesAdmin />);
    await screen.findByText('Wajeeha M');
    fireEvent.click(screen.getByRole('checkbox', { name: 'ADMIN' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save roles' }));
    await screen.findByText(/cannot remove your own ADMIN role/);
  });
});

describe('Demo scenarios tab', () => {
  beforeEach(() => {
    handlers.set('demo.listScenarios', () =>
      ok({
        scenarios: [
          {
            key: 'deployment-regression',
            label: 'A',
            title: 'Deployment regression',
            description: 'Booking API 2.4.0 deploy, then 5xx.',
            expected: ['A P1 incident correlated with the deployment.'],
            lastRun: { at: '2026-12-07T10:00:00.000Z', incidentIds: ['inc-1'], open: ['inc-1'] },
          },
          {
            key: 'dependency-outage',
            label: 'C',
            title: 'Third-party outage',
            description: 'Payment Provider outage.',
            expected: ['Classified as third-party.'],
            lastRun: null,
          },
        ],
      }),
    );
    handlers.set('demo.getTelemetryProfiles', () =>
      ok({ profiles: [{ serviceId: 'booking-api', name: 'Booking API', profile: 'RECOVERING' }] }),
    );
    handlers.set('demo.runScenario', () => ok({ incidentIds: ['inc-2'] }));
    handlers.set('demo.setTelemetryProfile', () => ok({ serviceId: 'booking-api', profile: 'REGRESSING' }));
    handlers.set('demo.reset', () =>
      ok({ archived: ['inc-1'], failed: [], telemetryProfilesReset: 7, kept: 'Audit records are kept.' }),
    );
  });

  it('the fallback list has exactly the scenarios the server accepts', () => {
    expect(SCENARIOS.map((s) => s.key)).toEqual([...DEMO_SCENARIO_KEYS]);
  });

  it('shows descriptions and expected outcomes, blocks a duplicate run, and runs another scenario', async () => {
    const { container } = render(<DemoScenarios />);
    await screen.findByText('Payment Provider outage.');
    await expectNoA11yViolations(container);
    expect(screen.getByText('A P1 incident correlated with the deployment.')).toBeTruthy();
    expect(screen.getByText(/Previous run still open: inc-1/)).toBeTruthy();
    const [a, c] = screen.getAllByRole('button', { name: 'Run scenario' });
    expect((a as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(c!);
    await screen.findByText(/Scenario C \(Third-party outage\): done/);
    expect(calls.find((x) => x.name === 'demo.runScenario')?.payload).toEqual({
      scenario: 'dependency-outage',
    });
  });

  it('changes a simulated telemetry profile', async () => {
    render(<DemoScenarios />);
    const sel = await screen.findByRole('combobox', { name: /Booking API/ });
    fireEvent.change(sel, { target: { value: 'REGRESSING' } });
    await waitFor(() =>
      expect(calls.find((x) => x.name === 'demo.setTelemetryProfile')?.payload).toEqual({
        serviceId: 'booking-api',
        profile: 'REGRESSING',
      }),
    );
  });

  it('reset needs a confirmation step and reports what was kept', async () => {
    render(<DemoScenarios />);
    await screen.findByText('Payment Provider outage.');
    fireEvent.click(screen.getByRole('button', { name: 'Reset demo…' }));
    expect(calls.some((x) => x.name === 'demo.reset')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    await screen.findByText(/1 simulated incident\(s\) archived/);
    expect(screen.getByText(/Audit records are kept/)).toBeTruthy();
  });
});
