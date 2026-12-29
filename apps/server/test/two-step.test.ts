import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { and, eq, like, schema } from "@agenteschat/db";
import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import {
  type Browser,
  browser,
  createTestServer,
  GOOGLE_ENV,
  googleSignIn,
  joinByInvitation,
  lastCode,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

/*
 * Two-step sign-in (ADR 0352): a password, or the emailed code that stands in for one, is not enough once a person set
 * up an authenticator app, and every way around it is closed: a mailbox, a stolen session, a code used twice, guessing.
 */

let t: TestServer;
/** Each code is good once: every code a test takes comes from a half minute of its own. */
let clock = 0;
beforeEach(() => {
  clock = Date.now();
});
afterEach(async () => {
  setSystemTime();
  await t?.close();
});
const later = (ms: number) => {
  clock += ms;
  setSystemTime(new Date(clock));
};

const ANA = "ana@example.com";
const PASSWORD = "correct horse battery";
type Json = Record<string, unknown>;
const read = async (res: Response) => (await res.json()) as Json;
const code = async (secret: string) => {
  later(120_000);
  return createOTP(new TextDecoder().decode(base32.decode(secret))).totp();
};
/** Turns it on for a signed-in browser: its secret and its recovery codes. */
async function turnOn(b: Browser) {
  const started = await b("/api/app/me/two-step", { json: {} });
  expect(started.status).toBe(200);
  const { secret, uri } = (await started.json()) as { secret: string; uri: string };
  expect(uri).toStartWith("otpauth://totp/");
  const on = await b("/api/app/me/two-step/confirm", { json: { code: await code(secret) } });
  expect(on.status).toBe(200);
  return { secret, codes: ((await on.json()) as { codes: string[] }).codes };
}
const signIn = (b: Browser, email = ANA) => b("/api/auth/sign-in/email", { json: { email, password: PASSWORD } });
const totp = (b: Browser, value: string, trustDevice = false) =>
  b("/api/auth/two-factor/verify-totp", { json: { code: value, trustDevice } });
const recovery = (b: Browser, value: string) => b("/api/auth/two-factor/verify-backup-code", { json: { code: value } });
const whoIs = async (b: Browser) =>
  ((await (await b("/api/auth/get-session")).json()) as { user?: { email: string } } | null)?.user?.email ?? null;
const audited = async () =>
  (await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "auth.two_step"))).map(
    (r) => (r.details as { change: string }).change,
  );
const mailSubjects = async () => {
  await t.drain();
  return t.email.sent.filter((m) => m.to.includes(ANA)).map((m) => m.subject);
};

test("a password alone no longer signs in; the app's code does, once", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  await seedOrg(ana);
  const { secret, codes } = await turnOn(ana);
  expect(codes).toHaveLength(10);
  expect(new Set(codes).size).toBe(10);
  expect((await read(await ana("/api/app/me/two-step"))) as unknown).toEqual({ on: true, codesLeft: 10, offAt: null });
  expect(((await read(await ana("/api/app/me"))).user as Json).twoStep).toBe(true);
  expect(await audited()).toEqual(["on"]);
  expect(await mailSubjects()).toContain("A verificação em duas etapas está ligada");

  // Neither the secret nor a recovery code is in the database as it is.
  const [row] = await t.db.select().from(schema.twoFactors);
  expect(JSON.stringify(row)).not.toContain(secret);
  expect(JSON.stringify(row)).not.toContain(codes[0] as string);

  const other = browser(t);
  const half = await signIn(other);
  expect(half.status).toBe(200);
  expect((await read(half)).twoFactorRedirect).toBe(true);
  expect(await whoIs(other)).toBeNull();
  expect((await other("/api/app/me")).status).toBe(401);
  // Nothing says somebody signed in until the code is right.
  const events = () =>
    t.db.select().from(schema.operatorEvents).where(eq(schema.operatorEvents.type, "session.created"));
  const before = (await events()).length;
  expect((await totp(other, "000000")).status).toBe(401);
  const right = await code(secret);
  expect((await totp(other, right)).status).toBe(200);
  expect(await whoIs(other)).toBe(ANA);
  expect((await events()).length).toBe(before === 0 ? 0 : before + 1);

  // Seen over a shoulder, the same code signs nobody else in.
  const thief = browser(t);
  await signIn(thief);
  expect((await totp(thief, right)).status).toBe(401);
  expect(await whoIs(thief)).toBeNull();
});

test("a recovery code works once, however it is typed, and says how many are left", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const { codes } = await turnOn(ana);
  const first = codes[0] as string;
  const b = browser(t);
  await signIn(b);
  expect((await recovery(b, ` ${first.toLowerCase().replace("-", " ")} `)).status).toBe(200);
  expect(await whoIs(b)).toBe(ANA);
  expect((await read(await ana("/api/app/me/two-step"))).codesLeft).toBe(9);
  await t.drain();
  expect(t.email.sent.some((m) => m.text.includes("Códigos que restam: 9."))).toBe(true);
  const again = browser(t);
  await signIn(again);
  expect((await recovery(again, first)).status).toBe(401);
});

test("five wrong codes end the sign-in, and ten in a row lock the second step for a while", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const { secret } = await turnOn(ana);
  for (const round of [1, 2]) {
    const b = browser(t);
    await signIn(b);
    for (let i = 0; i < 5; i++) expect((await totp(b, `${round}0000${i}`)).status).toBe(401);
    // The right one comes too late for this sign-in.
    expect((await totp(b, await code(secret))).ok).toBe(false);
    expect(await whoIs(b)).toBeNull();
  }
  const b = browser(t);
  await signIn(b);
  expect((await totp(b, await code(secret))).status).toBe(429);
  later(16 * 60_000);
  const after = browser(t);
  await signIn(after);
  expect((await totp(after, await code(secret))).status).toBe(200);
});

test("a remembered device skips the code for 30 days, and only while it stays on", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const { secret, codes } = await turnOn(ana);
  const laptop = browser(t);
  await signIn(laptop);
  expect((await totp(laptop, await code(secret), true)).status).toBe(200);
  await laptop("/api/auth/sign-out", { json: {} });
  expect((await read(await signIn(laptop))).twoFactorRedirect).toBeUndefined();
  expect(await whoIs(laptop)).toBe(ANA);
  await laptop("/api/auth/sign-out", { json: {} });
  later(31 * 86_400_000);
  expect((await read(await signIn(laptop))).twoFactorRedirect).toBe(true);
  expect((await recovery(laptop, codes[1] as string)).status).toBe(200);
  // Off and on again: what remembered the device before is gone.
  expect((await laptop("/api/app/me/two-step/off", { json: { code: await code(secret) } })).status).toBe(204);
  expect(
    await t.db.select().from(schema.verifications).where(like(schema.verifications.identifier, "trust-%")),
  ).toEqual([]);
});

test("a session alone changes nothing: the password sets it up, a code turns it off, and guessing is counted", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  later(11 * 60_000);
  const ask = (json: Json) => ana("/api/app/me/two-step", { json });
  expect(await read(await ask({}))).toMatchObject({ error: { code: "reauth.password" } });
  expect((await ask({ password: "wrong-password" })).status).toBe(403);
  const started = await ask({ password: PASSWORD });
  expect(started.status).toBe(200);
  const { secret } = (await started.json()) as { secret: string };
  // Set up but not confirmed: nothing asks for a code yet.
  expect((await read(await signIn(browser(t)))).twoFactorRedirect).toBeUndefined();
  expect((await ana("/api/app/me/two-step/confirm", { json: { code: await code(secret) } })).status).toBe(200);
  expect((await ask({ password: PASSWORD })).status).toBe(409);

  const off = (value: string) => ana("/api/app/me/two-step/off", { json: { code: value } });
  later(16 * 60_000);
  expect(await read(await off("000000"))).toMatchObject({ error: { code: "two_step.code_wrong" } });
  for (let i = 1; i < 5; i++) await off(`00000${i}`);
  expect((await off(await code(secret))).status).toBe(429);
  later(16 * 60_000);
  expect((await off(await code(secret))).status).toBe(204);
  expect((await read(await signIn(browser(t)))).twoFactorRedirect).toBeUndefined();
  // Better Auth's own ways to change it, and to try a code with a session, are closed.
  for (const path of ["enable", "disable", "get-totp-uri", "generate-backup-codes", "verify-otp", "send-otp"])
    expect((await ana(`/api/auth/two-factor/${path}`, { json: { password: PASSWORD } })).status).toBe(404);
  expect((await totp(ana, await code(secret))).status).toBe(401);
});

test("new recovery codes take a code and end the old ones", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const { secret, codes } = await turnOn(ana);
  const made = await ana("/api/app/me/two-step/codes", { json: { code: await code(secret) } });
  const fresh = ((await made.json()) as { codes: string[] }).codes;
  expect(fresh).toHaveLength(10);
  const b = browser(t);
  await signIn(b);
  expect((await recovery(b, codes[0] as string)).status).toBe(401);
  expect((await recovery(b, fresh[0] as string)).status).toBe(200);
  expect(await mailSubjects()).toContain("Você tem novos códigos de recuperação");
});

/** An account with no password, which signs in with an emailed code. */
async function passwordless() {
  await signUp(browser(t), ANA);
  const [user] = await t.db.select({ id: schema.users.id }).from(schema.users);
  await t.db.update(schema.accounts).set({ password: null });
  return user?.id ?? "";
}
async function emailCode(b: Browser) {
  later(90_000);
  await b("/api/auth/sign-in/email-code/send", { json: { email: ANA } });
  await t.drain();
  return b("/api/auth/sign-in/email-code", { json: { email: ANA, code: lastCode(t) } });
}

test("an account with no password is asked too, after its emailed code, and sets it up with one", async () => {
  t = await createTestServer();
  await passwordless();
  const ana = browser(t);
  expect((await emailCode(ana)).status).toBe(200);
  later(11 * 60_000);
  expect(await read(await ana("/api/app/me/two-step", { json: {} }))).toMatchObject({ error: { code: "reauth.code" } });
  expect((await ana("/api/app/me/two-step/code", { json: {} })).status).toBe(200);
  await t.drain();
  const started = await ana("/api/app/me/two-step", { json: { code: lastCode(t) } });
  expect(started.status).toBe(200);
  const { secret } = (await started.json()) as { secret: string };
  await ana("/api/app/me/two-step/confirm", { json: { code: await code(secret) } });

  const b = browser(t);
  expect((await read(await emailCode(b))).twoFactorRedirect).toBe(true);
  expect(await whoIs(b)).toBeNull();
  expect((await totp(b, await code(secret))).status).toBe(200);
  expect(await whoIs(b)).toBe(ANA);
});

test("the mailbox alone never signs in: a confirmation link confirms the address and no more", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  await turnOn(ana);
  await t.db.update(schema.users).set({ emailVerified: false });
  await ana("/api/auth/send-verification-email", { json: { email: ANA } });
  await t.drain();
  const link = t.email.sent.flatMap((m) => m.text.match(/http\S*verify-email\S*/) ?? []).at(-1) ?? "";
  const b = browser(t);
  const opened = await b(new URL(link).pathname + new URL(link).search);
  expect(opened.status).toBe(302);
  expect(await whoIs(b)).toBeNull();
  expect((await t.db.select().from(schema.users))[0]?.emailVerified).toBe(true);
  // In the browser already signed in, the link leaves it signed in.
  expect(await whoIs(ana)).toBe(ANA);
});

test("a provider linked before signs in by its own second step, not ours", async () => {
  t = await createTestServer({ env: GOOGLE_ENV });
  const ana = browser(t);
  await signUp(ana, ANA);
  await t.db.update(schema.users).set({ emailVerified: true });
  await googleSignIn(t, "web", ANA);
  await turnOn(ana);
  const { browser: b } = await googleSignIn(t, "web", ANA);
  expect(await whoIs(b)).toBe(ANA);
});

test("whoever holds the mailbox can't join a provider to walk past the second step; its owner can, and is told", async () => {
  t = await createTestServer({ env: GOOGLE_ENV });
  const ana = browser(t);
  await signUp(ana, ANA);
  await seedOrg(ana);
  await t.db.update(schema.users).set({ emailVerified: true });
  await turnOn(ana);
  const providers = async () => (await t.db.select().from(schema.accounts)).map((a) => a.providerId).sort();
  for (const app of ["web", "phone"] as const) {
    const { browser: b, location } = await googleSignIn(t, app, ANA);
    expect(location).toContain("error=two_step.link_first");
    expect(await whoIs(b)).toBeNull();
  }
  expect(await providers()).toEqual(["credential"]);

  // From inside the account it links, and from then on signs in alone.
  const { location } = await googleSignIn(t, "web", ANA, { linkFrom: ana });
  expect(location).not.toContain("error");
  expect(await providers()).toEqual(["credential", "google"]);
  expect(await audited()).toEqual(["on", "provider"]);
  expect(await mailSubjects()).toContain("Google agora entra na sua conta");
  expect(await whoIs((await googleSignIn(t, "web", ANA)).browser)).toBe(ANA);

  // Unlinked, its next sign-in doesn't link it back.
  expect((await ana("/api/app/me/sign-ins/google", { method: "DELETE" })).status).toBe(204);
  expect(await whoIs((await googleSignIn(t, "web", ANA)).browser)).toBeNull();
  expect(await providers()).toEqual(["credential"]);
});

test("the code that signed somebody in proves nothing else, nor the one that turned it on", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const started = (await (await ana("/api/app/me/two-step", { json: {} })).json()) as { secret: string };
  const first = await code(started.secret);
  expect((await ana("/api/app/me/two-step/confirm", { json: { code: first } })).status).toBe(200);
  const used = { error: { code: "two_step.code_used" } };
  expect(await read(await ana("/api/app/me/two-step/off", { json: { code: first } }))).toMatchObject(used);

  const thief = browser(t);
  await signIn(thief);
  const seen = await code(started.secret);
  // Typed with the space the app shows, it is the same code.
  expect((await totp(thief, `${seen.slice(0, 3)} ${seen.slice(3)}`)).status).toBe(200);
  for (const path of ["codes", "off"])
    expect(await read(await thief(`/api/app/me/two-step/${path}`, { json: { code: seen } }))).toMatchObject(used);
  expect((await read(await ana("/api/app/me/two-step"))).on).toBe(true);

  // One that made new recovery codes neither turns it off nor signs in.
  const next = await code(started.secret);
  expect((await ana("/api/app/me/two-step/codes", { json: { code: next } })).status).toBe(200);
  expect(await read(await ana("/api/app/me/two-step/off", { json: { code: next } }))).toMatchObject(used);
  const other = browser(t);
  await signIn(other);
  expect(await read(await totp(other, next))).toMatchObject({ code: "two_step.code_used" });
});

test("a browser remembers each of its accounts, and one's sign-in never vouches for another", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const ana = browser(t);
  await signUp(ana, ANA);
  const anas = await turnOn(ana);
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  const bias = await turnOn(bia);
  const shared = browser(t);
  await signIn(shared);
  expect((await totp(shared, await code(anas.secret), true)).status).toBe(200);
  expect((await read(await signIn(shared, "bia@example.com"))).twoFactorRedirect).toBe(true);
  expect((await totp(shared, await code(bias.secret), true)).status).toBe(200);
  for (const email of [ANA, "bia@example.com", ANA])
    expect((await read(await signIn(shared, email))).twoFactorRedirect).toBeUndefined();
});

test("somebody signed in who adds an account with two steps stays signed in until the code", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const ana = browser(t);
  await signUp(ana, ANA);
  const { secret } = await turnOn(ana);
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  expect((await read(await signIn(bia))).twoFactorRedirect).toBe(true);
  expect(await whoIs(bia)).toBe("bia@example.com");
  expect((await totp(bia, await code(secret))).status).toBe(200);
  expect(await whoIs(bia)).toBe(ANA);
  const { accounts } = (await (await bia("/api/app/device-accounts")).json()) as { accounts: unknown[] };
  expect(accounts).toHaveLength(2);
});

test("the app and the codes lost: the password, the mailbox and 7 days, never sooner", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  await turnOn(ana);
  const b = browser(t);
  const lost = (json: Json = {}) => b("/api/auth/two-factor/lost", { json });
  // Not without the password.
  expect((await lost()).status).toBe(401);
  await signIn(b);
  expect((await lost()).status).toBe(200);
  await t.drain();
  const mailed = lastCode(t);
  expect((await lost({ code: mailed === "000000" ? "111111" : "000000" })).status).toBe(400);
  const { offAt } = (await read(await lost({ code: mailed }))) as { offAt: string };
  expect(Math.round((Date.parse(offAt) - clock) / 86_400_000)).toBe(7);
  expect(await mailSubjects()).toContain("A verificação em duas etapas vai ser desligada");
  // Asked again, the day doesn't move.
  later(86_400_000);
  await signIn(b);
  expect((await read(await lost())).offAt).toBe(offAt);
  expect((await read(await signIn(browser(t)))).twoFactorRedirect).toBe(true);
  later(6 * 86_400_000 + 60_000);
  expect((await read(await signIn(b))).twoFactorRedirect).toBeUndefined();
  expect(await whoIs(b)).toBe(ANA);
  expect(await mailSubjects()).toContain("A verificação em duas etapas está desligada");
});

test("a device still signed in, or the app found again, keeps it on", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const { secret } = await turnOn(ana);
  const offIn = () => t.db.update(schema.twoFactors).set({ offAt: new Date(clock + 86_400_000) });
  const offAt = async () => (await t.db.select().from(schema.twoFactors))[0]?.offAt;
  await offIn();
  const says = async () => ((await read(await ana("/api/app/me"))).user as Json).twoStepOffAt;
  expect(await says()).toBe(new Date(clock + 86_400_000).toISOString());
  expect((await ana("/api/app/me/two-step/keep", { json: {} })).status).toBe(204);
  expect(await offAt()).toBeNull();
  expect(await says()).toBeUndefined();
  await offIn();
  const b = browser(t);
  await signIn(b);
  expect((await totp(b, await code(secret))).status).toBe(200);
  expect(await offAt()).toBeNull();
});

test("an owner asks it of everybody: who has none is told so, and nobody is refused anything", async () => {
  t = await createTestServer();
  const ana = browser(t);
  await signUp(ana, ANA);
  const { orgId } = await seedOrg(ana);
  const bia = await joinByInvitation(t, ana, orgId, "bia@example.com");
  const policy = `/api/app/organizations/${orgId}/two-step`;
  const put = (b: Browser, required: boolean) => b(policy, { method: "PUT", json: { required } });
  expect(await read(await put(ana, true))).toMatchObject({ error: { code: "two_step.yours_first" } });
  await turnOn(ana);
  expect(await read(await put(ana, true))).toEqual({ required: true, missing: 1 });
  expect((await put(bia, false)).status).toBe(403);
  expect((await bia(policy)).status).toBe(403);
  const me = (await (await bia("/api/app/me")).json()) as {
    user: { twoStep: boolean };
    organizations: { twoStepRequired?: true }[];
  };
  expect(me.user.twoStep).toBe(false);
  expect(me.organizations[0]?.twoStepRequired).toBe(true);
  expect((await bia(`/api/app/organizations/${orgId}/members`)).status).toBe(200);
  const lines = await t.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.action, "organization.two_step_required")));
  expect(lines.map((l) => l.details)).toEqual([{ on: true }]);
});

test("a server that sends no email has it with no setup, and no way out by mail", async () => {
  t = await createTestServer({ emailDelivers: false });
  const ana = browser(t);
  await signUp(ana, ANA);
  const { secret } = await turnOn(ana);
  const b = browser(t);
  expect((await read(await signIn(b))).twoFactorRedirect).toBe(true);
  expect((await b("/api/auth/two-factor/lost", { json: {} })).status).toBe(404);
  expect((await totp(b, await code(secret))).status).toBe(200);
});
