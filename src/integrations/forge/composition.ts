/** Composition root: wires the Forge adapters into application services. A new instance is built per invocation. */
import { IncidentService } from '../../modules/incident/application/incident-service';
import { ReleaseService } from '../../modules/release/application/release-service';
import { KvReliabilityHistory } from '../../modules/risk/application/history-store';
import { CommandRunner } from '../../platform/application/command-runner';
import { ConfigurationService } from '../../platform/configuration/configuration-service';
import { DemoService } from '../../platform/demo/demo-service';
import { systemClock, uuidGenerator } from '../../shared/system';
import { log } from './log';
import { ForgeJiraIssueLookup, ForgeQueuePublisher, JiraPlatformIdentity } from './platform';
import { ForgeEntityQuery, ForgeKeyValueStore, ForgeTransactionalStore } from './storage';

export function createAppServices() {
  const store = new ForgeTransactionalStore();
  const query = new ForgeEntityQuery();
  const kv = new ForgeKeyValueStore();
  const publisher = new ForgeQueuePublisher();
  const identity = new JiraPlatformIdentity();
  const clock = systemClock;
  const ids = uuidGenerator;
  const runner = new CommandRunner({ store, publisher, clock, ids, log });
  const config = new ConfigurationService({ store, kv, publisher, clock, ids, log });
  const releases = new ReleaseService({
    runner,
    store,
    query,
    config,
    jira: new ForgeJiraIssueLookup(),
    history: new KvReliabilityHistory(kv),
    clock,
    ids,
  });
  const demo = new DemoService({ runner, kv, config });
  const incidents = new IncidentService({ runner, store, query, kv, config, clock, ids });
  return { store, kv, publisher, identity, config, releases, incidents, demo, clock, ids };
}

export type AppServices = ReturnType<typeof createAppServices>;
