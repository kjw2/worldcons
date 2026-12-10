import {
  listManagedSearchProjectionIds,
  ManagedSearchInventoryChangedError,
  runNativeSearchProjectionSync,
  syncManagedSearchProjectionBatch,
  type SearchProjectionSyncBindings,
} from "./search-projection-sync";

export const MANAGED_SEARCH_SYNC_BATCH_SIZE = 12;
const MAX_INVENTORY_ROUNDS = 3;

type ManagedBatchResult = Awaited<ReturnType<typeof syncManagedSearchProjectionBatch>>;
type FullSyncResult = Awaited<ReturnType<typeof runNativeSearchProjectionSync>>;
type TerminalResult = FullSyncResult | { inventoryChanged: true };

/**
 * The main web/test TypeScript compilation cannot import Cloudflare's
 * WorkflowStep runtime module. Keep the checkpoint algorithm portable,
 * while the Worker entrypoint owns real durable step.do operations.
 */
export interface SearchSyncCheckpointAdapter {
  inventory(name: string, read: () => Promise<string[]>): Promise<string[]>;
  managed(name: string, sync: () => Promise<ManagedBatchResult>): Promise<ManagedBatchResult>;
  terminal(name: string, reconcile: () => Promise<TerminalResult>): Promise<TerminalResult>;
}

export async function runCheckpointedSearchProjectionSync(
  bindings: SearchProjectionSyncBindings,
  step: SearchSyncCheckpointAdapter,
  label: string,
) {
  let previousIds = new Set<string>();
  let managedBatches = 0;
  const changes = { added: 0, changed: 0, removed: 0, unchanged: 0 };
  for (let round = 0; round < MAX_INVENTORY_ROUNDS; round++) {
    const prefix = round === 0 ? label : `${label}-refresh-${round}`;
    const ids = await step.inventory(`${prefix}-managed-inventory`,
      () => listManagedSearchProjectionIds(bindings.WORLDCONS_CORE));
    const uncheckedIds = ids.filter(id => !previousIds.has(id));
    for (let start = 0; start < uncheckedIds.length; start += MANAGED_SEARCH_SYNC_BATCH_SIZE) {
      const batch = uncheckedIds.slice(start, start + MANAGED_SEARCH_SYNC_BATCH_SIZE);
      const result = await step.managed(
        `${prefix}-managed-${String(start / MANAGED_SEARCH_SYNC_BATCH_SIZE + 1).padStart(4, "0")}`,
        () => syncManagedSearchProjectionBatch(bindings, batch));
      if (result.processed !== batch.length) throw new Error("search_projection.managed_batch_incomplete");
      managedBatches++;
      for (const key of ["added", "changed", "removed", "unchanged"] as const) changes[key] += result.changes[key];
    }
    previousIds = new Set(ids);

    const result = await step.terminal(`${prefix}-unmanaged-reconcile`, async () => {
      try {
        return await runNativeSearchProjectionSync(bindings, { preverifiedManagedIds: ids });
      } catch (error) {
        // This mismatch is raised before reconciliation writes. Checkpoint it
        // so existing retries never rerun reconciliation with the stale inventory.
        if (error instanceof ManagedSearchInventoryChangedError) return { inventoryChanged: true };
        throw error;
      }
    });
    if (!("inventoryChanged" in result)) {
      return { ...result, managedChecked: ids.length, managedChanges: changes, managedBatches };
    }
  }
  throw new ManagedSearchInventoryChangedError();
}
