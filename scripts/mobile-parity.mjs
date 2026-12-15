import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function checkMobileParity(description, hasMobile) {
  const body = description.replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "");
  const categories = [...body.matchAll(/^Mobile:[ \t]*(Core|Adaptive|Desktop-first)[ \t]*$/gim)];
  if (categories.length !== 1)
    return "Choose one line in the PR description, Mobile: Core, Mobile: Adaptive or Mobile: Desktop-first.";
  if (hasMobile && categories[0][1].toLowerCase() !== "desktop-first") return null;
  const reason = body.match(/^Phone:[ \t]*(.+)$/im)?.[1]?.trim();
  if (!reason || reason.length < 12 || reason.startsWith("<") || /^(todo|tbd|n\/a)\b/i.test(reason))
    return "Add a Phone: line explaining the mobile equivalent or exception in the PR description.";
  return null;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { pull_request } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const error = checkMobileParity(pull_request.body ?? "", process.env.PHONE_CHANGED === "true");
  if (error) {
    console.error(`::error::${error}`);
    process.exitCode = 1;
  }
}
