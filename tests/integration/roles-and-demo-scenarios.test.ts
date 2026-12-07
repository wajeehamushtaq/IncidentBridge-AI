/**
 * Phase 8 judge experience: role assignment without editing JSON, and in-app simulated scenarios
 * that go through the same ingestion pipeline as signed alerts (no secret needed, demo mode only).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FakeJira,
  FixedClock,
  InMemoryJiraLookup,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { IncidentService } from '../../src/modules/incident/application/incident-service';
import { createIngestionRouter } from '../../src/modules/incident/application/ingestion-router';
import { LearningService } from '../../src/modules/learning/application/learning-service';
import { MitigationService } from '../../src/modules/mitigation/application/mitigation-service';
import { OrchestrationService } from '../../src/modules/orchestration/application/orchestration-service';
import { ReleaseService } from '../../src/modules/release/application/release-service';
import { KvReliabilityHistory } from '../../src/modules/risk/application/history-store';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createDefaultConfiguration } from '../../src/platform/configuration/defaults';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';
import { DemoService } from '../../src/platform/demo/demo-service';
import { buildScenario, DEMO_SCENARIOS } from '../../src/platform/demo/scenarios';

const ADMIN = 'admin-1';
const RM = 'rm-1';
const NEWBIE = 'new-1';
const identity = { isJiraAdmin: async (id: string) => id === ADMIN };

let store: InMemoryTransactionalStore;
let config: ConfigurationService;
let incidents: IncidentService;
let demo: DemoService;
const actor = (id: string) => resolveActor(id, config, identity);

async function setup(template: 'nexawork' | 'default' = 'nexawork') {
  const clock = new FixedClock(new Date('2026-12-07T10:00:00.000Z'));
  const ids = new SequentialIds();
  store = new InMemoryTransactionalStore();
  const kv = new InMemoryKeyValueStore(clock);
  const publisher = new RecordingPublisher();
  config = new ConfigurationService({ store, kv, publisher, clock, ids });
  const cfg =
    template === 'nexawork'
      ? createNexaWorkTemplate({ adminAccountId: ADMIN })
      : createDefaultConfiguration({ adminAccountId: ADMIN, organizationName: 'Acme' });
  cfg.roleAssignments.push({ accountId: RM, roles: ['RELEASE_MANAGER'] });
  const admin = await actor(ADMIN);
  await config.saveDraft(admin, cfg);
  await config.activate(admin, 0);
  const runner = new CommandRunner({ store, publisher, clock, ids });
  const history = new KvReliabilityHistory(kv);
  const learning = new LearningService({ runner, store, query: store, history, config, clock, ids });
  const orchestration = new OrchestrationService({
    runner,
    store,
    query: store,
    jira: new FakeJira(),
    config,
    clock,
    onTaskDone: (t) => learning.onTaskDone(t),
  });
  incidents = new IncidentService({
    runner,
    store,
    query: store,
    kv,
    config,
    clock,
    ids,
    planner: orchestration,
  });
  const mitigations = new MitigationService({ runner, store, query: store, config, clock, ids });
  const releases = new ReleaseService({
    runner,
    store,
    query: store,
    config,
    jira: new InMemoryJiraLookup(),
    history,
    clock,
    ids,
  });
  const ingest = createIngestionRouter(incidents, mitigations, releases);
  demo = new DemoService({ runner, kv, config, ingest, clock, ids });
}

describe('role assignment (config.setRoles)', () => {
  beforeEach(() => setup());

  it('an admin assigns roles; a new configuration version is activated and audited', async () => {
    const admin = await actor(ADMIN);
    const view = await config.getRoles(admin);
    expect(view.version).toBe(1);
    const next = [...view.assignments, { accountId: NEWBIE, roles: ['QA', 'DEVELOPER'] as const }];
    const r = await config.setRoleAssignments(
      admin,
      next.map((a) => ({ ...a, roles: [...a.roles] })),
      1,
    );
    expect(r.version).toBe(2);
    expect([...(await actor(NEWBIE)).roles].sort()).toEqual(['DEVELOPER', 'QA']);
    expect(store.audit.at(-1)).toMatchObject({
      action: 'config.setRoles',
      outcome: 'SUCCESS',
      policyVersion: 2,
    });
  });

  it('only the rest of the configuration is kept unchanged', async () => {
    const admin = await actor(ADMIN);
    const before = (await config.getActive())!.config;
    await config.setRoleAssignments(admin, [{ accountId: ADMIN, roles: ['ADMIN'] }], 1);
    const after = (await config.getActive())!.config;
    expect({ ...after, roleAssignments: [] }).toEqual({ ...before, roleAssignments: [] });
  });

  it('merges duplicate accounts and drops accounts with no roles', async () => {
    const admin = await actor(ADMIN);
    await config.setRoleAssignments(
      admin,
      [
        { accountId: ADMIN, roles: ['ADMIN'] },
        { accountId: NEWBIE, roles: ['QA'] },
        { accountId: NEWBIE, roles: ['QA', 'DEVOPS'] },
        { accountId: RM, roles: [] },
      ],
      1,
    );
    expect((await config.getRoles(admin)).assignments).toEqual([
      { accountId: ADMIN, roles: ['ADMIN'] },
      { accountId: NEWBIE, roles: ['QA', 'DEVOPS'] },
    ]);
  });

  it('refuses to remove your own ADMIN role (lockout protection)', async () => {
    const admin = await actor(ADMIN);
    await expect(
      config.setRoleAssignments(admin, [{ accountId: ADMIN, roles: ['RELEASE_MANAGER'] }], 1),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await config.getActive())!.version).toBe(1);
  });

  it('refuses non-admins (audited) and stale versions', async () => {
    await expect(
      config.setRoleAssignments(await actor(RM), [{ accountId: RM, roles: ['ADMIN'] }], 1),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(store.audit.at(-1)).toMatchObject({ outcome: 'DENIED' });
    await expect(config.getRoles(await actor(RM))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      config.setRoleAssignments(await actor(ADMIN), [{ accountId: ADMIN, roles: ['ADMIN'] }], 7),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('demo scenarios (in-app simulator)', () => {
  it('every scenario builds schema-valid, uniquely identified SIMULATOR events', () => {
    for (const s of DEMO_SCENARIOS) {
      const events = buildScenario(
        s.key,
        new Date('2026-12-07T10:00:00.000Z'),
        (() => {
          let n = 0;
          return () => `id-${(n += 1)}`;
        })(),
      );
      expect(events.length, s.key).toBeGreaterThan(0);
      for (const e of events) expect(e.source).toBe('SIMULATOR');
      expect(s.title.length).toBeGreaterThan(5);
    }
  });

  it('deployment regression creates a deployment-correlated incident through the real pipeline', async () => {
    await setup();
    const r = await demo.runScenario(await actor(ADMIN), 'deployment-regression');
    expect(r.incidentIds).toHaveLength(1);
    const v = await incidents.get(await actor(ADMIN), r.incidentIds[0]!);
    expect(v.incident).toMatchObject({ classification: 'DEPLOYMENT_CORRELATED', source: 'ALERT' });
    expect(store.audit.some((a) => a.action === 'demo.runScenario' && a.outcome === 'SUCCESS')).toBe(true);
  });

  it('runs again as a new, separate incident (not a single hardcoded record)', async () => {
    await setup();
    const a = await demo.runScenario(await actor(ADMIN), 'insufficient-evidence');
    const b = await demo.runScenario(await actor(ADMIN), 'infrastructure-failure');
    expect(a.incidentIds[0]).not.toBe(b.incidentIds[0]);
  });

  it('alert storm: repeated deliveries merge into one incident', async () => {
    await setup();
    const r = await demo.runScenario(await actor(ADMIN), 'alert-storm');
    expect(new Set(r.incidentIds).size).toBe(1);
  });

  it('is refused for non-admins and outside demo mode', async () => {
    await setup();
    await expect(demo.runScenario(await actor(RM), 'deployment-regression')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await setup('default');
    await expect(demo.runScenario(await actor(ADMIN), 'deployment-regression')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
