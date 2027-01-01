import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { OwnAccountKeysPage } from "@/components/workspace-app/AccountKeysPage";

/** Settings › Your account › Workspace apps › one app › my own accounts of one kind (ADR 0408 §7), which nobody else reads. */
export const Route = createFileRoute("/org/$orgId/settings_/lent/$app_/$account")({
  component: function Page() {
    const { app, account } = Route.useParams();
    return (
      <Main>
        <OwnAccountKeysPage key={`${app} ${account}`} app={app} account={account} />
      </Main>
    );
  },
});
