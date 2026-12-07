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

    fireEvent.change(screen.getByRole('textbox', { name: /search Jira users/ }), { target: { value: 'bob' } });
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
  it('lists exactly the scenarios the server accepts', () => {
    expect(SCENARIOS.map((s) => s.key)).toEqual([...DEMO_SCENARIO_KEYS]);
  });

  it('runs a scenario and reports the result', async () => {
    const { container } = render(<DemoScenarios />);
    await expectNoA11yViolations(container);
    fireEvent.click(screen.getAllByRole('button', { name: 'Run scenario' })[0]!);
    await screen.findByText(/1 incident\(s\) created or updated/);
    await waitFor(() =>
      expect(calls.find((c) => c.name === 'demo.runScenario')?.payload).toEqual({
        scenario: 'deployment-regression',
      }),
    );
  });
});
