import { requireOptionalNativeModule } from "expo";
import { openBrowserAsync, WebBrowserPresentationStyle } from "expo-web-browser";
import { Linking } from "react-native";
import { serverUrl } from "@/lib/server";
import { openLinkIn } from "./logic";

/** modules/open-in-app: opens a link in the app installed for it. A build without it opens every link in the sheet. */
interface OpenInAppNative {
  open(href: string): Promise<boolean>;
}

const native = requireOptionalNativeModule<OpenInAppNative>("OpenInApp");

/**
 * A page of another site: in the app installed for it when there is one (a GitHub link in GitHub), since the in-app
 * browser never hands a link to an app; else in the system's in-app browser as a sheet over the conversation (iOS:
 * Safari's view in a page sheet, pulled down or its X to leave, the app still behind it; Android: a custom tab), so a
 * link never takes the person out of the app; the system's own browser only when that can't open.
 */
export function openLink(href: string) {
  void openLinkIn(href, serverUrl(), {
    inApp: native ? (url) => native.open(url) : null,
    sheet: (url) =>
      openBrowserAsync(url, {
        presentationStyle: WebBrowserPresentationStyle.PAGE_SHEET,
        dismissButtonStyle: "close",
      }),
    system: (url) => Linking.openURL(url),
  });
}
