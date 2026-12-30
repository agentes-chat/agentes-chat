import type { ApiClient, SecretRequest, SecretRequestItem, SecretRequestSaved } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, NOW, withChatPrefs } from "../../test/fake-api";
import { said } from "./said";

const ada = { type: "agent", id: ADA_ID } as const;
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const key = (name: string, label: string, over: Partial<SecretRequestItem> = {}): SecretRequestItem => ({
  name,
  kind: "key",
  label,
  site: null,
  username: null,
  purpose: "To chart last week's temperature",
  help: null,
  state: null,
  ...over,
});

const request = (n: number, over: Partial<SecretRequest>): SecretRequest => ({
  id: `00000000-0000-4000-8000-0000000000f${n}`,
  agentId: ADA_ID,
  channelId: ENG_ID,
  threadId: null,
  messageId: `k-${n}`,
  requestedForUserId: "u-walter",
  name: "STATION_KEY",
  label: "Keys of the greenhouse sensors",
  purpose: "To chart how warm each greenhouse was last week.",
  target: { kind: "env" },
  machineId: null,
  publicKey: "pk",
  status: "pending",
  expiresAt: at(-15),
  deliveredAt: null,
  removed: false,
  ...over,
});
const given = { status: "delivered", publicKey: null, deliveredAt: at(2) } as const;

const ITEMS = [
  key("STATION_KEY", "Weather station"),
  key("NORTH_SENSOR_KEY", "Sensor of the north greenhouse"),
  key("PUMP_KEY", "Irrigation pump of the south greenhouse and of the seedling tables beside it"),
  key("FORECAST_KEY", "Rain forecast"),
];
const SAVED: Omit<SecretRequestSaved, "index">[] = [
  { id: "v-1", title: "STATION_KEY", username: null, team: false },
  { id: "v-2", title: "NORTH_GREENHOUSE_SENSOR_KEY", username: null, team: false },
  { id: "v-3", title: "PUMP_KEY", username: null, team: false },
  { id: "v-4", title: "FORECAST_KEY", username: null, team: false },
];

/** Every state of a secret's card since one press shares several: offered, tested, how it went, and asked for again. */
export const SECRETS: SecretRequest[] = [
  request(1, { ...given, trial: "testing" }),
  request(2, { ...given, trial: "worked" }),
  request(3, { ...given, trial: "refused" }),
  request(4, { trial: "refused", purpose: "The station answered 401 to this key." }),
  request(5, {
    trial: "refused",
    items: ITEMS.map((item, i) =>
      i === 1
        ? { ...item, trial: "refused", purpose: "The sensor doesn't know this key." }
        : { ...item, state: "saved", trial: "worked" },
    ),
  }),
  request(6, { items: ITEMS }),
];

export function secretCards(state: FakeState) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  state.approvals = [];
  state.messages = [
    ...state.messages.filter((m) => m.channelId !== ENG_ID),
    ...SECRETS.map((secretRequest, i) =>
      said(secretRequest.messageId ?? "", ada, "", 20 - i, { agentRunId: `r-k-${i}`, meta: { secretRequest } }),
    ),
  ];
  return state;
}

/** The Vault's saved ones for the last card, each the only one for its item. */
export function serveSecrets(api: ApiClient) {
  api.secrets.saved = async (_orgId, requestId) =>
    requestId === SECRETS.at(-1)?.id ? SAVED.map((item, index) => ({ ...item, index })) : [];
}
