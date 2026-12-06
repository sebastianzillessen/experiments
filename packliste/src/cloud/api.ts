import type { SupabaseClient } from "@supabase/supabase-js";
import type { FamilyRole, Member } from "../types";
import { formatInitials } from "../data/derive";

export interface CloudFamily {
  id: string;
  name: string;
  role: FamilyRole;
}

export interface CloudFamilyData {
  name: string;
  role: FamilyRole;
  data: Record<string, unknown>;
  changedAt: string | null;
}

function fail(error: { message?: string; code?: string } | null): never {
  throw new Error(translate(error?.message ?? "Unbekannter Fehler"));
}

function translate(message: string): string {
  if (message.includes("Family already exists"))
    return "Diese Familie liegt schon in einem anderen Konto. Lass dich von dort einladen.";
  if (message.includes("at least one owner"))
    return "Eine Familie braucht mindestens einen Owner.";
  if (message.includes("No write access")) return "Deine Rolle erlaubt keine Änderungen.";
  if (message.includes("Only an owner")) return "Nur ein Owner darf das.";
  if (message.includes("Failed to fetch")) return "Keine Verbindung zum Server.";
  return message;
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T) ?? null;
  return (data as T) ?? null;
}

export async function myFamilies(sb: SupabaseClient): Promise<CloudFamily[]> {
  const { data, error } = await sb.rpc("pl_my_families");
  if (error) fail(error);
  return ((data ?? []) as { family_id: string; name: string; role: FamilyRole }[]).map((r) => ({
    id: r.family_id,
    name: r.name,
    role: r.role,
  }));
}

export async function getFamily(sb: SupabaseClient, familyId: string): Promise<CloudFamilyData | null> {
  const { data, error } = await sb.rpc("pl_get_family", { p_family_id: familyId });
  if (error) fail(error);
  const row = firstRow<{ name: string; role: FamilyRole; data: Record<string, unknown>; data_changed_at: string | null }>(data);
  if (!row) return null;
  return { name: row.name, role: row.role, data: row.data ?? {}, changedAt: row.data_changed_at };
}

export async function createFamily(
  sb: SupabaseClient,
  id: string,
  name: string,
  data: Record<string, unknown>,
  changedAt: string | null,
): Promise<void> {
  const { error } = await sb.rpc("pl_create_family", {
    p_id: id,
    p_name: name,
    p_data: data,
    p_changed_at: changedAt,
  });
  if (error) fail(error);
}

/** Returns whether the server took it; false means the server copy is newer. */
export async function saveFamily(
  sb: SupabaseClient,
  familyId: string,
  name: string,
  data: Record<string, unknown>,
  changedAt: string,
): Promise<boolean> {
  const { data: res, error } = await sb.rpc("pl_save_family", {
    p_family_id: familyId,
    p_data: data,
    p_changed_at: changedAt,
    p_name: name,
  });
  if (error) fail(error);
  return Boolean(firstRow<{ applied: boolean }>(res)?.applied);
}

export interface CloudMember extends Member {
  email: string;
}

export async function familyMembers(sb: SupabaseClient, familyId: string): Promise<CloudMember[]> {
  const { data, error } = await sb.rpc("pl_family_members", { p_family_id: familyId });
  if (error) fail(error);
  return (
    (data ?? []) as { user_id: string; role: FamilyRole; email: string; full_name: string | null }[]
  ).map((r) => {
    const fullName = r.full_name?.trim() || r.email.split("@")[0];
    return {
      userId: r.user_id,
      familyId,
      role: r.role,
      fullName,
      initials: formatInitials(fullName),
      email: r.email,
    };
  });
}

export async function setMemberRole(
  sb: SupabaseClient,
  familyId: string,
  userId: string,
  role: FamilyRole,
): Promise<void> {
  const { error } = await sb.rpc("pl_set_member_role", {
    p_family_id: familyId,
    p_user_id: userId,
    p_role: role,
  });
  if (error) fail(error);
}

export async function removeMember(sb: SupabaseClient, familyId: string, userId: string): Promise<void> {
  const { error } = await sb.rpc("pl_remove_member", { p_family_id: familyId, p_user_id: userId });
  if (error) fail(error);
}

export async function createInvite(sb: SupabaseClient, familyId: string, role: FamilyRole): Promise<string> {
  const { data, error } = await sb.rpc("pl_create_link_invite", { p_family_id: familyId, p_role: role });
  if (error) fail(error);
  return data as string;
}

export async function inviteInfo(
  sb: SupabaseClient,
  token: string,
): Promise<{ familyName: string; role: FamilyRole } | null> {
  const { data, error } = await sb.rpc("pl_invite_info", { p_token: token });
  if (error) return null;
  const row = firstRow<{ family_name: string; role: FamilyRole }>(data);
  return row ? { familyName: row.family_name, role: row.role } : null;
}

export async function acceptInvite(sb: SupabaseClient, token: string): Promise<string | null> {
  const { data, error } = await sb.rpc("pl_accept_invite", { p_token: token });
  if (error) fail(error);
  return (data as string | null) ?? null;
}

export function inviteUrl(token: string): string {
  return `${location.origin}${location.pathname}?invite=${encodeURIComponent(token)}`;
}
