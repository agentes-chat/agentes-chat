import type { ApiClient } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState } from "../../web/test/fake-api";
import { notification } from "../../web/test/fakes/notifications";
import { emailToReadFirst } from "../../web/test/fakes/read-first-sample";
import { FIRST_FILE_ID, firstFile } from "./worlds";

/** Ada's email with files, waiting on me in #eng and in the inbox: one of the Drive, a long name, one it forwards. */
export function emailWithFiles(state: FakeState) {
  const email = emailToReadFirst(state);
  email.readFirst = false;
  if (email.email)
    email.email.files = [
      { id: FIRST_FILE_ID, version: 1, name: "October invoice.pdf", size: 84_000 },
      {
        id: null,
        version: null,
        name: "Supply agreement between Acme and Northwind, second revision with annexes, signed.docx",
        size: 310_000,
      },
      { id: null, version: null, name: "order.zip", size: 9_400_000 },
    ];
  state.notifications = [
    notification({
      id: "n-email",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { approvalId: email.id, channelId: ENG_ID },
    }),
    ...(state.notifications ?? []),
  ];
}

/** The first sample file's public link was ended by whoever runs the server (`/file-share?id=file-first`). */
export function endedLink(api: ApiClient) {
  const { inspectLink } = api.artifacts;
  api.artifacts.inspectLink = async (orgId, target) => {
    const found = await inspectLink(orgId, target);
    const ended = (await firstFile(api))[FIRST_FILE_ID] === target.artifactId;
    return ended ? { ...found, ended: { reason: "Terms 5: pretends to be another company", cloud: true } } : found;
  };
}
