import type { SupabaseClient } from "@supabase/supabase-js";
import type { DataProvider } from "../data/DataProvider";
import type { FamilyRole } from "../types";
import { getFamily, saveFamily } from "./api";

const PUSH_DEBOUNCE_MS = 1500;
const POLL_INTERVAL_MS = 30_000;

export type SyncStatus = "idle" | "syncing" | "error" | "offline";

export interface FamilySyncEvents {
  onStatus(status: SyncStatus, error?: string): void;
  /** The server changed the caller's role, or the membership is gone (null). */
  onRole(role: FamilyRole | null): void;
}

function time(iso: string | null): number {
  return iso ? Date.parse(iso) : 0;
}

/**
 * Keeps one family in step with pl_families: pull on open, on focus and every
 * 30 s; push 1.5 s after a local change. The whole family is one document and
 * the newer timestamp wins, both here and on the server.
 */
export class FamilySync {
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: () => void;
  private running: Promise<void> = Promise.resolve();
  private disposed = false;
  private sb: SupabaseClient;
  private provider: DataProvider;
  private familyId: string;
  private role: FamilyRole;
  private events: FamilySyncEvents;

  constructor(
    sb: SupabaseClient,
    provider: DataProvider,
    familyId: string,
    role: FamilyRole,
    events: FamilySyncEvents,
  ) {
    this.sb = sb;
    this.provider = provider;
    this.familyId = familyId;
    this.role = role;
    this.events = events;
    this.unsubscribe = provider.subscribe(() => {
      if (this.hasUnpushed()) this.schedulePush();
    });
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("focus", this.onVisible);
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    this.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") this.sync();
    }, POLL_INTERVAL_MS);
    this.sync();
  }

  dispose(): void {
    this.disposed = true;
    if (this.pushTimer) clearTimeout(this.pushTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.unsubscribe();
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("focus", this.onVisible);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
  }

  /** Pull, and push first if there is something local the server lacks. */
  sync(): Promise<void> {
    this.running = this.running.then(() => this.run()).catch(() => undefined);
    return this.running;
  }

  private onVisible = (): void => {
    if (document.visibilityState === "visible") this.sync();
  };
  private onOnline = (): void => {
    this.sync();
  };
  private onOffline = (): void => {
    this.events.onStatus("offline");
  };

  private canWrite(): boolean {
    return this.role === "owner" || this.role === "editor";
  }

  private hasUnpushed(): boolean {
    const changed = this.provider.getFamilyChangedAt(this.familyId);
    return time(changed) > time(this.provider.getFamilySyncedAt(this.familyId));
  }

  private schedulePush(): void {
    if (this.disposed || !this.canWrite()) return;
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.sync(), PUSH_DEBOUNCE_MS);
  }

  private async run(): Promise<void> {
    if (this.disposed) return;
    if (!navigator.onLine) {
      this.events.onStatus("offline");
      return;
    }
    this.events.onStatus("syncing");
    try {
      if (this.canWrite() && this.hasUnpushed()) {
        const changedAt = this.provider.getFamilyChangedAt(this.familyId)!;
        const name =
          this.provider.listFamilies().find((f) => f.id === this.familyId)?.name ?? "Familie";
        const applied = await saveFamily(
          this.sb,
          this.familyId,
          name,
          this.provider.exportFamilyData(this.familyId),
          changedAt,
        );
        if (applied) {
          this.provider.setFamilySyncedAt(this.familyId, changedAt);
          this.events.onStatus("idle");
          return;
        }
        // The server holds a newer copy: fall through and take it.
      }

      const remote = await getFamily(this.sb, this.familyId);
      if (this.disposed) return;
      if (!remote) {
        this.events.onRole(null);
        return;
      }
      if (remote.role !== this.role) {
        this.role = remote.role;
        this.events.onRole(remote.role);
      }
      const synced = this.provider.getFamilySyncedAt(this.familyId);
      const remoteIsNew = time(remote.changedAt) !== time(synced);
      // Local edits a viewer could not upload never win over the server.
      const localWins = this.canWrite() && this.hasUnpushed() && time(remote.changedAt) < time(this.provider.getFamilyChangedAt(this.familyId));
      if (remoteIsNew && !localWins) {
        this.provider.applyFamilyData(this.familyId, remote.name, remote.data, remote.changedAt);
      }
      this.events.onStatus("idle");
    } catch (e) {
      this.events.onStatus("error", e instanceof Error ? e.message : String(e));
    }
  }
}
