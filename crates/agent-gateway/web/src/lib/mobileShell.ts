/**
 * The apps in crates/agent-mobile show this WebUI in a native web view and tag
 * the user agent:
 *   - the iOS app is a client for a remote Gateway and intercepts the URL below
 *     to bring up its own Gateway address form;
 *   - the Android app runs the Gateway and K-brain itself and signs the page in.
 */
const CHANGE_GATEWAY_URL = "liveagent://change-gateway";

function userAgentHas(product: RegExp): boolean {
  return typeof navigator !== "undefined" && product.test(navigator.userAgent);
}

export function isMobileShell(): boolean {
  return userAgentHas(/\bLiveAgentMobile\//);
}

/** Signing out would lock the user out: only the app knows the token. */
export function isStandaloneApp(): boolean {
  return userAgentHas(/\bLiveAgentStandalone\//);
}

export function requestGatewayChange(): void {
  window.location.assign(CHANGE_GATEWAY_URL);
}
