/**
 * End-to-end contract: the real simulator script (scripts/simulate.mts) talks HTTP to the same ingestion pipeline
 * the Forge web trigger uses (handleIngest + IncidentService), backed by in-memory adapters.
 */
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  InMemoryKeyValueStore,
  InMemoryTransactionalStore,
  RecordingPublisher,
} from '../../src/integrations/memory';
import { IncidentService } from '../../src/modules/incident/application/incident-service';
import { createIngestionRouter } from '../../src/modules/incident/application/ingestion-router';
import { MitigationService } from '../../src/modules/mitigation/application/mitigation-service';
import { CommandRunner } from '../../src/platform/application/command-runner';
import { resolveActor } from '../../src/platform/authorization/resolve-actor';
import { ConfigurationService } from '../../src/platform/configuration/configuration-service';
import { createNexaWorkTemplate } from '../../src/platform/configuration/templates/nexawork';
import { handleIngest } from '../../src/platform/ingestion/handler';
import { systemClock, uuidGenerator } from '../../src/shared/system';

const run = promisify(execFile);
const SECRET = 'contract-test-secret-0123456789abcdef0123';
let server: Server;
let url: string;
let store: InMemoryTransactionalStore;
let incidents: IncidentService;
let configSvc: ConfigurationService;
let runner: CommandRunner;
const identity = { isJiraAdmin: async (id: string) => id === 'admin' };

beforeAll(async () => {
  store = new InMemoryTransactionalStore();
  const kv = new InMemoryKeyValueStore(systemClock);
  const publisher = new RecordingPublisher();
  configSvc = new ConfigurationService({ store, kv, publisher, clock: systemClock, ids: uuidGenerator });
  const cfg = createNexaWorkTemplate({ adminAccountId: 'admin' });
  cfg.roleAssignments.push({ accountId: 'ic', roles: ['INCIDENT_COMMANDER'] });
  const admin = await resolveActor('admin', configSvc, identity);
  await configSvc.saveDraft(admin, cfg);
  await configSvc.activate(admin, 0);
  runner = new CommandRunner({ store, publisher, clock: systemClock, ids: uuidGenerator });
  incidents = new IncidentService({
    runner,
    store,
    query: store,
    kv,
    config: configSvc,
    clock: systemClock,
    ids: uuidGenerator,
  });

  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      void handleIngest(
        { method: req.method ?? 'GET', headers: req.headers as Record<string, string | undefined>, body },
        {
          secret: SECRET,
          kv,
          store,
          clock: systemClock,
          ids: uuidGenerator,
          ingest: createIngestionRouter(
            incidents,
            new MitigationService({
              runner,
              store,
              query: store,
              config: configSvc,
              clock: systemClock,
              ids: uuidGenerator,
            }),
          ),
        },
      ).then((r) => {
        res.writeHead(r.statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r.body));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const simulate = async (command: string, secret = SECRET, extra: string[] = []) => {
  const { stderr } = await run(process.execPath, ['scripts/simulate.mts', command, ...extra], {
    env: { ...process.env, INGEST_URL: url, INGEST_HMAC_SECRET: secret, NODE_NO_WARNINGS: '1' },
  });
  return stderr.split('\n').filter((l) => l.startsWith('[simulator]'));
};
const openIncidents = async () =>
  (await incidents.list(await resolveActor('ic', configSvc, identity), { openOnly: true, limit: 50 })).items;

describe('simulator <-> ingestion contract', () => {
  it('scenario6: duplicates collapse into one incident (3 deliveries, 2 re-fires)', async () => {
    const lines = await simulate('scenario6');
    expect(lines.map((l) => l.match(/HTTP (\d+)/)?.[1])).toEqual(['202', '200', '200', '202', '202']);
    const open = await openIncidents();
    expect(open).toHaveLength(1);
    expect(open[0]?.alertCount).toBe(3);
  });

  it('scenario2: deployment then alert produces a deployment-correlated incident', async () => {
    await simulate('scenario2');
    const bookingP1 = (await openIncidents()).filter((i) => i.classification === 'DEPLOYMENT_CORRELATED');
    expect(bookingP1.length).toBeGreaterThanOrEqual(1);
    expect(bookingP1[0]?.severity).toBe('P1');
  });

  it('scenario3: infrastructure incident is not blamed on a release', async () => {
    await simulate('scenario3');
    const infra = (await openIncidents()).find((i) => i.serviceIds.includes('database-infrastructure'));
    expect(infra?.classification).toBe('INFRASTRUCTURE');
  });

  it('scenario4: competing evidence => insufficient evidence', async () => {
    await simulate('scenario4');
    const portal = (await openIncidents()).find((i) => i.serviceIds.includes('customer-portal'));
    expect(portal?.classification).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('scenario-migration (demo B): the deployment with an irreversible migration is the correlated hypothesis', async () => {
    const before = new Set((await openIncidents()).map((i) => i.id));
    await simulate('scenario-migration');
    const created = (await openIncidents()).filter((i) => !before.has(i.id));
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      classification: 'DEPLOYMENT_CORRELATED',
      serviceIds: ['booking-api'],
    });
  });

  it('scenario-vendor (demo C): an external dependency outage is classified as third-party', async () => {
    await simulate('scenario-vendor');
    const inc = (await openIncidents()).find((i) => i.serviceIds.includes('payment-api'));
    expect(inc?.classification).toBe('THIRD_PARTY');
  });

  it('metric-sample: a signed sample is authenticated and validated (no recovery sink wired here)', async () => {
    const lines = await simulate('metric-sample', SECRET, ['--service', 'booking-api', '--degraded']);
    expect(lines[0]).toMatch(/HTTP 20[02]/);
  });

  it('security: wrong secret => 401 and audited; replayed request => 401', async () => {
    const bad = await simulate('bad-signature');
    expect(bad[0]).toMatch(/HTTP 401/);
    expect(store.audit.some((a) => a.action === 'ingest.authenticate' && a.outcome === 'DENIED')).toBe(true);
    const replay = await simulate('replay');
    const [first, second] = replay.map((l) => l.match(/HTTP (\d+)/)?.[1]);
    expect(['200', '202']).toContain(first); // accepted or ignored depending on open incidents
    expect(second).toBe('401'); // the identical signed request is refused
  });
}, 60_000);
