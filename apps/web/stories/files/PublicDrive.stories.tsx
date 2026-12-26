import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { loadI18n } from "@/i18n";
import { PublicDriveListing } from "@/public-drive/PublicDrive";
import { PublicHome, ReportForm, ReportSent } from "@/public-drive/PublicPages";
import { pageDrawn } from "../page-frame";

const meta = {
  title: "Web/Files/Public Drive",
  parameters: {
    layout: "fullscreen",
    covers: { files: ["public-drive/PublicDrive.tsx", "public-drive/PublicPages.tsx"] },
  },
  loaders: [async () => ({ i18n: await loadI18n("en") })],
} satisfies Meta;
export default meta;

const server = { product: "agentes.chat", report: true };
const page = (content: ReactNode): StoryObj => ({
  render: (_args, { loaded }) => <I18nextProvider i18n={loaded.i18n}>{content}</I18nextProvider>,
});
const file = { key: "example", name: "Schedule.txt", preview: false, media: null };
const story = (title: string | null, expiresAt: string | null = "2030-04-05T15:00:00.000Z") =>
  page(
    <PublicDriveListing
      code="example"
      data={title ? { single: true, files: [{ ...file, title }], expiresAt } : null}
      server={server}
    />,
  );

export const SharedFile = story("Production schedule");
export const UntilRevoked = {
  ...story("Production-schedule-for-the-international-summer-campaign-and-final-deliveries.txt", null),
  tags: ["narrow"],
};
export const Loading = page(<PublicDriveListing code="example" data={undefined} server={server} />);
export const Unavailable = story(null);
const WORD = `<style>body{font:16px/1.5 serif;margin:32px}</style><h1>Production schedule</h1><p>${"The first deliveries leave the warehouse on Monday. ".repeat(30)}</p>`;
/** A Word document, drawn in the sealed frame. */
export const SharedDocument: StoryObj = {
  ...page(
    <PublicDriveListing
      code="example"
      data={{ single: true, files: [{ ...file, title: "Production schedule.docx", preview: true }], expiresAt: null }}
      server={server}
    />,
  ),
  beforeEach: () => {
    const { fetch } = globalThis;
    globalThis.fetch = Object.assign(
      async (...asked: Parameters<typeof fetch>) =>
        String(asked[0]).endsWith("/preview")
          ? Response.json({ kind: "document", html: WORD, pages: 1 })
          : fetch(...asked),
      fetch,
    );
    return () => {
      globalThis.fetch = fetch;
    };
  },
  play: async () => {
    await pageDrawn("iframe.public-drive__document");
  },
  tags: ["narrow"],
};
/** On a server where nobody reads reports, under a registered host's own long name. */
export const WithoutReport = {
  ...page(
    <PublicDriveListing
      code="example"
      data={{ single: true, files: [{ ...file, title: "Production schedule" }], expiresAt: null }}
      server={{ product: "Northwind International Logistics Workspace", report: false }}
    />,
  ),
  tags: ["narrow"],
};
export const FirstPage = { ...page(<PublicHome server={server} />), tags: ["narrow"] };
export const Report = {
  ...page(<ReportForm link="https://files.example.com/s/Zx3kQ9vT1mLw8RbN5cYdEa" />),
  tags: ["narrow"],
};
export const ReportThanks = { ...page(<ReportSent />), tags: ["narrow"] };
