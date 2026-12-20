import { createFileRoute } from "@tanstack/react-router";
import { CodePage } from "@/components/code/CodePage";

/** History for old links. New work starts in a chat or a task. */
export const Route = createFileRoute("/org/$orgId/code/")({
  component: () => <CodePage activeId={null} />,
});
