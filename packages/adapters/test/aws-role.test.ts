import { describe, expect, test } from "bun:test";
import { AssumeRoleCommand, GetWebIdentityTokenCommand } from "@aws-sdk/client-sts";
import { AwsRoleRefused, AwsRoleUnavailable, createStsRoleTokens } from "../src/aws-role";

/**
 * The STS calls an agent's role sign-in makes (ADR 0271), with the SDK's own commands and a client that records what
 * it is sent instead of sending it: the role named as session and source identity, the workspace as external id, the
 * token asked as the role for one audience, every call bounded, and STS's refusals told from its failures.
 */
function sts(answer: (command: string, client: Record<string, unknown>) => unknown) {
  const sent: { command: string; input: unknown; client: Record<string, unknown>; bounded: boolean }[] = [];
  let destroyed = 0;
  class STSClient {
    constructor(readonly config: Record<string, unknown>) {}
    async send(command: { input: unknown; constructor: { name: string } }, options?: { abortSignal?: AbortSignal }) {
      const name = command.constructor.name;
      sent.push({ command: name, input: command.input, client: this.config, bounded: !!options?.abortSignal });
      return answer(name, this.config);
    }
    destroy() {
      destroyed++;
    }
  }
  const load = async () =>
    ({ STSClient, AssumeRoleCommand, GetWebIdentityTokenCommand }) as unknown as typeof import("@aws-sdk/client-sts");
  return { load, sent, destroyed: () => destroyed };
}

const ROLE = "arn:aws:iam::638243369086:role/roder-c-acme-agent-cfo-1-0a1b2c3d";
const NAME = "roder-c-acme-agent-cfo-1-0a1b2c3d";
const ASK = { roleArn: ROLE, name: NAME, externalId: "org-1", audience: "roder-c-acme", seconds: 300 };
const CREDS = { AccessKeyId: "ASIAEXAMPLE", SecretAccessKey: "secret-example", SessionToken: "session-example" };
const AWS_ERROR = (name: string) =>
  Object.assign(new Error(`User arn:aws:sts::395833164753:assumed-role/x is not authorized`), { name });

describe("STS tokens for an agent's role (ADR 0271)", () => {
  test("becomes the role naming it, for the workspace, then asks as the role for one audience; every call bounded", async () => {
    const ends = new Date("2026-12-02T09:05:00Z");
    const fake = sts((command) =>
      command === "AssumeRoleCommand"
        ? { Credentials: CREDS }
        : { WebIdentityToken: "eyJ.token.sig", Expiration: ends },
    );
    const tokens = createStsRoleTokens("eu-north-1", fake.load);
    expect(await tokens.token(ASK)).toEqual({ token: "eyJ.token.sig", expiresAt: ends });
    expect(fake.sent.map(({ command, input }) => [command, input])).toEqual([
      [
        "AssumeRoleCommand",
        { RoleArn: ROLE, RoleSessionName: NAME, SourceIdentity: NAME, ExternalId: "org-1", DurationSeconds: 900 },
      ],
      ["GetWebIdentityTokenCommand", { Audience: ["roder-c-acme"], DurationSeconds: 300, SigningAlgorithm: "RS256" }],
    ]);
    // The first as this server (its own chain), the second as the role, both at the region's endpoint; a timeout throws.
    const [own, asRole] = fake.sent.map((s) => s.client);
    expect(own).toMatchObject({ region: "eu-north-1", requestHandler: { throwOnRequestTimeout: true } });
    expect(own?.credentials).toBeUndefined();
    expect(asRole).toMatchObject({
      region: "eu-north-1",
      credentials: { accessKeyId: "ASIAEXAMPLE", secretAccessKey: "secret-example", sessionToken: "session-example" },
    });
    expect(fake.sent.every((s) => s.bounded)).toBe(true);
    // The role's client is let go; this server's own is kept for the next token.
    expect(fake.destroyed()).toBe(1);
  });

  test("STS refusing (either of its words) is a refusal; anything else a failure; neither carries AWS's text", async () => {
    for (const [step, name, kind] of [
      ["assume", "AccessDenied", AwsRoleRefused],
      ["assume", "AccessDeniedException", AwsRoleRefused],
      ["token", "AccessDenied", AwsRoleRefused],
      ["token", "AccessDeniedException", AwsRoleRefused],
      ["assume", "ThrottlingException", AwsRoleUnavailable],
      ["token", "OutboundWebIdentityFederationDisabledException", AwsRoleUnavailable],
      ["token", "TimeoutError", AwsRoleUnavailable],
    ] as const) {
      const fake = sts((command) => {
        if ((command === "AssumeRoleCommand") === (step === "assume")) throw AWS_ERROR(name);
        return { Credentials: CREDS };
      });
      const error = await createStsRoleTokens("eu-north-1", fake.load)
        .token(ASK)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(kind);
      expect(error).toMatchObject({ step });
      expect(String((error as Error).message)).not.toContain("395833164753");
    }
    // An answer without its parts is a failure, never a token.
    const empty = sts((command) => (command === "AssumeRoleCommand" ? { Credentials: CREDS } : {}));
    await expect(createStsRoleTokens("eu-north-1", empty.load).token(ASK)).rejects.toBeInstanceOf(AwsRoleUnavailable);
  });
});
