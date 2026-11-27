/** Composition root: wires the Forge adapters into application services. A new instance is built per invocation. */
import { ConfigurationService } from '../../platform/configuration/configuration-service';
import { systemClock, uuidGenerator } from '../../shared/system';
import { log } from './log';
import { ForgeQueuePublisher, JiraPlatformIdentity } from './platform';
import { ForgeKeyValueStore, ForgeTransactionalStore } from './storage';

export function createAppServices() {
  const store = new ForgeTransactionalStore();
  const kv = new ForgeKeyValueStore();
  const publisher = new ForgeQueuePublisher();
  const identity = new JiraPlatformIdentity();
  const config = new ConfigurationService({
    store,
    kv,
    publisher,
    clock: systemClock,
    ids: uuidGenerator,
    log,
  });
  return { store, kv, publisher, identity, config, clock: systemClock, ids: uuidGenerator };
}

export type AppServices = ReturnType<typeof createAppServices>;
