import { useCallback, useEffect, useState } from "react";
import { styled } from "next-yak";
import { Copy, LogOut, Plus, Share2, Trash2, UserPlus } from "lucide-react";
import { Badge, Card, CardTitle, Muted, Note, Row, Stack } from "../components/ui/Layout";
import { Button, IconButton } from "../components/ui/Button";
import { Field, FieldLabel, Select } from "../components/ui/Input";
import { AvatarDot } from "../components/AvatarDot";
import { useToast } from "../components/ui/Toast";
import { useCloud } from "../cloud/CloudContext";
import * as api from "../cloud/api";
import { useDataProvider } from "../data/DataProviderContext";
import { useCurrentUser } from "../hooks/useCurrentUser";
import type { FamilyRole } from "../types";
import { ROLE_HINTS, ROLE_LABELS } from "../labels";
import { colors, radii } from "../theme.yak";

const ROLES: FamilyRole[] = ["owner", "editor", "viewer"];

const ItemRow = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: ${colors.surface};
  border: 1px solid ${colors.line};
  border-radius: ${radii.sm};
`;

const LinkBox = styled.div`
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  word-break: break-all;
  background: ${colors.primarySoft};
  color: ${colors.primaryInk};
  border-radius: ${radii.sm};
  padding: 10px;
  user-select: all;
`;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** All Packliste families of this account, with the role in each. */
export function FamiliesCard() {
  const cloud = useCloud();
  const provider = useDataProvider();
  const toast = useToast();
  const current = provider.getCurrentFamily();
  const inAccount = new Set(cloud.families.map((f) => f.id));
  const localOnly = provider.listFamilies().filter((f) => !inAccount.has(f.id));

  async function attempt(action: () => Promise<void>) {
    try {
      await action();
    } catch (e) {
      toast.show({ message: errorText(e), duration: 6000 });
    }
  }

  return (
    <Card>
      <CardTitle>Deine Familien</CardTitle>
      <Stack $gap={8}>
        {cloud.families.map((f) => (
          <ItemRow key={f.id}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{f.name}</strong>
              <div>
                <Muted style={{ fontSize: 12 }}>{ROLE_LABELS[f.role]}</Muted>
              </div>
            </div>
            {f.id === current?.id ? (
              <Badge $tone="primary">Geöffnet</Badge>
            ) : (
              <Button $size="sm" $variant="secondary" onClick={() => attempt(() => cloud.openFamily(f.id))}>
                Öffnen
              </Button>
            )}
          </ItemRow>
        ))}
        {localOnly.map((f) => (
          <ItemRow key={f.id}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{f.name}</strong>
              <div>
                <Muted style={{ fontSize: 12 }}>Nur auf diesem Gerät</Muted>
              </div>
            </div>
            <Button $size="sm" onClick={() => attempt(() => cloud.uploadFamily(f.id))}>
              Übernehmen
            </Button>
          </ItemRow>
        ))}
        <Button $variant="secondary" $block onClick={() => cloud.setCreating(true)}>
          <Plus size={16} /> Neue Familie anlegen
        </Button>
        <Muted style={{ fontSize: 12 }}>
          Dein Login gilt auch für den Familienplaner und Salärli. Die Rechte sind pro App und pro
          Familie getrennt: Du kannst hier Owner sein und anderswo nur ansehen.
        </Muted>
      </Stack>
    </Card>
  );
}

/** Logins of the current family: roles, invites, leaving. */
export function MembersCard() {
  const cloud = useCloud();
  const provider = useDataProvider();
  const user = useCurrentUser();
  const toast = useToast();
  const family = provider.getCurrentFamily();
  const sb = cloud.client!;
  const isOwner = cloud.role === "owner";
  const [members, setMembers] = useState<api.CloudMember[] | null>(null);
  const [inviteRole, setInviteRole] = useState<FamilyRole>("editor");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const familyId = family?.id;

  const load = useCallback(async () => {
    if (!familyId) return;
    try {
      const list = await api.familyMembers(sb, familyId);
      setMembers(list);
      provider.setMembers(familyId, list);
    } catch (e) {
      toast.show({ message: errorText(e), duration: 6000 });
    }
  }, [sb, familyId, provider, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!family) return null;

  async function attempt(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      toast.show({ message: errorText(e), duration: 6000 });
    } finally {
      setBusy(false);
    }
  }

  const changeRole = (userId: string, role: FamilyRole) =>
    attempt(async () => {
      await api.setMemberRole(sb, family.id, userId, role);
      await load();
      if (userId === user?.id) await cloud.refresh();
    });

  const remove = (userId: string, name: string) => {
    if (!confirm(`${name} aus „${family.name}“ entfernen?`)) return;
    void attempt(async () => {
      await api.removeMember(sb, family.id, userId);
      await load();
    });
  };

  const leave = () => {
    if (!confirm(`„${family.name}“ verlassen? Die Packliste verschwindet dann von deinen Geräten.`)) return;
    void attempt(() => cloud.leaveFamily(family.id));
  };

  const invite = () =>
    attempt(async () => {
      const token = await api.createInvite(sb, family.id, inviteRole);
      setLink(api.inviteUrl(token));
    });

  async function share() {
    if (!link) return;
    const text = `Packliste „${family!.name}“: ${link}`;
    try {
      if (navigator.share) await navigator.share({ title: "Packliste", text, url: link });
      else {
        await navigator.clipboard.writeText(link);
        toast.show({ message: "Link kopiert", duration: 2500 });
      }
    } catch {
      // Share sheet dismissed
    }
  }

  return (
    <Card>
      <CardTitle>Wer benutzt die App?</CardTitle>
      <Stack $gap={8}>
        {members === null && <Muted>Lade Mitglieder …</Muted>}
        {members?.map((m) => {
          const self = m.userId === user?.id;
          return (
            <ItemRow key={m.userId}>
              <AvatarDot name={m.fullName} color={colors.primary} size={28} initials={m.initials} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{m.fullName}</strong>
                {self && <Muted> · du</Muted>}
                <div>
                  <Muted style={{ fontSize: 12 }}>{m.email}</Muted>
                </div>
              </div>
              {isOwner ? (
                <Select
                  aria-label={`Rolle von ${m.fullName}`}
                  value={m.role}
                  disabled={busy}
                  onChange={(e) => changeRole(m.userId, e.target.value as FamilyRole)}
                  style={{ width: "auto" }}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </Select>
              ) : (
                <Badge $tone="neutral">{ROLE_LABELS[m.role]}</Badge>
              )}
              {isOwner && !self && (
                <IconButton aria-label={`${m.fullName} entfernen`} disabled={busy} onClick={() => remove(m.userId, m.fullName)}>
                  <Trash2 size={14} />
                </IconButton>
              )}
            </ItemRow>
          );
        })}

        {isOwner ? (
          <Stack $gap={8}>
            <Field>
              <FieldLabel>Jemanden einladen als</FieldLabel>
              <Select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as FamilyRole)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]} — {ROLE_HINTS[r]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button $block onClick={invite} disabled={busy}>
              <UserPlus size={16} /> Einladungs-Link erstellen
            </Button>
            {link && (
              <Stack $gap={6}>
                <LinkBox aria-label="Einladungs-Link">{link}</LinkBox>
                <Row $gap={8}>
                  <Button $size="sm" $variant="secondary" style={{ flex: 1 }} onClick={share}>
                    <Share2 size={14} /> Teilen
                  </Button>
                  <Button
                    $size="sm"
                    $variant="secondary"
                    style={{ flex: 1 }}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(link);
                        toast.show({ message: "Link kopiert", duration: 2500 });
                      } catch {
                        toast.show({ message: "Kopieren fehlgeschlagen", duration: 3000 });
                      }
                    }}
                  >
                    <Copy size={14} /> Kopieren
                  </Button>
                </Row>
                <Muted style={{ fontSize: 12 }}>
                  Gilt für eine Person. Wer ihn öffnet, meldet sich an oder registriert sich und ist
                  danach mit dieser Rolle dabei.
                </Muted>
              </Stack>
            )}
          </Stack>
        ) : (
          <Note>Einladen und Rollen vergeben kann ein Owner dieser Familie.</Note>
        )}

        <Button $variant="ghost" $block disabled={busy} onClick={leave}>
          <LogOut size={16} /> Familie verlassen
        </Button>
      </Stack>
    </Card>
  );
}
