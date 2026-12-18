export type CaptchaKind = "hcaptcha_standard" | "recaptcha_v2" | "recaptcha_v3" | "turnstile";

export type CaptchaDescriptor = {
  attemptId: string;
  kind: CaptchaKind;
  origin: string;
  pageUrl: string;
  sitekey: string;
  action?: string;
  minScore?: number;
  userAgent?: string;
};

export type CaptchaErrorKind =
  | "invalid_request"
  | "authentication"
  | "insufficient_credits"
  | "rate_limited"
  | "timeout"
  | "unknown"
  | "unsupported"
  | "provider_error"
  | "invalid_response"
  | "cancelled"
  | "expired";

export class CaptchaProviderError extends Error {
  constructor(
    public kind: CaptchaErrorKind,
    message: string,
    public options?: { providerAttemptId?: string; retryAfterMs?: number; chargedNanoUsd?: number },
  ) {
    super(message);
    this.name = "CaptchaProviderError";
  }
}

export type CaptchaSubmission =
  | { status: "pending"; providerAttemptId: string }
  | {
      status: "solved";
      providerAttemptId: string;
      artifact: { token: string; userAgent?: string; score?: number };
      chargedNanoUsd?: number;
    }
  | { status: "failed" | "expired" | "cancelled" | "unsupported" | "unknown"; providerAttemptId?: string; error: CaptchaErrorKind; retryAfterMs?: number };

export interface CaptchaSolver {
  readonly id: "ninetile" | "capmonster" | "imagetyperz";
  capabilities(): { kinds: CaptchaKind[]; disclosures: string[]; maxChargeNanoUsd: number };
  submit(input: CaptchaDescriptor): Promise<CaptchaSubmission>;
  poll(providerAttemptId: string): Promise<CaptchaSubmission>;
  cancel(providerAttemptId: string): Promise<{ status: "cancelled" | "already_terminal" | "not_found" | "unsupported" }>;
}

export function requireCaptchaArtifact(submission: CaptchaSubmission): Extract<CaptchaSubmission, { status: "solved" }> {
  if (submission.status !== "solved") {
    const error = submission.status === "failed" || submission.status === "expired" || submission.status === "cancelled" || submission.status === "unsupported" || submission.status === "unknown"
      ? submission.error
      : "unknown";
    throw new CaptchaProviderError(error, `Captcha attempt did not produce an artifact (${submission.status})`, {
      providerAttemptId: submission.providerAttemptId,
      retryAfterMs: submission.status === "failed" || submission.status === "expired" || submission.status === "cancelled" || submission.status === "unsupported" || submission.status === "unknown"
        ? submission.retryAfterMs
        : undefined,
    });
  }
  return submission;
}
