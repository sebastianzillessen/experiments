import type { Page, Route } from "@playwright/test";

/**
 * In-memory stand-in for the Supabase project: the auth endpoints the app
 * calls and the pl_* RPCs with the same rules as the SQL migration
 * (roles, last write wins, single-use invites). Lets the login and sync
 * paths run in Playwright without a database.
 */

export const FAKE_URL = "http://supabase.test";

type Role = "owner" | "editor" | "viewer";

interface User {
  id: string;
  email: string;
  password: string;
  fullName?: string;
}

interface Family {
  id: string;
  name: string;
  data: Record<string, unknown>;
  changedAt: string | null;
}

export class FakeSupabase {
  users: User[] = [];
  families = new Map<string, Family>();
  memberships: { familyId: string; userId: string; role: Role }[] = [];
  invites: { token: string; familyId: string; role: Role; accepted: boolean }[] = [];
  calls: { fn: string; userId: string | null; args: Record<string, unknown> }[] = [];

  addUser(email: string, password = "geheim123", fullName?: string): User {
    const u = { id: crypto.randomUUID(), email, password, fullName };
    this.users.push(u);
    return u;
  }

  addFamily(name: string, members: [User, Role][], data: Record<string, unknown> = {}): Family {
    const f: Family = { id: crypto.randomUUID(), name, data, changedAt: "2026-01-01T00:00:00.000Z" };
    this.families.set(f.id, f);
    for (const [u, role] of members) this.memberships.push({ familyId: f.id, userId: u.id, role });
    return f;
  }

  roleOf(familyId: string, userId: string | null): Role | null {
    return this.memberships.find((m) => m.familyId === familyId && m.userId === userId)?.role ?? null;
  }

  async install(page: Page): Promise<void> {
    await page.addInitScript((url) => {
      (window as unknown as { __APP_CONFIG: unknown }).__APP_CONFIG = { url, key: "test-key" };
    }, FAKE_URL);
    await page.route(`${FAKE_URL}/**`, (route) => this.handle(route));
  }

  private session(u: User) {
    return {
      access_token: `token-${u.id}`,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: `refresh-${u.id}`,
      user: this.userJson(u),
    };
  }

  private userJson(u: User) {
    return {
      id: u.id,
      aud: "authenticated",
      role: "authenticated",
      email: u.email,
      app_metadata: { provider: "email" },
      user_metadata: u.fullName ? { full_name: u.fullName } : {},
      created_at: "2026-01-01T00:00:00Z",
    };
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    const url = new URL(req.url());
    const auth = req.headers()["authorization"] ?? "";
    const userId = auth.startsWith("Bearer token-") ? auth.slice("Bearer token-".length) : null;
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

    if (url.pathname === "/auth/v1/token") {
      const body = req.postDataJSON() as { email?: string; password?: string; refresh_token?: string };
      const u = body.refresh_token
        ? this.users.find((x) => `refresh-${x.id}` === body.refresh_token)
        : this.users.find((x) => x.email === body.email && x.password === body.password);
      if (!u) return json(400, { error: "invalid_grant", error_description: "Invalid login credentials" });
      return json(200, this.session(u));
    }
    if (url.pathname === "/auth/v1/user") {
      const u = this.users.find((x) => x.id === userId);
      return u ? json(200, this.userJson(u)) : json(401, { message: "invalid token" });
    }
    if (url.pathname === "/auth/v1/logout") return route.fulfill({ status: 204 });

    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/);
    if (rpc) {
      const args = (req.postDataJSON() ?? {}) as Record<string, unknown>;
      this.calls.push({ fn: rpc[1], userId, args });
      try {
        return json(200, this.rpc(rpc[1], userId, args));
      } catch (e) {
        return json(400, { code: "P0001", message: (e as Error).message, details: null, hint: null });
      }
    }
    return json(404, { message: `not mocked: ${url.pathname}` });
  }

  private rpc(fn: string, uid: string | null, a: Record<string, unknown>): unknown {
    const fid = a.p_family_id as string;
    switch (fn) {
      case "pl_my_families":
        return this.memberships
          .filter((m) => m.userId === uid)
          .map((m) => {
            const f = this.families.get(m.familyId)!;
            return { family_id: f.id, name: f.name, role: m.role, data_changed_at: f.changedAt };
          })
          .sort((x, y) => x.name.localeCompare(y.name));
      case "pl_create_family": {
        const id = a.p_id as string;
        if (this.families.has(id)) {
          if (this.roleOf(id, uid)) return id;
          throw new Error("Family already exists");
        }
        this.families.set(id, {
          id,
          name: a.p_name as string,
          data: (a.p_data as Record<string, unknown>) ?? {},
          changedAt: (a.p_changed_at as string) ?? new Date().toISOString(),
        });
        this.memberships.push({ familyId: id, userId: uid!, role: "owner" });
        return id;
      }
      case "pl_get_family": {
        const role = this.roleOf(fid, uid);
        const f = this.families.get(fid);
        return role && f ? [{ name: f.name, role, data: f.data, data_changed_at: f.changedAt }] : [];
      }
      case "pl_save_family": {
        const role = this.roleOf(fid, uid);
        if (!role || role === "viewer") throw new Error("No write access to this family");
        const f = this.families.get(fid)!;
        const at = a.p_changed_at as string;
        if (f.changedAt && Date.parse(f.changedAt) >= Date.parse(at)) {
          return [{ applied: false, data_changed_at: f.changedAt }];
        }
        f.data = a.p_data as Record<string, unknown>;
        f.changedAt = at;
        if (role === "owner" && a.p_name) f.name = a.p_name as string;
        return [{ applied: true, data_changed_at: at }];
      }
      case "pl_family_members":
        if (!this.roleOf(fid, uid)) throw new Error("Not a member of this family");
        return this.memberships
          .filter((m) => m.familyId === fid)
          .map((m) => {
            const u = this.users.find((x) => x.id === m.userId)!;
            return { user_id: u.id, role: m.role, email: u.email, full_name: u.fullName ?? null };
          });
      case "pl_create_link_invite": {
        if (this.roleOf(fid, uid) !== "owner") throw new Error("Only an owner can invite");
        const token = crypto.randomUUID().replace(/-/g, "");
        this.invites.push({ token, familyId: fid, role: a.p_role as Role, accepted: false });
        return token;
      }
      case "pl_invite_info": {
        const inv = this.invites.find((i) => i.token === a.p_token && !i.accepted);
        return inv ? [{ family_name: this.families.get(inv.familyId)!.name, role: inv.role }] : [];
      }
      case "pl_accept_invite": {
        const inv = this.invites.find((i) => i.token === a.p_token && !i.accepted);
        if (!inv) return null;
        inv.accepted = true;
        if (!this.roleOf(inv.familyId, uid)) {
          this.memberships.push({ familyId: inv.familyId, userId: uid!, role: inv.role });
        }
        return inv.familyId;
      }
      default:
        throw new Error(`rpc not mocked: ${fn}`);
    }
  }
}
