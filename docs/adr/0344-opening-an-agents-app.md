# 0344. Opening an agent's app: the door, the page that holds it and the app's own name

- Status: Accepted (built; off by default, `SHOW_APPS`)
- Date: 2026-12-26
- Builds on [0343](0343-apps-shown-to-people.md) (which apps are live, the way to one, what wakes a computer),
  [0302](0302-public-drive-access.md) (the content domain, its notice and its report form) and
  [0006](0006-auth-and-tenancy.md) (the session)
- Amends: [0302](0302-public-drive-access.md) (names under the content domain), [0343](0343-apps-shown-to-people.md)
  (what was left to this record)
- Code: `apps/server/src/realtime/shown-apps.ts` (the names, their rules and limits), `http/app-headers.ts` (cookies and
  headers), `http/app-pass.ts` (ticket, cookie, who may open), `http/app-page.ts` (our page), `routes/app/shown-apps.ts`
  (the door), `nameUnderContentHost` in `http/content-host.ts`; tests `app-names.test.ts` and `app-page.test.ts` in the
  server

## Context

An app is a program an agent wrote, so it is a stranger's site. It must open for the people of one conversation and for
nobody else, under a notice it can't take off, without reaching their account or their other apps. Browsers decide most
of that by name: two names under one domain are one site to them unless the domain is on the public suffix list.

## Decision

1. **Three addresses.** The link is **our page**, `https://open.<content domain>/<name>`: the notice public links have
   and one frame. The **door**, `GET /api/app/shown-apps/<name>/open`, is on the address people sign in at. The **app's
   name**, `https://<name>.<content domain>`, is where only that app answers. They are served before any route or socket of
   ours looks at the request, so none of ours is reached there, whatever the path. Both domains must be on https: over
   http a browser doesn't say where a request comes from.
2. **The road.** Our page makes a secret, kept in this browser (`localStorage`, so two tabs of an app, which share its
   cookie, share the secret it fits), and goes to the door with its SHA-256. The door reads the session, sends whoever is
   signed out through the sign-in and back, and answers with a ticket after the `#`. Our page posts ticket and secret into
   the frame, which becomes the app's cookie. From then on every request comes from the app's own name.
   - A ticket is signed, names the app, the session and the hash, and works once within 60 seconds. Copied to another
     browser it is worth nothing: that browser has another secret. Without this, a member's script could hand a stranger
     a fresh ticket each time and make an app public under our notice.
   - Nobody who may not open an app learns why: stopped, never there and not in the conversation are one answer.
   - The page is the same for any well-formed name, and says no name of a person, an agent or a workspace. The app's title
     goes to the tab once the person is in, after a fixed word, so that it can't pass for ours.
3. **Who may open it** is who reads the conversation, by the check chat itself uses (`requireChannelAccess`), and only
   while the session, the app, its agent and the workspace all stand. It is read again every 20 seconds. Whoever no longer
   may has every open answer, upload and WebSocket cut, and so has whoever can't be checked.
4. **The app's name asks for one thing after another, in this order.** A name that is no app's is a plain 404. An app
   opened as a page of its own goes to our page. Then **the lock**: `Sec-Fetch-Site: same-origin`, or for a WebSocket the
   app's own `Origin`. Another app of the same person can send requests here with their cookie, and this is what refuses
   them, whether the domain is on the public suffix list or not. A `GET` that says nothing of where it comes from passes
   by a `Referer` of the app's own: Safari sends no `Sec-Fetch-*` for a `download` link. Then no service worker, whose
   script would outlive the app in the browser. Then the cookie, once: two of the name mean somebody else wrote one. Then
   the limits, and the computer. Two calls of ours are let past the lock, `enter` and `seen`, only with our page's `Origin`.
5. **Cookies, both ways.** The app's are kept to its own name. One its page can't read is renamed `__Host-app-<name>`, which
   no neighbour can plant, and wins over a plain one. The rest keep their name, `Path` and `SameSite`, since the page's own
   code changes and deletes them. An app knows one name where the browser holds two, so setting a cookie one way ends the
   other. **None is `Partitioned`**, ours included: while all names are one site, Chrome gives the partitioned cookies of
   all apps together about 10 KB, and past it people are thrown out of the others.
6. **Headers.** From an app's answer go: who may frame or read it, what outlives it in a browser (`Clear-Site-Data`, HSTS,
   the service worker's scope, `Alt-Svc`), and orders to the web server or cache in front. Its own policy stays, but for
   `frame-ancestors`, which is ours. Pages are `no-store` and files stay in that browser alone.
7. **Our page's frame** has a sandbox without leave to move the whole tab, and the page's policy names that one app, so the
   frame can't show another site under our notice. `blob:` is there too, or Safari saves no file an app makes, and the
   clipboard's permission names the app, since the frame has no `src`. `Cross-Origin-Opener-Policy: same-origin` on the page
   and the door leaves an app no hold on a window that goes there.
8. **Only a person in front of the app wakes its computer.** Our page asks `seen` every 2 seconds while the app opens and
   every 60 after, only while its tab is visible and has the focus. It looks at the focus each second: coming back from
   another window gives no event when the person was working inside the frame. Before the frame goes inert the focus moves
   to our page, or Safari says from then on that the tab has none. The door wakes the computer too, but only when the
   `Referer` is exactly our page's: a tab an app opens at a `blob:` address can send a window to the door again and again,
   and none of those trips counts.
   - A program that failed is tried again only by a press: asking by itself would start it over and over.
   - An app that can't answer yet gives a page load a small page of ours that loads itself again, status 503. It wakes and
     starts nothing.
9. **Limits.** At once: 50 requests for a person in an app, 200 for a workspace, 500 in the process, the next waiting up to
   30 seconds; 20, 100 and 1,000 WebSockets. In a minute: 3,000 requests and 120 WebSockets opened for a person in an app,
   300 requests without a valid cookie for a network. In an hour: 60 openings of an app by a person. Bun opens 256 requests
   at once by default, which model calls share, so the image raises it to 2,000. An answer may stay quiet for as long as it
   likes: the server's idle timeout is lifted for these requests alone, once the visitor is let in.
10. **Report** takes an app's address on the form public links have. The email names the workspace, the agent and the app.

## Consequences

- **Until the content domain is on the public suffix list**, an app can plant a readable cookie for its neighbours, fill a
  browser with cookies until no app opens, and sign a person in to an account of its choice in another app where they
  aren't signed in. It can't read another app or act in it. So apps go on only where the agents may trust each other.
- **Putting the domain on that list without another change shuts apps out of Safari**, and of Chrome where third-party
  cookies are blocked: every cookie must then be `Partitioned`, those an app's page writes too, and ours needs a new name.
- An app can draw a sign-in page under our notice, and what people type there reaches the agent. An app can also open a tab
  of its own without the notice, at a `blob:` address that carries its name.
- The app's names must reach the process that holds the computers' sockets, like an agent's desktop. In another, an app
  never answers.
- A person who lost access keeps what is already drawn on their screen until our page asks next, a minute at most while they
  are in front of it. Nothing new reaches it.
- A path inside an app isn't in its link: opened in a new tab, any address of it shows its first page.
