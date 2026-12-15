import type { Meta, StoryObj } from "@storybook/react-vite";
import { ReleaseNotes } from "../src/components/ReleaseNotes";

const meta = {
  title: "Kit/Content/Release notes",
  component: ReleaseNotes,
  parameters: { layout: "padded" },
} satisfies Meta<typeof ReleaseNotes>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Generated: Story = {
  args: {
    notes:
      "## What's Changed\n* Fix alert timestamps by @sam in https://github.com/example/app/pull/113\n* Clarify desktop links by @sam in https://github.com/example/app/pull/109\n\n**Full Changelog**: https://github.com/example/app/compare/v1.7.0...v1.8.0",
  },
};

export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 288, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    notes:
      "## Inbox\nRead **pending requests** before replying.\nYour approvals stay open until you decide.\n\n1. Open Inbox.\n2. Choose `Needs action`.\n\n[Read more](https://example.com/updates)",
  },
};
