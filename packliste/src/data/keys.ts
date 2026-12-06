export const STORAGE_PREFIX = "packliste:";
/** Bookkeeping per browser; never part of an export or a synced family. */
export const SYNC_PREFIX = `${STORAGE_PREFIX}sync:`;

export const K = {
  currentUser: `${STORAGE_PREFIX}current-user`,
  currentFamilyId: `${STORAGE_PREFIX}current-family-id`,
  families: `${STORAGE_PREFIX}families`,
  familyPrefix: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:`,
  members: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:members`,
  persons: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:persons`,
  conditions: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:conditions`,
  categories: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:categories`,
  items: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:items`,
  trips: (familyId: string) => `${STORAGE_PREFIX}family:${familyId}:trips`,
  tripItems: (tripId: string) => `${STORAGE_PREFIX}trip:${tripId}:items`,
  // Migrations-Flags pro Familie (one-shot)
  migrated: (familyId: string, name: string) =>
    `${STORAGE_PREFIX}family:${familyId}:migrated:${name}`,
  /** ISO-Timestamp der letzten lokalen Änderung an dieser Familie. */
  familyChangedAt: (familyId: string) => `${SYNC_PREFIX}family:${familyId}:changed-at`,
  /** Stand, der zuletzt erfolgreich hochgeladen oder geholt wurde. */
  familySyncedAt: (familyId: string) => `${SYNC_PREFIX}family:${familyId}:synced-at`,
};
