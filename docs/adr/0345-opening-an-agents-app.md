# 0345. Opening an agent's app: the door, the page that holds it and the app's own name

- Status: Accepted (built; off by default, `SHOW_APPS`)
- Date: 2026-12-26
- Builds on [0344](0344-apps-shown-to-people.md) (which apps are live, the way to one, what wakes a computer),
  [0302](0302-public-drive-access.md) (the content domain, its notice and its report form) and
  [0006](0006-auth-and-tenancy.md) (the session)
- Amends: [0302](0302-public-drive-access.md) (names under the content domain), [0344](0344-apps-shown-to-people.md)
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
   name**, `https://<name>.<content domain>`, is where only that app answers. They are served before any route or socket
   of ours looks at the request, so none of ours is reached there, whatever the path. Both domains must be on https:
   over http a browser doesn't say where a request comes from.
2. **The road.** Our page makes a secret, kept in this browser (`localStorage`, so two tabs of an app, which share its
   cookie, share the secret it fits), and goes to the door with its SHA-256. The door reads the session, sends whoever
   is signed out through the sign-in and back, and answers with a ticket after the `#`. Our page posts ticket and secret
   into the frame, which becomes the app's cookie. From then on every request comes from the app's own name.
   - Our page asks nothing of the app's name before the frame's first answer came: asked earlier, on a slow connection it
     would find that this browser wasn't let in. Whatever stands after the `#` that is no ticket is a link's own.
   - A ticket is signed, names the app, the session and the hash, and works once within 60 seconds. Copied to another
     browser it is worth nothing: that browser has another secret. Without this, a member's script could hand a stranger
     a fresh ticket each time and make an app public under our notice.
   - A browser may hold several accounts (ADR 0183). Where the one in use may not open the app, the door takes another of
     them that may, and the browser stays on the account it was on.
   - Nobody who may not open an app learns why: stopped, never there and not in the conversation are one answer, with one
     way out, to add another account.
   - The page is the same for any well-formed name, as the app's name is to whoever isn't let in, and says no name of a
     person, an agent or a workspace. The app's title goes to the tab once the person is in, after a fixed word, so that
     it can't pass for ours.
3. **Who may open it** is who reads the conversation, by the check chat itself uses (`requireChannelAccess`), and only
   while the session, the app, its agent and the workspace all stand. It is read again every 20 seconds. Whoever no
   longer may has every open answer, upload and WebSocket cut, and so has whoever can't be checked, and one whose cookie
   ran out, 8 hours after they came in.
4. **The app's name asks for one thing after another, in this order.** An app opened as a page of its own goes to our
   page. Then **the lock**: `Sec-Fetch-Site: same-origin`, or for a WebSocket the app's own `Origin`. Another app of the
   same person can send requests here with their cookie, and this is what refuses them, whether the domain is on the
   public suffix list or not. A `GET` that says nothing of where it comes from passes by a `Referer` of the app's own:
   Safari sends no `Sec-Fetch-*` for a `download` link. Then no service worker, whose script would outlive the app in
   the browser. Then, while the server is overloaded, a 503, as chat's reads and new sockets get. Then the cookie, once,
   in the one spelling the server wrote: two of the name mean somebody else wrote one. Then the limits, and the computer.
   Up to the cookie nothing is read from the database, and nothing is counted: any page can send requests here, and a
   count they used up would shut out everyone behind the same address. Two calls of ours are let past the lock, `enter`
   and `seen`, only with our page's `Origin`.
5. **Cookies, both ways.** The app's are kept to its own name. One its page can't read is renamed `__Host-app-<name>`,
   which no neighbour can plant, and wins over a plain one. The rest keep their name, `Path` and `SameSite`, since the
   page's own code changes and deletes them. What an app kept in a browser goes when our page hears that it ended for this
   person, the door's refusal included, and when somebody else of that browser enters: its storage, its cache and its
   cookies by name. Never `Clear-Site-Data: "cookies"`, which would end those of every app on the site. An app knows one
   name where the browser holds two, so setting a cookie one way ends the other. **None is `Partitioned`**, ours included:
   while all names are one site, Chrome gives the partitioned cookies of all apps together about 10 KB, and past it people
   are thrown out of the others.
6. **Headers.** From an app's answer go: who may frame or read it, what outlives it in a browser (`Clear-Site-Data`,
   HSTS, the service worker's scope, `Alt-Svc`, `NEL`, `Report-To`), and orders to the web server or cache in front. Its
   own policy stays, but for `frame-ancestors`, which is ours. Pages are `no-store`. All the rest is `private, no-cache`,
   or `no-store` where the app says so, whatever its type and whatever the app asked for: a browser opens from its cache,
   in a tab of its own, what the app may have fetched there, and neither the notice, nor the check of who may open it, nor
   its end would be met. Not by a list of types: a browser guesses the type of one it doesn't know. The price is a
   question for each file each time, which an `ETag` answers with no body.
7. **Our page's frame** has a sandbox without leave to move the whole tab, and the page's policy names that one app, so
   the frame can't show another site under our notice. `blob:` is there too, or Safari saves no file an app makes, and
   the clipboard's permission names the app, since the frame has no `src`. Full screen and picture in picture are
   refused: the first hides the notice, the second is a window of the app's own drawing over everything else.
   `Cross-Origin-Opener-Policy: same-origin` on the page and the door leaves an app no hold on a window that goes there.
   When the app ended, or the person is no longer let in, the frame is taken out of the page before the words come. Only
   covered, the app would run on under them, and a dialog of its own would stand over them. So is it wherever our page
   asks no more by itself (a program that failed, a day used up, a browser that keeps no cookie): it wouldn't learn of the
   end. A press goes through the door, and what was typed in the app's page is lost.
8. **Only a person in front of the app wakes its computer.** Our page asks `seen` every 2 seconds while the app opens
   and every 60 after, only while its tab is visible and has the focus. It looks at the focus each second: coming back
   from another window gives no event when the person was working inside the frame. Before the frame goes inert the
   focus moves to our page, or Safari says from then on that the tab has none. The door wakes nothing: a tab an app
   opens at a `blob:` address can send a window there again and again, and in Safari an app can send the whole tab back
   to an earlier page, which may lead to our page and so to the door, with nobody in front.
   - A program that failed is tried again only by a press: asking by itself would start it over and over.
   - An app that can't answer yet gives a page load a small page of ours that loads itself again, status 503. It wakes
     and starts nothing.
   - A form's body can be passed on once, so a form waits for the app, unread, for up to 90 seconds. In vain, it gets a
     page that says why and leads back to the form, where browsers put again what was typed.
   - What the frame loaded while no server answered (a restart, a network gone) is an empty page or the browser's own
     error, and our page can't look into it. When the question it asks at each load got no answer either, it goes
     through the door again. An answer that says it can't tell is an answer: a page a person may have typed in is never
     loaded again.
9. **Limits.** What one person or one app may use leaves room for the others.

   | At once | A person in an app | A person | An app | A workspace | The process |
   |---|---|---|---|---|---|
   | Requests, the next waiting up to 30 seconds | 50 | 80 | 150 | 200 | 500 |
   | WebSockets | 20 | 40 | 80 | 100 | 1,000 |
   | What waits for slow readers of WebSockets | | 32 MB | 64 MB | | 256 MB |
   | WebSocket messages an app has begun to send | | | 64 MB | | 256 MB |

   Those that wait are 100 of a person, 200 of a workspace and 500 in all, and the next is refused at once. In a minute:
   3,000 requests, 120 questions of our page (those that come together share one answer), 30 WebSockets the app opened for
   a person in it and 120 tries of one (a page tries again each second while the app restarts, but a try in vain costs a
   connection too, and what the app answers it), and 300 openings of our page for a network, counted only where a browser
   says a person opens a page. In an hour: 60 openings of an app by a person from
   our page, and as many from elsewhere (the sign-in, or a window another app sends to the door), counted apart. Bun
   opens 256 requests at once by default, which model calls share, so the image raises it to 2,000. An answer may stay
   quiet for as long as it likes: the server's idle timeout is lifted for these requests alone, once the visitor is let
   in, and is back on the connection when the answer ends.
10. **Report** takes an app's address on the form public links have. The email names the workspace, the agent and the
    app, never its title. It stops nothing by itself: the operator ends an app (ADR 0344 §13), and from then on a report
    of it goes to nobody. The visitor is thanked all the same, as for an app that never was, so the form doesn't say
    which apps there are or whether a report was acted on.

## Consequences

- **Until the content domain is on the public suffix list**, an app can plant a readable cookie for its neighbours, fill
  a browser with cookies until no app opens, and sign a person in to an account of its choice in another app where they
  aren't signed in. It can't read another app or act in it. So apps go on only where the agents may trust each other.
- **Putting the domain on that list without another change shuts apps out of Safari**, and of Chrome where third-party
  cookies are blocked: every cookie must then be `Partitioned`, those an app's page writes too, and ours needs a new
  name.
- An app can draw a sign-in page under our notice, and what people type there reaches the agent: the notice says not to
  type passwords there. An app can also open a tab of its own without the notice, at a `blob:` address that carries its
  name, and in Safari send the tab it is in back to an earlier page.
- Such a tab isn't our page's to close: it stays when the app ends, though nothing it asks of the app's name is answered.
  It may also ask the person for the camera, the microphone or where they are, which the frame may not. There is no
  answer to this yet, and there must be one before apps open to people who aren't signed in.
- A tab in the background learns that its app ended when the person comes back to it. Until then the app's page runs. So
  it does under our "Opening", while no answer of ours reaches our page: a network gone, or an app whose cookies are more
  than a request may hold.
- A cookie an app's page can read, set with a deeper `Path` than `/`, stays when the app ends or somebody else enters: a
  browser sends it to that path alone, so no answer of ours knows what to end.
- Two people who share a browser after the cookie ran out, 8 hours, still share what the app kept there. An app with a
  sign-in of its own needs a sign-out.
- Our server tells an app nothing of who is looking or from where, but its page runs in their browser and can ask any
  site, which then sees their address.
- The app's names must reach the process that holds the computers' sockets, like an agent's desktop. In another, an app
  never answers.
- A person who lost access keeps what is already drawn on their screen until our page asks next, a minute at most while
  they are in front of it. Nothing new reaches it.
- A path inside an app isn't in its link: opened in a new tab, any address of it shows its first page.
