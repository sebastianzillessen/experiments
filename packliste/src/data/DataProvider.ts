import type {
  User,
  Family,
  Member,
  Person,
  Condition,
  Category,
  PackingItem,
  Trip,
  TripItem,
  PresetKey,
} from "../types";

export interface CreateTripParams {
  familyId: string;
  name: string;
  startDate?: string;
  endDate?: string;
  durationDays: number;
  /** Reiseziel (Freitext) für die Wetter-Vorhersage. */
  destination?: string;
  conditions: string[];
  hasWasher: boolean;
  washIntervalDays?: number;
  /** Mitreisende Personen. undefined = alle (keine Einschränkung). */
  personIds?: string[];
}

export interface DataProvider {
  // Auth. Without Supabase config (dev, tests) signIn is a local stand-in;
  // with it, setAuthUser mirrors the Supabase session.
  getCurrentUser(): User | null;
  signIn(name: string, email: string): User;
  signOut(): void;
  setAuthUser(user: User | null): void;
  updateCurrentUser(patch: Partial<Pick<User, "name" | "email">>): User;

  // Family
  listFamilies(): Family[];
  getCurrentFamily(): Family | null;
  setCurrentFamily(familyId: string): void;
  createFamily(name: string, personNames: string[], presetKey: PresetKey): string;
  renameFamily(id: string, name: string): void;

  // Members: a local cache of the server's list.
  listMembers(familyId: string): Member[];
  setMembers(familyId: string, members: Member[]): void;

  // Persons
  listPersons(familyId: string): Person[];
  createPerson(
    familyId: string,
    name: string,
    color?: string,
    linkedUserId?: string,
    initials?: string,
    isPet?: boolean,
  ): string;
  updatePerson(id: string, patch: Partial<Omit<Person, "id" | "familyId">>): void;
  deletePerson(id: string): void;

  // Categories
  listCategories(familyId: string): Category[];
  /** Erstellt oder findet eine Kategorie nach Name (case-insensitive). */
  upsertCategory(familyId: string, name: string, icon?: string): Category;
  updateCategory(id: string, patch: Partial<Pick<Category, "name" | "icon">>): void;
  deleteCategory(id: string): void;
  /** Reordert eine Kategorie um eine Position. */
  moveCategory(id: string, direction: "up" | "down"): void;
  /** Bulk-Reorder für Kategorien. */
  reorderCategories(familyId: string, orderedIds: string[]): void;

  // Conditions
  listConditions(familyId: string): Condition[];
  createCustomCondition(familyId: string, label: string): string;
  deleteCustomCondition(familyId: string, key: string): void;

  // Packing items
  listPackingItems(familyId: string): PackingItem[];
  createPackingItem(item: Omit<PackingItem, "id">): string;
  updatePackingItem(id: string, patch: Partial<Omit<PackingItem, "id" | "familyId">>): void;
  deletePackingItem(id: string): void;
  movePackingItem(id: string, direction: "up" | "down"): void;
  /** Bulk-Reorder: setzt sortOrder anhand der gegebenen ID-Reihenfolge. */
  reorderPackingItems(familyId: string, orderedIds: string[]): void;

  // Trips
  listTrips(familyId: string): Trip[];
  getTrip(id: string): Trip | null;
  createTrip(params: CreateTripParams): string;
  duplicateTrip(
    sourceTripId: string,
    newName: string,
    newDurationDays: number,
    newStartDate?: string,
    newEndDate?: string,
    personIds?: string[],
  ): string;
  updateTrip(
    id: string,
    patch: Partial<
      Pick<
        Trip,
        | "name"
        | "startDate"
        | "endDate"
        | "durationDays"
        | "destination"
        | "conditions"
        | "hasWasher"
        | "washIntervalDays"
        | "reminderDaysBefore"
      >
    >,
  ): void;
  archiveTrip(id: string): void;
  unarchiveTrip(id: string): void;
  deleteTrip(id: string): void;

  // Trip items
  listTripItems(tripId: string): TripItem[];
  setTripItemPacked(id: string, packedQty: number): void;
  addAdhocTripItem(
    item: Omit<TripItem, "id" | "packedQty" | "isPacked" | "lastPackedBy" | "lastPackedAt">,
  ): string;
  updateTripItem(
    id: string,
    patch: Partial<
      Pick<TripItem, "name" | "category" | "quantity" | "personId" | "baseQuantity" | "unit" | "perDays">
    >,
  ): void;
  deleteTripItem(id: string): void;
  /**
   * Setzt ein zuvor gelöschtes TripItem exakt wieder ein (inkl. id,
   * packedQty, lastPackedBy). Idempotent — wenn die id bereits existiert,
   * wird der bestehende Eintrag überschrieben. Für Undo-Funktionalität.
   */
  restoreTripItem(item: TripItem): void;
  mergeTemplatesIntoTrip(tripId: string): number;
  rebuildTripItemsFromTemplates(tripId: string): void;

  // Backup as a file
  /** Serialisiert den kompletten lokalen Zustand als JSON. */
  exportSnapshot(): string;
  /** Lädt einen mit exportSnapshot() erzeugten Zustand und überschreibt die lokalen Daten. */
  importSnapshot(json: string): void;

  // Sync of one family as a whole document (last write wins)
  getFamilyChangedAt(familyId: string): string | null;
  getFamilySyncedAt(familyId: string): string | null;
  setFamilySyncedAt(familyId: string, iso: string): void;
  exportFamilyData(familyId: string): Record<string, unknown>;
  applyFamilyData(
    familyId: string,
    name: string,
    data: Record<string, unknown>,
    changedAt: string | null,
  ): void;
  removeLocalFamily(familyId: string): void;

  // Subscribe to any change — components re-render via this
  subscribe(listener: () => void): () => void;
}
