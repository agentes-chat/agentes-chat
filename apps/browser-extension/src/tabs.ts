import {
  type BrowserAgent,
  type BrowserAnswer,
  type BrowserCommand,
  type BrowserOffer,
  DEVICE_LIMITS,
} from "@agenteschat/adapters/browser-device";
import { drawAccessory, drawAgent } from "@agenteschat/ui/agent/engine";
import { normalizeAppearance } from "@agenteschat/ui/agent/look";
import type { PageTask } from "./page";

import {
  allowedSite,
  currentTab,
  needsApproval,
  Problem,
  type Prompt,
  permissionPattern,
  type SharedTab,
} from "./protocol";

declare const agentesPage: typeof import("./page");

interface Grant extends SharedTab {
  documentId: string;
  agent: BrowserAgent;
}
export type Approve = (question: Prompt) => Promise<boolean>;
type Context = {
  offer: BrowserOffer;
  agent: BrowserAgent;
  approve: Approve;
  begin: () => Promise<{ domains: string[] | null }>;
  active: () => boolean;
};

type Outcome = { answer: BrowserAnswer; state: "done" | "failed" | "denied" | "stopped"; capture?: boolean };
class Refusal extends Error {
  constructor(
    message: string,
    readonly state: Outcome["state"] = "failed",
  ) {
    super(message);
  }
}
/** The same agent portrait as the app. Only pixels cross into the isolated page, with no network request. */
function indicator(agent: BrowserAgent) {
  const ctx = new OffscreenCanvas(48, 48).getContext("2d");
  const { color, eyes, accessory } = normalizeAppearance(agent.appearance);
  const withAccessory = accessory && accessory !== "none";
  if (ctx) {
    drawAgent(ctx, withAccessory ? 8 : 4, withAccessory ? 11 : 4, withAccessory ? 32 : 40, {
      color,
      eyes,
      cells: 12,
      after: withAccessory ? (g, size, frame) => drawAccessory(g, size, accessory, frame) : undefined,
    });
  }
  return {
    name: agent.name,
    color: color ?? "sky",
    face: ctx ? Array.from(ctx.getImageData(0, 0, 48, 48).data) : [],
    takeOver: chrome.i18n.getMessage("takeOver"),
  };
}

const success = (text: string): BrowserAnswer => ({ ok: true, text });
const stopped = () => new Refusal("The person stopped sharing or the document changed.", "stopped");
const refused = () => new Refusal("The person declined this action. Stop and wait for their instructions.", "denied");
const publicTab = ({ handle, agentId, title, origin, tabId }: Grant): SharedTab => ({
  handle,
  agentId,
  title,
  origin,
  tabId,
});
const address = ({ handle, origin }: Pick<Grant, "handle" | "origin">) => ({ handle, origin });
async function inject(tabId: number, task: PageTask, documentId?: string) {
  if (task.kind === "show") {
    const [installed] = await chrome.scripting.executeScript({ target: { tabId }, files: ["page.js"] });
    if (installed?.frameId !== 0 || !installed.documentId) throw stopped();
    documentId = installed.documentId;
  }
  const [top] = await chrome.scripting.executeScript({
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
    func: (input: PageTask) => agentesPage.onPage(input),
    args: [task],
  });
  if (top?.frameId !== 0 || !top.documentId || !top.result) throw stopped();
  if (!top.result.ok) throw new Refusal(top.result.text);
  return { documentId: top.documentId, text: top.result.text, link: top.result.link };
}
export async function hide(grant: Pick<Grant, "handle" | "origin" | "tabId" | "documentId">) {
  await inject(grant.tabId, { kind: "hide", ...address(grant) }, grant.documentId).catch(() => {});
}

async function settled(id: number, active: () => boolean) {
  const end = Date.now() + 15_000;
  while (active() && Date.now() < end) {
    const tab = await chrome.tabs.get(id);
    if (tab.status === "complete" && tab.url && tab.url !== "about:blank" && !tab.pendingUrl) return tab;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Refusal("This tab did not finish loading. Have the person share it when ready.");
}

/** A grant covers exactly one agent, one tab and one origin. No tab ID is sent off the device. */
export class Tabs {
  private grants = new Map<string, Grant>();
  constructor(
    readonly server: string,
    private changed: () => void,
    private releaseHosts: () => Promise<void>,
  ) {}
  get shared() {
    return [...this.grants.values()].map(publicTab);
  }
  get cleanup() {
    return [...this.grants.values()].map((g) => ({ ...address(g), documentId: g.documentId, tabId: g.tabId }));
  }
  byId(id: number) {
    return [...this.grants.values()].find((g) => g.tabId === id);
  }
  owned(handle: string, tabId: number, document?: string) {
    const g = this.grants.get(handle);
    return !!g && g.tabId === tabId && g.documentId === document;
  }
  async unshare(handle: string) {
    const grant = this.grants.get(handle);
    if (!grant) return;
    this.grants.delete(handle);
    this.changed();
    await hide(grant);
    await this.releaseHosts();
  }
  async clear(allowed: string[] = []) {
    await Promise.all(
      [...this.grants.values()].filter((g) => !allowed.includes(g.agentId)).map((g) => this.unshare(g.handle)),
    );
  }
  async share(tabId: number, origin: string, agent: BrowserAgent, active: () => boolean, fromPanel = false) {
    const tab = fromPanel ? await currentTab() : await chrome.tabs.get(tabId);
    if (
      !tab ||
      tab.id !== tabId ||
      tab.incognito ||
      tab.pendingUrl ||
      allowedSite(tab.url, this.server)?.origin !== origin
    )
      throw new Problem("tab");
    if (!active() || this.byId(tabId) || this.grants.size >= DEVICE_LIMITS.tabs) throw new Problem("unavailable");
    const handle = crypto.randomUUID();
    const shown = await inject(tabId, {
      kind: "show",
      handle,
      origin,
      ...indicator(agent),
    });
    const grant = {
      handle,
      tabId,
      agentId: agent.id,
      agent,
      origin,
      title: shown.text,
      documentId: shown.documentId,
    };
    if (!active() || this.byId(tabId)) {
      await hide(grant);
      throw stopped();
    }
    this.grants.set(handle, grant);
    this.changed();
    return grant;
  }

  /** Same-site document loads discard all old references. A redirect, lost permission or hidden URL ends sharing. */
  async changedTab(tabId: number, change: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
    const grant = this.byId(tabId);
    if (!grant || (!change.status && !change.url)) return;
    if (!tab.url || allowedSite(tab.url, this.server)?.origin !== grant.origin || tab.incognito) {
      await this.unshare(grant.handle);
      return;
    }
    if (change.status !== "complete") return;
    try {
      const next = await inject(tabId, {
        kind: "show",
        ...address(grant),
        ...indicator(grant.agent),
      });
      if (this.grants.get(grant.handle) !== grant) {
        await hide({ ...grant, documentId: next.documentId });
        return;
      }
      grant.documentId = next.documentId;
      grant.title = next.text;
      this.changed();
    } catch {
      if (this.grants.get(grant.handle) === grant) await this.unshare(grant.handle);
    }
  }

  private async checked(grant: Grant, documentId: string, active: () => boolean) {
    const tab = await chrome.tabs.get(grant.tabId);
    if (
      !active() ||
      this.grants.get(grant.handle) !== grant ||
      grant.documentId !== documentId ||
      tab.pendingUrl ||
      tab.status === "loading" ||
      tab.incognito ||
      allowedSite(tab.url, this.server)?.origin !== grant.origin
    )
      throw stopped();
    return tab;
  }

  /** Only the person reviewing this specific request can bring its tab forward without approving anything. */
  async reveal(handle: string, pending: () => boolean) {
    const grant = this.grants.get(handle);
    if (!grant) throw new Problem("tab");
    const tab = await this.checked(grant, grant.documentId, pending).catch(() => {
      throw new Problem("tab");
    });
    if (!pending()) throw new Problem("expired");
    await chrome.tabs.update(grant.tabId, { active: true });
    if (pending()) await chrome.windows.update(tab.windowId, { focused: true });
  }

  async run(context: Context): Promise<Outcome> {
    try {
      return { answer: await this.perform(context), state: "done" };
    } catch (error) {
      const { command } = context.offer;
      const grant = "tab" in command && this.grants.get(command.tab);
      if (grant && grant.agentId === context.agent.id && "ref" in command)
        await inject(grant.tabId, { kind: "dismiss", ...address(grant) }, grant.documentId).catch(() => {});
      const capture = error instanceof Problem && error.issue === "capture";
      const text =
        error instanceof Refusal
          ? error.message
          : capture
            ? "Click the extension icon with this tab active, then request a new screenshot."
            : "The browser action could not be verified. Check the shared tab before trying again.";
      return { answer: { ok: false, text }, state: error instanceof Refusal ? error.state : "failed", capture };
    }
  }

  private async perform({ offer, agent, approve, begin, active }: Context): Promise<BrowserAnswer> {
    const { agentId, expiresAt, command } = offer;
    const grant = "tab" in command ? this.grants.get(command.tab) : undefined;
    const documentId = grant?.documentId ?? "";
    if (!active()) throw stopped();
    if ("tab" in command && (!grant || grant.agentId !== agentId)) throw stopped();
    const allowed = (url: string, domains: string[] | null) => allowedSite(url, this.server, domains);
    const destination = "url" in command ? command.url : undefined;
    const site = destination ? allowed(destination, offer.domains) : null;
    if ((destination && !site) || (grant && !allowed(grant.origin, offer.domains))) throw stopped();
    const origin = grant?.origin ?? site?.origin ?? "";
    let target: string | undefined;
    let link: string | undefined;
    if (grant && "tab" in command) {
      await this.checked(grant, documentId, active);
      const task: PageTask =
        "ref" in command || command.action === "screenshot"
          ? { kind: "inspect", command, ...address(grant) }
          : { kind: "check", ...address(grant) };
      const outcome = await inject(grant.tabId, task, documentId);
      target = outcome.text;
      link = outcome.link;
      if (link && !allowed(link, offer.domains)) throw stopped();
    }
    const question: Prompt = {
      id: offer.id,
      tabId: grant?.tabId,
      agentId,
      expiresAt,
      action: command.action,
      origin,
      destination: site?.href,
      target,
      link: link && new URL(link).origin !== origin ? link : undefined,
      value: "text" in command ? command.text : "key" in command ? command.key : undefined,
    };
    if (!active()) throw stopped();
    if (needsApproval(command) && !(await approve(question))) throw refused();
    if (site && !(await chrome.permissions.contains({ origins: [permissionPattern(site.href)] }))) throw refused();
    if (!active()) throw stopped();
    // Recheck the server's grant, DM, run and domain policy after the human and native prompts.
    const { domains } = await begin();
    if (
      !active() ||
      (destination && !allowed(destination, domains)) ||
      (link && !allowed(link, domains)) ||
      (grant && !allowed(grant.origin, domains))
    )
      throw stopped();
    if (command.action === "tabs") {
      const tabs = this.shared
        .filter((g) => g.agentId === agentId && allowed(g.origin, domains))
        .map((g) => ({ tab: g.handle, site: g.origin, title: g.title }));
      return success(JSON.stringify(tabs));
    }
    if (command.action === "open") {
      if (!site || this.grants.size >= DEVICE_LIMITS.tabs) throw stopped();
      const tab = await chrome.tabs.create({ url: site.href, active: true });
      if (tab.id === undefined) throw stopped();
      await settled(tab.id, active);
      const g = await this.share(tab.id, site.origin, agent, active);
      return success(JSON.stringify({ tab: g.handle, site: g.origin, title: g.title }));
    }
    if (!grant) throw stopped();
    const tab = await this.checked(grant, documentId, active);
    const { tabId } = grant;
    if (command.action === "navigate") {
      if (!site) throw stopped();
      await this.unshare(grant.handle);
      if (!active()) throw stopped();
      await chrome.tabs.update(tabId, { url: site.href });
      await settled(tabId, active);
      const g = await this.share(tabId, site.origin, agent, active);
      return success(JSON.stringify({ tab: g.handle, site: g.origin, title: g.title }));
    }
    if (command.action === "focus") {
      await chrome.tabs.update(tabId, { active: true });
      if (active()) await chrome.windows.update(tab.windowId, { focused: true });
      return success("Focused.");
    }
    if (command.action === "close") {
      await this.unshare(grant.handle);
      if (!active()) throw stopped();
      await chrome.tabs.remove(tabId);
      return success("Closed.");
    }
    if (command.action === "screenshot") return this.capture(grant, documentId, command, question, active, approve);
    const { text } = await inject(tabId, { kind: "act", command, ...address(grant) }, documentId);
    if (!active()) throw stopped();
    return success(text.slice(0, DEVICE_LIMITS.text));
  }

  /** captureVisibleTab is window-scoped. Verify the foreground document on both sides, then show the exact image
   * locally for a second decision. An unexpected tab is never sent just because the person agreed to capture. */
  private async capture(
    grant: Grant,
    documentId: string,
    command: Extract<BrowserCommand, { tab: string }>,
    question: Prompt,
    active: () => boolean,
    approve: Approve,
  ) {
    const check = async () => {
      const tab = await this.checked(grant, documentId, active);
      if (!tab.active || (await currentTab())?.id !== grant.tabId)
        throw new Refusal("The shared tab must be in front for a screenshot.");
      await inject(grant.tabId, { kind: "inspect", ...address(grant), command }, documentId);
      return tab.windowId;
    };
    const win = await check();
    if (!active()) throw stopped();
    const preview = await chrome.tabs.captureVisibleTab(win, { format: "jpeg", quality: 72 }).catch(() => {
      throw new Problem("capture");
    });
    await check();
    const image = preview.split(",")[1];
    if (!image?.startsWith("/9j/") || image.length > DEVICE_LIMITS.image)
      throw new Refusal("The screenshot is too large.");
    if (!active() || !(await approve({ ...question, id: crypto.randomUUID(), preview }))) throw refused();
    await check();
    return { ok: true, text: "The person approved this screenshot.", image };
  }
}
