import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/General",
  parameters: { covers: { route: "/org/$orgId/settings/$section" } },
} satisfies Meta;
export default meta;

/** The workspace's own settings, as its owner sees them. */
export const General: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/general`), tags: ["long-text"] };

/** The workspace's data didn't load: why and a way to ask again in the form's place, never empty fields. */
export const NotLoaded: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/general`, {
  prepare: (api) => {
    api.orgs.settings = async () => {
      throw new Error("no answer");
    };
  },
});

/** Settings with no section named: General opens. */
export const NoSectionNamed: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings`),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/settings" } },
};

/** Workspace apps, off: what the installation's owner reads on a server with no App sandbox. */
export const AppsOff: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/general`, {
  state: { workspaceApps: { state: "off", database: null, unbounded: false, kernel: null } },
});

/** The App sandbox runs apps. */
export const AppsOn: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/general`, {
  state: { workspaceApps: { state: "on", database: null, unbounded: false, kernel: "7.0.4" } },
});

/** It runs apps, on a database whose user can't limit the disk their statements fill. */
export const AppsUnbounded: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/general`, {
    state: { workspaceApps: { state: "on", database: null, unbounded: true, kernel: "7.0.4" } },
  }),
  tags: ["long-text"],
};

/** The App sandbox doesn't answer. */
export const AppsUnreachable: StoryObj = settingsScreen(`/org/${ORG_ID}/settings/general`, {
  state: { workspaceApps: { state: "unreachable", database: null, unbounded: false, kernel: null } },
});

/** The App sandbox would run them, and the pooler in front of the database keeps no session: the longest of the reasons. */
export const AppsNoDatabase: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/general`, {
    state: { workspaceApps: { state: "database", database: "pooler", unbounded: false, kernel: "7.0.4" } },
  }),
  tags: ["long-text"],
};

/** The App sandbox's Linux is too old, on a distribution that names its kernel at length. */
export const AppsUnsupported: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/general`, {
    state: {
      workspaceApps: {
        state: "unsupported",
        database: null,
        unbounded: false,
        kernel: "5.14.0-611.13.1.el9_7.x86_64+debug",
      },
    },
  }),
  tags: ["long-text"],
};
