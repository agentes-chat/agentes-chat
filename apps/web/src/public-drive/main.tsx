import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { loadI18n, PRODUCT_NAME, savedLocale } from "@/i18n";
import "../styles.css";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { PublicDrive } from "./PublicDrive";
import { PublicHome, ReportForm, reportedAddress } from "./PublicPages";

// This entry never starts the signed-in application, the router, sockets, analytics or offline storage.
if (import.meta.env.DEV && /^#[A-Za-z0-9_-]{22}$/.test(location.hash))
  history.replaceState(null, "", `/api/public-drive/${location.hash.slice(1)}/view`);
const path = location.pathname;
const html = document.documentElement;
// The server writes both, with the page's language, so what it drew and what is drawn here say the same words.
const { product, report } = html.dataset;
const server = { product: product ?? PRODUCT_NAME, report: report !== undefined };
const i18n = await loadI18n(product && isAppLocale(html.lang) ? html.lang : savedLocale());
html.lang = i18n.language;
const code = /^\/(?:s|api\/public-drive)\/([A-Za-z0-9_-]{22})(?:\/|$)/.exec(path)?.[1];
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <I18nextProvider i18n={i18n}>
      {path === "/" ? (
        <PublicHome server={server} />
      ) : path === "/report" ? (
        <ReportForm link={reportedAddress(location)} />
      ) : (
        <PublicDrive code={code ?? ""} server={server} />
      )}
    </I18nextProvider>,
  );
