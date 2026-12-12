import { sign } from "node:crypto";

class StoreError extends Error {}
export function check(condition, message) {
  if (!condition) throw new StoreError(message);
}
export async function run(task) {
  try {
    await task();
  } catch (e) {
    console.error(
      e instanceof StoreError ? e.message : "Cannot complete the store request. No account details logged.",
    );
    process.exitCode = 1;
  }
}

function code(value) {
  return /^[A-Z_.]{1,72}$/.test(value) ? value : "UNKNOWN";
}
export async function request(label, url, method, token, payload, form = false) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (payload) headers["Content-Type"] = form ? "application/x-www-form-urlencoded" : "application/json";
  const response = await fetch(url, {
    method,
    headers,
    body: form ? payload : JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
    redirect: "error",
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new StoreError(`${label} HTTP ${response.status} without JSON`);
  }
  if (!response.ok) {
    const flags = data.errors?.map((e) => code(e.code)) ?? [code(data.error?.status)];
    const explanation = String(data.error?.message || "");
    const hint = [
      "in review",
      "permissions",
      "draft",
      "changesNotSentForReview",
      "rolled out",
      "already been used",
      "no active",
      "not found",
      "shadowed",
      "country",
      "changes in review",
    ].filter((word) => explanation.includes(word));
    throw new StoreError([label, "HTTP", response.status, ...flags, ...hint].join(" "));
  }
  return data;
}

export const bundle = "chat.agentes.app";
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
function jwt(algorithm, header, claims, key) {
  const data = `${encode(header)}.${encode(claims)}`;
  const signature = sign(algorithm, Buffer.from(data), { key, dsaEncoding: "ieee-p1363" });
  return `${data}.${signature.toString("base64url")}`;
}

export async function apple(label, path, method = "GET", body) {
  const iat = now();
  const { ASC_API_ISSUER_ID: iss, ASC_API_KEY_ID: kid, ASC_API_KEY_P8: key } = process.env;
  const token = jwt(
    "sha256",
    { alg: "ES256", kid, typ: "JWT" },
    { iss, iat, exp: iat + 120, aud: "appstoreconnect-v1", scope: [`${method} ${path}`] },
    key,
  );
  return request(label, `https://api.appstoreconnect.apple.com${path}`, method, token, body);
}
export async function publisher() {
  const account = JSON.parse(process.env.PLAY_SERVICE_ACCOUNT_JSON);
  const iat = now();
  const aud = "https://oauth2.googleapis.com/token";
  const assertion = jwt(
    "RSA-SHA256",
    { alg: "RS256", typ: "JWT" },
    { iss: account.client_email, aud, scope: "https://www.googleapis.com/auth/androidpublisher", iat, exp: iat + 600 },
    account.private_key,
  );
  const form = new URLSearchParams({ assertion, grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" });
  const { access_token: token } = await request("Play authentication", aud, "POST", null, form, true);
  check(token, "Missing Play authorization");
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${bundle}`;
  return (label, path, method = "GET", body) => request(label, url + path, method, token, body);
}
