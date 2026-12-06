import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import type { FamilyRole } from "../types";
import { useDataProvider, useProviderRevision } from "../data/DataProviderContext";
import { supabase, authErrorFromUrl, getPendingInvite, clearPendingInvite } from "./supabaseClient";
import * as api from "./api";
import { FamilySync, type SyncStatus } from "./FamilySync";

export type AuthStatus = "loading" | "signedOut" | "signedIn";

interface CloudCtx {
  /** False without config.js: the app then runs purely local. */
  enabled: boolean;
  client: SupabaseClient | null;
  status: AuthStatus;
  authError: string | null;
  setAuthError(msg: string | null): void;
  /** Families of this account, each with the account's role in it. */
  families: api.CloudFamily[];
  /** Role in the current family. Local mode: always owner. */
  role: FamilyRole;
  sync: { status: SyncStatus; error?: string };
  notice: string | null;
  clearNotice(): void;
  /** True while the user creates an additional family. */
  creating: boolean;
  setCreating(v: boolean): void;
  refresh(): Promise<void>;
  openFamily(id: string): Promise<void>;
  /** Puts a family that so far lived only in this browser into the account. */
  uploadFamily(id: string): Promise<void>;
  leaveFamily(id: string): Promise<void>;
  signOut(): Promise<void>;
}

const Ctx = createContext<CloudCtx | null>(null);

export function useCloud(): CloudCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("CloudRoot missing");
  return c;
}

function displayName(session: Session): string {
  const meta = session.user.user_metadata as { full_name?: string } | undefined;
  const email = session.user.email ?? "";
  return meta?.full_name?.trim() || email.split("@")[0] || "Ich";
}

export function CloudRoot({ children }: { children: ReactNode }) {
  const provider = useDataProvider();
  const revision = useProviderRevision();
  const sb = supabase;

  const [session, setSession] = useState<Session | null | undefined>(sb ? undefined : null);
  const [families, setFamilies] = useState<api.CloudFamily[] | null>(null);
  const [authError, setAuthError] = useState<string | null>(authErrorFromUrl);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [sync, setSync] = useState<{ status: SyncStatus; error?: string }>({ status: "idle" });
  const userId = session?.user.id ?? null;
  const loadedFor = useRef<string | null>(null);

  // Only store the session here: calling Supabase inside this callback can
  // deadlock the auth lock (see Salärli #136).
  useEffect(() => {
    if (!sb) return;
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = sb.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, [sb]);

  const openFamily = useCallback(
    async (id: string) => {
      if (!sb) return;
      if (!provider.listFamilies().some((f) => f.id === id)) {
        const remote = await api.getFamily(sb, id);
        if (!remote) throw new Error("Familie nicht gefunden");
        provider.applyFamilyData(id, remote.name, remote.data, remote.changedAt);
      }
      provider.setCurrentFamily(id);
      setCreating(false);
    },
    [sb, provider],
  );

  const refresh = useCallback(async () => {
    if (!sb) return;
    const list = await api.myFamilies(sb);
    const ids = new Set(list.map((f) => f.id));
    // A synced family that is no longer in the account: membership ended.
    for (const f of provider.listFamilies()) {
      if (!ids.has(f.id) && provider.getFamilySyncedAt(f.id)) provider.removeLocalFamily(f.id);
    }
    setFamilies(list);
    const current = provider.getCurrentFamily();
    if ((!current || !ids.has(current.id)) && list.length > 0) await openFamily(list[0].id);
  }, [sb, provider, openFamily]);

  // After sign-in: mirror the user, redeem a pending invite, load families.
  useEffect(() => {
    if (!sb || session === undefined) return;
    if (!session) {
      provider.setAuthUser(null);
      setFamilies(null);
      loadedFor.current = null;
      return;
    }
    provider.setAuthUser({ id: session.user.id, email: session.user.email ?? "", name: displayName(session) });
    if (loadedFor.current === session.user.id) return;
    loadedFor.current = session.user.id;
    (async () => {
      try {
        const token = getPendingInvite();
        let invited: string | null = null;
        if (token) {
          invited = await api.acceptInvite(sb, token);
          clearPendingInvite();
          if (!invited) setNotice("Die Einladung ist ungültig oder wurde schon benutzt.");
        }
        await refresh();
        if (invited) {
          await openFamily(invited);
          setNotice("Einladung angenommen — willkommen!");
        }
      } catch (e) {
        setAuthError(e instanceof Error ? e.message : String(e));
        setFamilies((f) => f ?? []);
      }
    })();
  }, [sb, session, provider, refresh, openFamily]);

  const currentId = provider.getCurrentFamily()?.id ?? null;
  const role: FamilyRole = !sb
    ? "owner"
    : (families?.find((f) => f.id === currentId)?.role ?? "viewer");
  const isMember = Boolean(currentId && families?.some((f) => f.id === currentId));

  useEffect(() => {
    if (!sb || !userId || !currentId || !isMember) return;
    const s = new FamilySync(sb, provider, currentId, role, {
      onStatus: (status, error) => setSync({ status, error }),
      onRole: (next) => {
        if (next === null) void refresh();
        else setFamilies((list) => list?.map((f) => (f.id === currentId ? { ...f, role: next } : f)) ?? list);
      },
    });
    api
      .familyMembers(sb, currentId)
      .then((m) => provider.setMembers(currentId, m))
      .catch(() => undefined);
    return () => s.dispose();
  }, [sb, userId, currentId, isMember, role, provider, refresh]);

  const uploadFamily = useCallback(
    async (id: string) => {
      if (!sb) return;
      const family = provider.listFamilies().find((f) => f.id === id);
      if (!family) throw new Error("Familie nicht gefunden");
      const changedAt = provider.getFamilyChangedAt(id) ?? new Date().toISOString();
      await api.createFamily(sb, id, family.name, provider.exportFamilyData(id), changedAt);
      provider.setFamilySyncedAt(id, changedAt);
      provider.setCurrentFamily(id);
      setCreating(false);
      await refresh();
    },
    [sb, provider, refresh],
  );

  const leaveFamily = useCallback(
    async (id: string) => {
      if (!sb || !userId) return;
      await api.removeMember(sb, id, userId);
      provider.removeLocalFamily(id);
      await refresh();
    },
    [sb, userId, provider, refresh],
  );

  const signOut = useCallback(async () => {
    if (!sb) {
      provider.signOut();
      return;
    }
    // What lives on the server goes; what never left this browser stays.
    for (const f of provider.listFamilies()) {
      if (provider.getFamilySyncedAt(f.id)) provider.removeLocalFamily(f.id);
    }
    await sb.auth.signOut();
  }, [sb, provider]);

  const value = useMemo<CloudCtx>(
    () => ({
      enabled: Boolean(sb),
      client: sb,
      status: !sb
        ? provider.getCurrentUser()
          ? "signedIn"
          : "signedOut"
        : session === undefined || (session && families === null)
          ? "loading"
          : session
            ? "signedIn"
            : "signedOut",
      authError,
      setAuthError,
      families: families ?? [],
      role,
      sync,
      notice,
      clearNotice: () => setNotice(null),
      creating,
      setCreating,
      refresh,
      openFamily,
      uploadFamily,
      leaveFamily,
      signOut,
    }),
    // revision: local login and current family live in the provider.
    [sb, provider, revision, session, families, authError, role, sync, notice, creating, refresh, openFamily, uploadFamily, leaveFamily, signOut],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
