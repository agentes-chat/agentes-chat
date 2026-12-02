import type { AwsRoleTokens } from "@agenteschat/adapters/aws-role";
import { ValidationError } from "../errors";

/**
 * An agent's own sign-in by an AWS role (ADR 0271): the role this server becomes for it and the one audience its token
 * is for. Not secrets, but sealed beside the token like ADR 0270's client, and shown nowhere.
 */
export interface AwsRole {
  roleArn: string;
  audience: string;
}

/** How long a token is asked for: STS's default, and the most a Roder agent's role allows. */
export const AWS_ROLE_TOKEN_SECONDS = 300;

/**
 * A token is fetched again this long before it ends: a server may refuse one in its last minute (an AgentCore
 * gateway does), and this server's clock and AWS's may differ by a little.
 */
export const AWS_ROLE_EARLY_MS = 120_000;

/** An IAM role's ARN, and nothing else (a user, an assumed-role session, a wildcard). */
const ROLE_ARN = /^arn:aws(?:-cn|-us-gov)?:iam::\d{12}:role\/(?:[\w+=,.@-]+\/)*([\w+=,.@-]{2,64})$/;

/** One audience, as a token's `aud` holds it: no space, no list. */
const AUDIENCE = /^[\x21-\x7e]{1,255}$/;

/** What an admin sends for an agent's role, checked before anything is asked of AWS. */
export function checkAwsRole(input: { roleArn: unknown; audience: unknown }): AwsRole & { name: string } {
  const roleArn = typeof input.roleArn === "string" ? input.roleArn.trim() : "";
  const name = ROLE_ARN.exec(roleArn)?.[1];
  if (!name)
    throw new ValidationError("Check the role's ARN: arn:aws:iam::<account>:role/<name>", "connector.role_arn");
  const audience = typeof input.audience === "string" ? input.audience.trim() : "";
  if (!AUDIENCE.test(audience) || audience.includes(",")) {
    throw new ValidationError("Type the one audience the token is for", "connector.role_audience");
  }
  return { roleArn, audience, name };
}

/** The role's name, the last part of its ARN: its session's name and its source identity. */
export const roleName = (roleArn: string) => ROLE_ARN.exec(roleArn)?.[1] ?? "";

/** Tokens from STS for this process, set at boot when `AWS_ROLE_STS_REGION` is (`start.ts`); none: refused. */
let processTokens: AwsRoleTokens | null = null;

export function setAwsRoleTokens(tokens: AwsRoleTokens | null) {
  processTokens = tokens;
}

/** The tokens a caller's deps name (a test's), else this process's. */
export const awsRoleTokensOf = (deps: { awsRole?: AwsRoleTokens }) => deps.awsRole ?? processTokens;

/** A token as the role, for its audience, asked for the agent's workspace (`sts:ExternalId`): `AwsRoleRefused` when AWS refuses, `AwsRoleUnavailable` for anything else. */
export async function awsRoleToken(
  deps: { awsRole?: AwsRoleTokens },
  role: AwsRole,
  orgId: string,
): Promise<{ accessToken: string; expiresAt: Date }> {
  const tokens = awsRoleTokensOf(deps);
  if (!tokens) {
    throw new ValidationError("This server doesn't sign agents in by an AWS role", "connector.aws_role_off");
  }
  const got = await tokens.token({
    roleArn: role.roleArn,
    name: roleName(role.roleArn),
    externalId: orgId,
    audience: role.audience,
    seconds: AWS_ROLE_TOKEN_SECONDS,
  });
  return { accessToken: got.token, expiresAt: got.expiresAt };
}
