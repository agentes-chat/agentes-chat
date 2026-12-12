import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { loadI18n, savedLocale } from "@/i18n";
import "../styles.css";
import { PublicDrive } from "./PublicDrive";

// This entry never starts the signed-in application, the router, sockets, analytics or offline storage.
if (import.meta.env.DEV && /^#[A-Za-z0-9_-]{22}$/.test(location.hash))
  history.replaceState(null, "", `/s/${location.hash.slice(1)}`);
const i18n = await loadI18n(savedLocale());
document.documentElement.lang = i18n.language;
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <I18nextProvider i18n={i18n}>
      <PublicDrive code={/^\/s\/([A-Za-z0-9_-]{22})$/.exec(location.pathname)?.[1] ?? ""} />
    </I18nextProvider>,
  );
