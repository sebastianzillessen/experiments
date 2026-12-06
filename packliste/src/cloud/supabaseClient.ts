// Same Supabase project as Salärli and the Familienplaner: one login for all
// three, own tables (pl_*) and own roles here. Without config.js (vite dev,
// Playwright) the app runs purely local, as it always did.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

declare global {
  interface Window {
    __APP_CONFIG?: { url?: string; key?: string };
  }
}

const url = window.__APP_CONFIG?.url;
const key = window.__APP_CONFIG?.key;

// A failed magic-link redirect leaves #error=… behind. Read and strip it
// before the client and the HashRouter see it.
export const authErrorFromUrl: string | null = (() => {
  if (!location.hash.includes("error")) return null;
  const params = new URLSearchParams(location.hash.replace(/^#\/?/, ""));
  history.replaceState(null, "", location.pathname + location.search);
  return params.get("error_description") ?? "Anmelde-Link ungültig oder abgelaufen.";
})();

// Invites arrive as …?invite=<token>. Kept in sessionStorage so the token
// survives the round trip of a magic-link sign-up.
const PENDING_INVITE_KEY = "pl_pending_invite_token";
let pendingInvite: string | null = null;
try {
  pendingInvite = new URLSearchParams(location.search).get("invite");
  if (pendingInvite) sessionStorage.setItem(PENDING_INVITE_KEY, pendingInvite);
  else pendingInvite = sessionStorage.getItem(PENDING_INVITE_KEY);
} catch {
  // sessionStorage unavailable: keep the in-memory value
}

export function getPendingInvite(): string | null {
  return pendingInvite;
}

export function clearPendingInvite(): void {
  pendingInvite = null;
  try {
    sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // ignore
  }
  const u = new URL(location.href);
  if (u.searchParams.has("invite")) {
    u.searchParams.delete("invite");
    history.replaceState(null, "", u.pathname + u.search + u.hash);
  }
}

export const supabase: SupabaseClient | null =
  url && key
    ? createClient(url, key, {
        auth: {
          detectSessionInUrl: true,
          persistSession: true,
          autoRefreshToken: true,
          flowType: "implicit",
        },
      })
    : null;
