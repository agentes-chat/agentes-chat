import { ADA_ID, ENG_ID, type FakeState } from "../../web/test/fake-api";
import { notification } from "../../web/test/fakes/notifications";
import { emailToReadFirst } from "../../web/test/fakes/read-first-sample";
import { FIRST_FILE_ID } from "./worlds";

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
