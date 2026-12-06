import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { styled } from "next-yak";
import { Card, Stack } from "../components/ui/Layout";
import { Button } from "../components/ui/Button";
import { Input, Field, FieldLabel, FieldHint } from "../components/ui/Input";
import { useDataProvider } from "../data/DataProviderContext";
import { useCloud } from "../cloud/CloudContext";
import { getPendingInvite } from "../cloud/supabaseClient";
import { inviteInfo } from "../cloud/api";
import { ROLE_LABELS } from "../labels";
import { colors } from "../theme.yak";

const Screen = styled.div`
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  text-align: center;
`;

const Logo = styled.div`
  font-size: 56px;
  margin-bottom: 10px;
`;

const Title = styled.h1`
  font-size: 30px;
  margin: 0 0 6px;
  letter-spacing: -0.02em;
`;

const Sub = styled.p`
  margin: 0 0 24px;
  color: ${colors.ink2};
  max-width: 36ch;
`;

const Error = styled.div`
  color: ${colors.danger};
  font-size: 13px;
  background: ${colors.dangerSoft};
  border-radius: 8px;
  padding: 8px 10px;
`;

const Info = styled.div`
  color: ${colors.success};
  font-size: 13px;
  background: ${colors.successSoft};
  border-radius: 8px;
  padding: 8px 10px;
`;

const Divider = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  color: ${colors.ink3};
  font-size: 12px;
  &::before,
  &::after {
    content: "";
    flex: 1;
    border-top: 1px solid ${colors.line};
  }
`;

const LinkButton = styled.button`
  background: none;
  border: none;
  color: ${colors.primary};
  font-size: 13px;
  cursor: pointer;
  padding: 4px;
`;

function Frame({ sub, children }: { sub: string; children: ReactNode }) {
  return (
    <Screen>
      <Logo>🧳</Logo>
      <Title>Packliste</Title>
      <Sub>{sub}</Sub>
      <Card style={{ width: "100%", maxWidth: 360, textAlign: "left" }}>{children}</Card>
    </Screen>
  );
}

/** Without Supabase config (dev, tests): a local stand-in for the login. */
export function AuthGate() {
  const provider = useDataProvider();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [err, setErr] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      provider.signIn(name, email);
    } catch (caught) {
      setErr(caught instanceof globalThis.Error ? caught.message : String(caught));
    }
  }

  return (
    <Frame sub="Lokaler Modus — die Daten bleiben in diesem Browser.">
      <form onSubmit={submit}>
        <Stack $gap={10}>
          <Field>
            <FieldLabel>Dein Name</FieldLabel>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="z.B. Sebastian" autoComplete="name" required />
          </Field>
          <Field>
            <FieldLabel>E-Mail</FieldLabel>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="du@example.com" autoComplete="email" required />
          </Field>
          {err && <Error>{err}</Error>}
          <Button type="submit" $block>Anmelden</Button>
        </Stack>
      </form>
    </Frame>
  );
}

/**
 * The shared login of Salärli, Familienplaner and Packliste: magic link,
 * password or a new account against the same Supabase project.
 */
export function LoginScreen() {
  const cloud = useCloud();
  const sb = cloud.client!;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<{ familyName: string; role: keyof typeof ROLE_LABELS } | null>(null);
  const token = getPendingInvite();

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    inviteInfo(sb, token).then((i) => {
      if (!cancelled) setInvite(i);
    });
    return () => {
      cancelled = true;
    };
  }, [sb, token]);

  // Back to the app's entry, keeping ?invite=… for the round trip.
  const redirectTo = location.origin + location.pathname + location.search;

  function validEmail(): string | null {
    const addr = email.trim().toLowerCase();
    if (!addr.includes("@")) {
      cloud.setAuthError("Bitte gültige E-Mail-Adresse eingeben.");
      return null;
    }
    return addr;
  }

  async function run(action: () => Promise<string | null>) {
    cloud.setAuthError(null);
    setInfo(null);
    setBusy(true);
    try {
      setInfo(await action());
    } catch (e) {
      cloud.setAuthError((e as { message?: string })?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  function magicLink(e: FormEvent) {
    e.preventDefault();
    const addr = validEmail();
    if (!addr) return;
    void run(async () => {
      const { error } = await sb.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: redirectTo } });
      if (error) throw error;
      return `Anmelde-Link an ${addr} gesendet. Bitte Posteingang prüfen (auch Spam).`;
    });
  }

  function passwordSignIn(e: FormEvent) {
    e.preventDefault();
    const addr = validEmail();
    if (!addr) return;
    if (!password) {
      cloud.setAuthError("Bitte Passwort eingeben.");
      return;
    }
    void run(async () => {
      const { error } = await sb.auth.signInWithPassword({ email: addr, password });
      if (error) throw error;
      return null;
    });
  }

  function signUp() {
    const addr = validEmail();
    if (!addr) return;
    if (password.length < 8) {
      cloud.setAuthError("Bitte ein Passwort mit mindestens 8 Zeichen wählen.");
      return;
    }
    void run(async () => {
      const { data, error } = await sb.auth.signUp({ email: addr, password, options: { emailRedirectTo: redirectTo } });
      if (error) throw error;
      return data.session ? null : `Bestätigungs-E-Mail an ${addr} gesendet. Danach kannst du dich anmelden.`;
    });
  }

  function forgotPassword() {
    const addr = validEmail();
    if (!addr) return;
    void run(async () => {
      const { error } = await sb.auth.resetPasswordForEmail(addr, { redirectTo });
      if (error) throw error;
      return `E-Mail zum Festlegen eines neuen Passworts an ${addr} gesendet.`;
    });
  }

  return (
    <Frame sub="Ein Login für Packliste, Familienplaner und Salärli.">
      <Stack $gap={12}>
        {token && (
          <Info>
            {invite
              ? `Du wurdest zu „${invite.familyName}“ eingeladen (${ROLE_LABELS[invite.role]}). Melde dich an oder registriere dich — danach bist du dabei.`
              : "Du wurdest zu einer Packliste eingeladen. Melde dich an oder registriere dich — danach bist du dabei."}
          </Info>
        )}
        <form onSubmit={magicLink} noValidate>
          <Stack $gap={10}>
            <Field>
              <FieldLabel>E-Mail</FieldLabel>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="du@example.com" autoComplete="email" />
            </Field>
            <Button type="submit" $block disabled={busy}>Anmelde-Link senden</Button>
          </Stack>
        </form>
        <Divider>oder mit Passwort</Divider>
        <form onSubmit={passwordSignIn} noValidate>
          <Stack $gap={10}>
            <Field>
              <FieldLabel>Passwort</FieldLabel>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
            <Button type="submit" $block disabled={busy}>Mit Passwort anmelden</Button>
            <Button type="button" $variant="secondary" $block disabled={busy} onClick={signUp}>
              Neues Konto erstellen
            </Button>
          </Stack>
        </form>
        <LinkButton type="button" disabled={busy} onClick={forgotPassword}>
          Passwort vergessen oder noch keins festgelegt?
        </LinkButton>
        {info && <Info>{info}</Info>}
        {cloud.authError && <Error role="alert">{cloud.authError}</Error>}
        <FieldHint style={{ textAlign: "center" }}>
          Hast du schon ein Konto für den Familienplaner oder Salärli? Dann melde dich hier genauso an.
        </FieldHint>
      </Stack>
    </Frame>
  );
}
