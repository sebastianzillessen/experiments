import type { DataProvider } from "../data/DataProvider";

export class ReadOnlyError extends Error {
  constructor() {
    super("Deine Rolle erlaubt nur das Ansehen.");
    this.name = "ReadOnlyError";
  }
}

// Every call that changes the family's data.
const MUTATIONS = new Set<keyof DataProvider>([
  "renameFamily",
  "createPerson",
  "updatePerson",
  "deletePerson",
  "upsertCategory",
  "updateCategory",
  "deleteCategory",
  "moveCategory",
  "reorderCategories",
  "createCustomCondition",
  "deleteCustomCondition",
  "createPackingItem",
  "updatePackingItem",
  "deletePackingItem",
  "movePackingItem",
  "reorderPackingItems",
  "createTrip",
  "duplicateTrip",
  "updateTrip",
  "archiveTrip",
  "unarchiveTrip",
  "deleteTrip",
  "setTripItemPacked",
  "addAdhocTripItem",
  "updateTripItem",
  "deleteTripItem",
  "restoreTripItem",
  "mergeTemplatesIntoTrip",
  "rebuildTripItemsFromTemplates",
  "importSnapshot",
]);

/**
 * A viewer's provider: changes throw instead of landing in localStorage,
 * where the next pull would silently undo them anyway. Throwing (not a no-op)
 * stops the caller before it uses a missing return value.
 */
export function readOnly(provider: DataProvider): DataProvider {
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (MUTATIONS.has(prop as keyof DataProvider)) {
        return () => {
          throw new ReadOnlyError();
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
