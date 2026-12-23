import { createGoogleTokens, type GoogleServiceAccount } from "./google-token";

export const GOOGLE_CALENDAR_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events";
const PAGE = 2500;
const PAGES = 10;
const EVENT_FIELDS =
  "id,iCalUID,status,recurringEventId,summary,location,description,hangoutLink,conferenceData/entryPoints(entryPointType,uri),start,end,organizer(email,self),attendees(email,self,resource,responseStatus),attendeesOmitted,guestsCanSeeOtherGuests";

/** One date of an event as Google gives it (a repeating event comes as its dates). All of it was typed by others. */
export interface CalendarEvent {
  id: string;
  iCalUID: string;
  status?: string;
  recurringEventId?: string;
  summary?: string;
  location?: string;
  description?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  /** `dateTime` absent: it lasts whole days. */
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  organizer?: { email?: string; self?: boolean };
  attendees?: { email?: string; self?: boolean; resource?: boolean; responseStatus?: string }[];
  attendeesOmitted?: boolean;
  guestsCanSeeOtherGuests?: boolean;
}

export type CalendarAnswer = "accepted" | "declined" | "needsAction";

/** The calendar people invite the right hand on. Every call throws when it got no whole answer. */
export interface MeetingCalendar {
  /** Its address, lower case. */
  address: string;
  /** The dates that aren't over at `from` and start before `until`, which comes back earlier when they were too many to read. */
  list(from: Date, until: Date): Promise<{ events: CalendarEvent[]; until: Date }>;
  /** One date as it is now; null: gone. */
  get(eventId: string): Promise<CalendarEvent | null>;
  /** Its own answer on the event, with no mail to anybody. */
  respond(eventId: string, answer: CalendarAnswer): Promise<void>;
}

/** Google Calendar as `address`, through a service account that may act as it (domain-wide delegation). */
export function createGoogleCalendar(options: {
  address: string;
  account: GoogleServiceAccount;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}): MeetingCalendar {
  const http = options.fetch ?? fetch;
  const { address } = options;
  const tokens = createGoogleTokens({
    ...options,
    scope: GOOGLE_CALENDAR_SCOPE,
    subject: address,
    named: "calendar's service account",
  });

  /** The answer's body; null for an event that isn't there. Errors never carry the event or an address. */
  async function call<T>(method: string, path: string, query: Record<string, string>, body?: unknown) {
    const token = await tokens.token();
    const res = await http(`${GOOGLE_CALENDAR_URL}${path}?${new URLSearchParams(query)}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    if (res.status === 404 || res.status === 410) return null;
    if (res.status === 401) tokens.forget(token);
    if (!res.ok) throw new Error(`Google Calendar answered ${res.status}`);
    return (text ? JSON.parse(text) : {}) as T;
  }
  const one = (eventId: string) => `/${encodeURIComponent(eventId)}`;

  return {
    address,
    async list(from, until) {
      const events: CalendarEvent[] = [];
      let pageToken = "";
      // ponytail: one full read each time; past about 25,000 dates in the window, read only what changed (`updatedMin`).
      for (let page = 0; page < PAGES; page++) {
        const got = await call<{ items?: CalendarEvent[]; nextPageToken?: string }>("GET", "", {
          singleEvents: "true",
          orderBy: "startTime",
          timeMin: from.toISOString(),
          timeMax: until.toISOString(),
          maxResults: String(PAGE),
          fields: `nextPageToken,items(${EVENT_FIELDS})`,
          ...(pageToken ? { pageToken } : {}),
        });
        if (!got) throw new Error("Google Calendar has no such calendar");
        events.push(...(got.items ?? []));
        pageToken = got.nextPageToken ?? "";
        if (!pageToken) return { events, until };
      }
      const last = events.flatMap((e) => e.start?.dateTime ?? []).at(-1);
      return { events, until: last ? new Date(last) : from };
    },
    async get(eventId) {
      const event = await call<CalendarEvent>("GET", one(eventId), { fields: EVENT_FIELDS });
      return event && event.status !== "cancelled" ? event : null;
    },
    async respond(eventId, responseStatus) {
      // `attendeesOmitted`: only its own answer changes, whoever else is on the event.
      const body = { attendeesOmitted: true, attendees: [{ email: address, responseStatus }] };
      await call("PATCH", one(eventId), { sendUpdates: "none" }, body);
    },
  };
}
