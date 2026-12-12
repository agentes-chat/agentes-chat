# agentes.chat for Chromium

Connect the browser profile you use every day as a personal device. Ask an agent for help in your direct
conversation in agentes.chat. The extension lets you share a specific tab, see the agent's cursor, review
actions and take control back.

## Install locally

Use a workspace running this version of the app and server. The server applies the database migration on
startup. For a development instance, see [Run it for development](../../CONTRIBUTING.md#run-it-for-development).
The browser needs to reach the app over HTTPS or on this computer via HTTP on `localhost` or `127.0.0.1`.

1. In your desktop browser, open **Settings → Devices → Connect a device → Browser**.
2. Select **Download extension**, extract the ZIP and keep the folder. If you already have the folder,
   skip the download.
3. Open `chrome://extensions` in Chrome or Chromium, `brave://extensions` in Brave or `edge://extensions`
   in Edge. Enable **Developer mode**, select **Load unpacked** and choose the folder containing `manifest.json`.
4. Go back to the app and select **I’ve installed it**. Open **agentes.chat** from the extensions menu.
   Check the workspace and address, choose **Connect** and approve access to the app in the browser prompt.
5. In the app, choose the agents allowed on this device and save. Every agent starts with access off.

The toolbar shortcut is **Ctrl+Shift+Y** (**Command+Shift+Y** on macOS) when the browser has it available.
Pin the icon for quicker access. With no side panel available, the extension tries to open a separate window.

If the extension cannot see the open Devices dialog, select **Use a code** in the app. If you see **Generate
code**, use that instead. Paste the entire entry into the extension. A code lasts five minutes and works
once. Keep it private. You can also pair this way from a different device if the browser can reach the address.

## Share one tab

1. Open the page, invoke the extension there and select the agent if you allowed several. Check the site
   and choose **Share this tab**.
2. Select **Ask in the app**. In your direct conversation, describe the task and mention your shared tab.
3. Use **View tab** to inspect the target when the request appears over another tab. Review the exact
   value or destination before granting a single action. For screenshots, bring the tab forward, approve
   capture, then review the image before sending. Select the preview to zoom in.
4. **Stop sharing** releases this tab. **Take over** on the page or **Pause** in the panel stops all
   sharing and cancels pending decisions. After resuming, share the tabs again.

Use **Settings → Devices** to change the agents, rename the browser or remove it. To update an unpacked
installation, replace the files in the same folder and use **Reload** on the extensions page.

## What gets shared

- Only the owner can grant access. The workspace must allow that person to connect devices. The agent
  needs access to `personal_browser` through its browser scope or a specific grant. Its site rules still apply.
  A group conversation or another workspace member cannot use the owner's browser.
- A shared tab allows reading page text and available controls, and scrolling. The agent can list its own
  shared tabs. Changes, opening a site, navigation, focus, closing a tab and screenshots require approval.
  The browser may also ask for site permission. The extension checks the exact origin, including the port.
- The extension stores a device credential locally. Site sessions stay in the browser. Shared text, tool
  results and approved images can reach the workspace server and its configured model provider.
  Private-field checks are best effort. Keep sensitive pages unshared and handle passwords, verification
  codes, payment details and captchas yourself.
- The extension works on regular web pages in a normal profile. Browser settings, extension stores, the
  connected app and private windows are excluded. Controls in embedded frames, closed shadow trees and
  sites that require a physical input event may need you to take over. See [ADR 0297](../../docs/adr/0297-personal-browser-devices.md).

## Build

Run these from the repository root with the project's Bun version.

```sh
bun install --frozen-lockfile
bun run --cwd apps/browser-extension build
bun run --cwd apps/web build
```

The first build writes `apps/browser-extension/dist/` and `apps/browser-extension/.data/agentes-chat-chromium.zip`.
You can load `dist/` directly. Building the web app afterwards makes the same ZIP available from Devices.
For development, start `bun run dev` after building the extension. A web build without the optional ZIP still
supports pairing an installed copy.

## Run the end-to-end check

Use Linux, a separate X11 display, `xvfb-run`, `xdotool`, `scrot` and a Chromium binary that permits loading
unpacked extensions at startup. Build both packages as above. The test drives the browser's own permission
dialogs with keyboard input, so keep it off your working display.

```sh
bun run --cwd apps/browser-extension typecheck:e2e
CHROME_BIN=/path/to/chrome LANG=pt_BR.UTF-8 LANGUAGE=pt_BR:pt \
  EXTENSION_SHOTS=/tmp/agentes-browser-shots \
  xvfb-run -a -s '-screen 0 1440x970x24 -nolisten tcp' bun run --cwd apps/browser-extension e2e
```

The test unpacks the local ZIP into a temporary folder, loads it on launch and checks the download from the
real Devices dialog against the same bytes. It runs the app, server, a local test site and PGlite with a
deterministic model. The model uses the live tab handles and control references returned through the tool
gateway. No API key is required. Set `EXTENSION_DARK=1` for dark mode, `EXTENSION_MANUAL=1` for the code path
or `EXTENSION_TEST_PORT` to change the default loopback port of 49783. Omit `EXTENSION_SHOTS` to skip captures.
Manual-pairing screenshots can contain a one-time code and should stay private.
