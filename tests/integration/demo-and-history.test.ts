import { describe, expect, it } from 'vitest';
import {
  FixedClock,
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
  SequentialIds,
} from '../../src/integrations/memory';
import { historyKey, KvReliabilityHistory } from '../../src/modules/risk/application/history-store';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createDefaultConfiguration } from '../../src/platform/configuration/defaults';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';
import { validateConfiguration } from '../../src/platform/configuration/validate';
import { DemoService } from '../../src/platform/demo/demo-service';

const ADMIN = 'admin-1';
const identity = { isJiraAdmin: async (id: string) => id === ADMIN };

async function setup(config: unknown) {
  const clock = new FixedClock();
  const ids = new SequentialIds();
  const store = new InMemoryTransactionalStore();
  const kv = new InMemoryKeyValueStore(clock);
  const publisher = new RecordingPublisher();
  const configSvc = new ConfigurationService({ store, kv, publisher, clock, ids });
  const admin = await resolveActor(ADMIN, configSvc, identity);
  await configSvc.saveDraft(admin, config);
  await configSvc.activate(admin, 0);
  const demo = new DemoService({
    runner: new CommandRunner({ store, publisher, clock, ids }),
    kv,
    config: configSvc,
  });
  return { demo, kv, store, actor: (id: string) => resolveActor(id, configSvc, identity) };
}

describe('NexaWork template', () => {
  it('is a valid configuration with the seven demo services (one external vendor) and eight teams', () => {
    const r = validateConfiguration(createNexaWorkTemplate({ adminAccountId: ADMIN }));
    expect(r.errors).toEqual([]);
    expect(r.config?.services).toHaveLength(7);
    expect(r.config?.services.filter((x) => x.kind === 'EXTERNAL').map((x) => x.id)).toEqual([
      'payment-provider',
    ]);
    expect(r.config?.teams).toHaveLength(8);
    expect(r.config?.organization.demoMode).toBe(true);
  });
});

describe('demo history seed', () => {
  it('seeds idempotently and is audited', async () => {
    const { demo, kv, store, actor } = await setup(createNexaWorkTemplate({ adminAccountId: ADMIN }));
    const admin = await actor(ADMIN);
    await demo.seedHistory(admin);
    await demo.seedHistory(admin);
    const h = await new KvReliabilityHistory(kv).forServices(['booking-api']);
    expect(h.status === 'AVAILABLE' && h.incidents.map((i) => i.id)).toEqual(['DEMO-INC-031']);
    expect(store.audit.filter((a) => a.action === 'demo.seed' && a.outcome === 'SUCCESS')).toHaveLength(2);
  });

  it('is refused outside demo mode (even for admins) and for non-admins', async () => {
    const { demo, kv, store, actor } = await setup(
      createDefaultConfiguration({ adminAccountId: ADMIN, organizationName: 'Prod' }),
    );
    await expect(demo.seedHistory(await actor(ADMIN))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demo.seedHistory(await actor('someone'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await kv.get(historyKey('booking-api'))).toBeUndefined();
    expect(store.audit.filter((a) => a.outcome === 'DENIED')).toHaveLength(2);
  });
});

describe('KvReliabilityHistory', () => {
  it('merges by id across services and bounds stored incidents', async () => {
    const kv = new InMemoryKeyValueStore(new FixedClock());
    const h = new KvReliabilityHistory(kv);
    const inc = (id: string, at: string) => ({
      id,
      title: id,
      serviceIds: ['a', 'b'],
      tags: [],
      occurredAt: at,
      severity: 'P2',
    });
    await h.record('a', { incidents: [inc('i1', '2026-01-01T00:00:00.000Z')] });
    await h.record('b', { incidents: [inc('i1', '2026-01-01T00:00:00.000Z')] });
    await h.record('a', { preventionActions: [{ id: 'p1', title: 'p', serviceId: 'a', status: 'OPEN' }] });
    await h.record('a', { preventionActions: [{ id: 'p1', title: 'p', serviceId: 'a', status: 'DONE' }] });
    const ctx = await h.forServices(['a', 'b']);
    expect(ctx).toMatchObject({
      status: 'AVAILABLE',
      incidents: [{ id: 'i1' }],
      preventionActions: [{ id: 'p1', status: 'DONE' }],
    });
    for (let n = 0; n < 105; n += 1)
      await h.record('a', { incidents: [inc(`x${n}`, new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString())] });
    const all = await kv.get<{ incidents: unknown[] }>(historyKey('a'));
    expect(all?.incidents).toHaveLength(100);
  });
});
