import type { Meta, StoryObj } from "@storybook/react-vite";
import { CustomEmoji } from "../src/components/CustomEmoji";

// A picture drawn here, no network.
const parrot = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" rx="2" fill="#e4572e"/></svg>',
)}`;

const meta = {
  title: "Kit/Chat/CustomEmoji",
  component: CustomEmoji,
  parameters: { layout: "centered" },
  args: { name: "party_parrot", url: parrot },
} satisfies Meta<typeof CustomEmoji>;

export default meta;
type Story = StoryObj<typeof meta>;

export const InWords: Story = {
  name: "In a line of words",
  render: (args) => (
    <p style={{ maxWidth: 320 }}>
      Shipped the release <CustomEmoji {...args} /> thanks everyone
    </p>
  ),
};
export const Large: Story = { name: "Large, on a tile", args: { size: "large" } };
