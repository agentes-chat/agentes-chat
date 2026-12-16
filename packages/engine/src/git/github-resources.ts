import { type GitHubRef, githubRef } from "@agenteschat/live/github";
import type { GitHubHttp } from "./github-app";

export interface ReaderScope {
  orgId: string;
  connection: string;
  viewer: string;
  grantVersion: string;
}
function endpoint({ kind, resource: r }: GitHubRef) {
  switch (kind) {
    case "repository":
      return "";
    case "issue":
      return "/issues/" + r;
    case "pull":
      return "/pulls/" + r;
    case "discussion":
    case "file":
      return null;
    case "release":
      return "/releases/tags/" + encodeURIComponent(r);
    case "compare":
      return "/compare/" + encodeURIComponent(r);
    case "commit":
      return "/commits/" + r;
    case "run":
      return r.includes("/") ? "/actions/jobs/" + r.split("/").pop() : "/actions/runs/" + r;
    case "comment":
      return r.startsWith("issuecomment-")
        ? "/issues/comments/" + r.slice(13)
        : r.startsWith("discussion_r")
          ? "/pulls/comments/" + r.slice(12)
          : null;
  }
}
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").slice(0, 180) : "");
export function publicGitHubReads(http: GitHubHttp, readerToken?: string) {
  const pending = new Map<string, Promise<Awaited<ReturnType<typeof read>>>>();
  let resume = 0;
  async function read(ref: GitHubRef) {
    const path = endpoint(ref);
    if (path === null) return null;
    const response = await http.fetch(http.apiUrl + "/repos/" + ref.repository + path, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        ...(readerToken ? { authorization: "Bearer " + readerToken } : {}),
        Accept: "application/vnd.github+json",
        "User-Agent": "agenteschat",
      },
    });
    if (response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0")
      resume = Date.now() + 1000 * Math.max(60, Number(response.headers.get("retry-after")) || 0);
    if (!response.ok || Number(response.headers.get("content-length")) > 524288) return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    const bytes = new Uint8Array(524288);
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
    const data = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
    if (!readerToken && (data.private || data.visibility === "private")) return null;
    if (ref.kind === "comment" && data.html_url !== ref.url) return null;
    const title = clean(
      data.title ??
        data.display_title ??
        data.name ??
        data.commit?.message ??
        data.tag_name ??
        data.body ??
        data.status,
    );
    if (!title) return null;
    const state = data.merged ? "merged" : data.draft ? "draft" : clean(data.conclusion ?? data.state ?? data.status);
    return {
      url: ref.url,
      title,
      siteName: "GitHub · " + ref.repository,
      description:
        [state, clean(data.user?.login ?? data.author?.login), clean(data.description), clean(data.head?.ref)]
          .filter(Boolean)
          .join(" · ") || null,
      image: null,
      icon: null,
    };
  }
  return (scope: ReaderScope, url: string) => {
    const ref = githubRef(url);
    if (!ref || resume > Date.now()) return Promise.resolve(null);
    const key = JSON.stringify([
      scope.orgId,
      scope.connection,
      scope.viewer,
      scope.grantVersion,
      "github",
      ref.kind,
      url,
    ]);
    const hit = pending.get(key);
    if (hit) return hit;
    if (pending.size >= 8) return Promise.resolve(null);
    const result = read(ref)
      .catch(() => null)
      .finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
