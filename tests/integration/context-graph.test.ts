/**
 * Incident Context Graph through the real services (ingestion, correlation, orchestration, mitigation).
 * The Teamwork Graph gateway is a fake here: this verifies how results are used, NOT the live Atlassian API.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { TeamworkGraphGateway } from '../../src/modules/context/application/ports';
import { createHarness, USERS as U, type Harness } from '../support/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({
    tweak: (c) => {
      c.services = c.services.map((s) =>
        s.id === 'booking-api'
          ? {
              ...s,
              runbooks: [
                { title: 'Booking API runbook', url: 'https://example.atlassian.net/wiki/x/booking' },
              ],
            }
          : s,
      );
    },
  });
});

async function regression() {
  await h.route(
    h.ev(
      'DeploymentEvent',
      {
        deploymentId: 'booking-2.4.0',
        service: 'booking-api',
        phase: 'COMPLETED',
        version: '2.4.0',
        changes: {
          pullRequests: [{ id: 'PR-118', title: 'Reduce DB pool size', url: 'https://git.example/pr/118' }],
          commits: [{ sha: 'a1b2c3d4e5', message: 'pool: max 10' }],
        },
      },
      h.at(-10),
    ),
  );
  const { incidentId } = (await h.route(
    h.ev('MonitoringAlert', {
      alertId: 'A1',
      service: 'booking-api',
      signal: 'error_rate',
      value: 12,
      threshold: 2,
      status: 'FIRING',
      summary: '[Simulated] 5xx',
    }),
  )) as { incidentId: string };
  await h.incidents.triage(await h.actor(U.IC), incidentId, 1, 'P1', U.IC);
  await h.drain(); // response tasks are created in (fake) Jira
  return incidentId;
}

const fakeTwg = (impl: TeamworkGraphGateway['linkedWork']): TeamworkGraphGateway => ({ linkedWork: impl });

describe('Incident Context Graph service', () => {
  it('answers the context questions from real application data, with sources and bases', async () => {
    const id = await regression();
    const g = await h.context.forIncident(await h.actor(U.VIEWER), id);
    expect(g.answers.affectedServices).toEqual(['booking-api', 'notification-service', 'customer-portal']);
    expect(g.answers.owningTeams).toEqual(['development']);
    expect(g.answers.serviceOwners).toEqual([U.DEV]);
    expect(g.answers.relatedChanges[0]).toMatchObject({
      deploymentId: 'booking-2.4.0',
      status: 'HYPOTHESIS',
    });
    expect(g.answers.connectedJiraIssues.length).toBeGreaterThan(0);
    expect(g.answers.runbooks).toEqual([
      {
        serviceId: 'booking-api',
        title: 'Booking API runbook',
        url: 'https://example.atlassian.net/wiki/x/booking',
      },
    ]);
    expect(g.answers.teamsToNotify).toEqual(['development', 'devops']);
    const cause = g.edges.find((e) => e.relation === 'SUSPECTED_CAUSE');
    expect(cause).toMatchObject({ from: 'deployment:booking-2.4.0', basis: 'CORRELATED' });
    expect(g.edges.find((e) => e.to === 'pr:PR-118')?.basis).toBe('SIMULATED');
    expect(g.sources.map((s) => [s.source, s.status])).toEqual([
      ['Service and team registry', 'AVAILABLE'],
      ['Deployments (simulated CI/CD pipeline)', 'AVAILABLE'],
      ['Jira response tasks', 'AVAILABLE'],
      ['Mitigations', 'EMPTY'],
      ['Published postmortems (similar incidents)', 'EMPTY'],
      ['Atlassian Teamwork Graph', 'NOT_CONFIGURED'],
    ]);
  });

  it('a confirmed cause becomes a CONFIRMED edge only after a human decision', async () => {
    const id = await regression();
    let v = await h.incidents.get(await h.actor(U.IC), id);
    v = await h.incidents.startInvestigation(await h.actor(U.IC), id, v.incident.version);
    await h.incidents.decideCause(
      await h.actor(U.DEV),
      id,
      v.incident.version,
      'deployment:booking-2.4.0',
      'CONFIRMED',
      'Pool size regression',
    );
    const g = await h.context.forIncident(await h.actor(U.IC), id);
    expect(
      g.edges.find((e) => e.from === 'deployment:booking-2.4.0' && e.to === `incident:${id}`),
    ).toMatchObject({
      relation: 'CONFIRMED_CAUSE',
      basis: 'CONFIRMED',
    });
  });

  it('uses Teamwork Graph results for connected Jira issues and reports each source status honestly', async () => {
    const id = await regression();
    const seen: string[][] = [];
    const g = await h.context.forIncident(
      await h.actor(U.IC),
      id,
      fakeTwg(async (keys) => {
        seen.push(keys);
        return {
          status: 'AVAILABLE',
          detail: '1 linked pull request',
          results: [
            { issueKey: keys[0]!, pullRequests: [{ id: 'ari:pr/1', title: 'Hotfix' }], deployments: [] },
          ],
        };
      }),
    );
    expect(seen[0]!.length).toBeGreaterThan(0);
    expect(seen[0]!.length).toBeLessThanOrEqual(5);
    expect(g.edges.find((e) => e.basis === 'TEAMWORK_GRAPH')).toMatchObject({
      relation: 'LINKED_PULL_REQUEST',
    });
    expect(g.sources.at(-1)).toMatchObject({ source: 'Atlassian Teamwork Graph', status: 'AVAILABLE' });

    const failing = await h.context.forIncident(
      await h.actor(U.IC),
      id,
      fakeTwg(async () => {
        throw new Error('HTTP 403 scope missing');
      }),
    );
    expect(failing.sources.at(-1)).toMatchObject({ status: 'UNAVAILABLE', detail: 'HTTP 403 scope missing' });
    expect(failing.nodes.length).toBeGreaterThan(5); // the rest of the graph still renders
  });

  it('without connected Jira issues Teamwork Graph is not called', async () => {
    const h2 = await createHarness({ tweak: (c) => (c.jira = null) });
    const { incidentId } = (await h2.route(
      h2.ev('MonitoringAlert', {
        alertId: 'X',
        service: 'auth-service',
        signal: 'latency',
        value: 900,
        threshold: 300,
        status: 'FIRING',
        summary: 'slow',
      }),
    )) as { incidentId: string };
    let called = false;
    const g = await h2.context.forIncident(
      await h2.actor(U.IC),
      incidentId,
      fakeTwg(async () => {
        called = true;
        return { status: 'EMPTY', detail: '', results: [] };
      }),
    );
    expect(called).toBe(false);
    expect(g.sources.at(-1)).toMatchObject({ status: 'EMPTY' });
  });

  it('refuses users without an IncidentBridge role and unknown incidents', async () => {
    const id = await regression();
    await expect(h.context.forIncident(await h.actor(U.STRANGER), id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(h.context.forIncident(await h.actor(U.IC), 'nope')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
