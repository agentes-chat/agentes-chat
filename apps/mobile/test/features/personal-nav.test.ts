import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { workRows } from "../../src/features/me/logic";
import { menuPlaces } from "../../src/features/menu/logic";

// A personal workspace on the phone (ADR 0159): the same screens and data, only what is in sight and its words change.
const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the tabs of a personal workspace", () => {
  test("the same five as a team's: no tab is hidden by the mode, and Threads is pushed from You › Work in both", () => {
    const tabs = read("app/(app)/(main,sheet)/(tabs)/_layout.tsx");
    expect(tabs).not.toContain("teamOnly");
    // The bar may hide (the iPhone's toolbar takes its place), never a tab of it.
    expect(read("src/features/tabs/SystemTabBar.tsx")).not.toMatch(/Trigger[^>]*\bhidden/);
    expect(tabs).not.toContain("isPersonal");
    // The list, pushed over the tabs in every workspace, at /conversations/threads.
    const route = read("app/(app)/(main,sheet)/conversations/[kind].tsx");
    expect(route).toContain('if (kind === "threads") return <ThreadsScreen />;');
    expect(route).not.toContain("isPersonal");
    expect(read("src/features/chats/ThreadsScreen.tsx")).toContain("<PushedLargeTitle");
    const me = read("src/features/me/MeScreen.tsx");
    expect(me).toContain('onPress={() => open("/conversations/threads")}');
    expect(me).toContain("{...(threadMarks.waiting > 0");
  });

  test("the menu under Conversas lists the same places in both, but for its people: a team's members, your agents' team", () => {
    const places = (personal: boolean, docked: boolean) => {
      const { first, more } = menuPlaces({ docked, personal, gone: new Set() });
      return [...first, ...more];
    };
    for (const docked of [true, false]) {
      const [team, own] = [places(false, docked), places(true, docked)];
      expect(own).not.toContain("members");
      expect(own).toContain("team");
      expect(own.filter((place) => place !== "team").sort()).toEqual(team.filter((p) => p !== "members").sort());
    }
  });
});

describe("Conversas in a personal workspace", () => {
  test("a quiet #general stays out of Recentes and its See all while the person is alone", () => {
    const chats = read("src/features/chats/ChatsScreen.tsx");
    expect(chats).toContain("recentRows(withoutQuietGeneral(pinned.rows, hideGeneral))");
    expect(chats).toContain("isPersonal(org) && ![...memberById.keys()].some((id) => id !== meId)");
    const list = read("src/features/chats/ConversationListScreen.tsx");
    expect(list).toContain("withoutQuietGeneral(rightHandPin(list.rows, rightHandOf(dir.agents)).rows, hideGeneral)");
    expect(list).toContain("recentRows(all)");
  });
});

describe("You in a personal workspace", () => {
  const me = read("src/features/me/MeScreen.tsx");

  test("no workspace name after the handle, and its own words under the workspace", () => {
    expect(me).toContain("personal ? null : org.org?.name]");
    expect(me).toContain("t(modeKey(org.org, `mobile.me.role.");
    expect(me).toContain("<WorkspaceMark org={org.org} size={ROW_TILE} />");
  });

  test("Calendar includes routines and leads Work in a personal workspace", () => {
    expect(workRows(true)).toEqual([
      "calendar",
      "issues",
      "code",
      "threads",
      "store",
      "skills",
      "wiki",
      "dashboards",
      "memory",
      "team",
      "archived",
    ]);
  });

  test("a team's Work starts with Threads and Issues, then one Calendar entry", () => {
    expect(workRows(false)).toEqual([
      "threads",
      "issues",
      "calendar",
      "members",
      "store",
      "skills",
      "code",
      "wiki",
      "dashboards",
      "memory",
      "archived",
    ]);
  });

  test("Work opens the team, members, store, skills and coding screens", () => {
    // The Drive is a tab: no row of its own in You.
    expect(me).not.toContain('open("/drive")');
    expect(me).toContain('onPress={() => open("/team")}');
    // Members (a team's: Android has no places menu to list them), the app store and Skills in the work too, the
    // screens Settings opens (Skills for who may read the workspace). The store leads to Apps, what is connected.
    expect(me).toContain('onPress={() => open("/me/members")}');
    expect(me).toContain('onPress={() => open("/connectors/store")}');
    expect(me).toContain('skills: can(org.org, "read") ? (');
    expect(me).toContain('onPress={() => open("/settings/skills")}');
    // Código (ADR 0215): the sessions, pushed as their own screen.
    expect(me).toContain('onPress={() => open("/coding")}');
  });

  test("Agents' Team row stays a team's: a personal workspace has it in You › Work", () => {
    const agents = read("src/features/agents/AgentsScreen.tsx");
    expect(agents).toMatch(
      /\{total > 0 && !isPersonal\(org\) \? \(\s*<LandRow[^>]*>\s*<TeamEntry divider=\{showsManager\} \/>/,
    );
  });

  test("a personal workspace in the lists wears your face and says whose it is", () => {
    const pages = read("src/features/me/WorkspacesPages.tsx");
    // From the place it is listed under: a server, or one of its accounts (ADR 0183). Whose name and face it has is
    // `workspaceLabel` and `isMine` (`test/workspaces.test.ts`).
    expect(pages).toContain("<WorkspaceMark org={o} server={g.place} />");
    expect(pages).toContain("sub={notes.get(o.id) ?? t(modeKey(o, `mobile.me.role.");
    for (const tree of [featureKeysEn, featureKeysPtBR]) {
      expect(typeof tree.me.role.ownerPersonal).toBe("string");
      expect(typeof tree.me.role.memberPersonal).toBe("string");
    }
  });
});
