// Injected at document start into the top-level Gateway WebUI page by both
// mobile apps (Android WebView, iOS WKWebView). It covers the two things a
// bare WebView does not do for the page:
//   1. blob:/data: downloads (`<a download>`), handed to the native save UI;
//   2. system bar colours that follow the WebUI theme.
// Plain ES2020, no build step: the file ships verbatim inside both apps.
(() => {
  "use strict";
  if (window.top !== window || window.__liveagentMobileBridge) return;
  Object.defineProperty(window, "__liveagentMobileBridge", { value: true });

  // The payload crosses into native code as one base64 string, so keep it bounded.
  const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

  function post(message) {
    const text = JSON.stringify(message);
    const ios = window.webkit?.messageHandlers?.liveagentMobile;
    if (ios) ios.postMessage(text);
    else window.LiveAgentMobile?.postMessage(text);
  }

  // The WebUI revokes object URLs right after clicking the anchor, so the URL
  // can be dead by the time anything asynchronous reads it. Remember the Blob
  // itself for exactly as long as its URL is alive.
  const blobs = new Map();
  const createObjectURL = URL.createObjectURL.bind(URL);
  const revokeObjectURL = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (source) => {
    const url = createObjectURL(source);
    if (source instanceof Blob) blobs.set(url, source);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(String(url));
    revokeObjectURL(url);
  };

  async function sendDownload(name, blob) {
    if (blob.size > MAX_DOWNLOAD_BYTES) {
      post({ type: "download-failed", reason: "too-large" });
      return;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    post({
      type: "download",
      name,
      mime: blob.type || "application/octet-stream",
      data: dataUrl.slice(dataUrl.indexOf(",") + 1),
    });
  }

  window.addEventListener(
    "click",
    (event) => {
      const anchor = event
        .composedPath()
        .find((node) => node instanceof HTMLAnchorElement && node.hasAttribute("download"));
      if (!anchor || !/^(blob|data):/i.test(anchor.href)) return;
      event.preventDefault();
      const name = anchor.download || "download";
      const blob = blobs.get(anchor.href);
      const source = blob
        ? Promise.resolve(blob)
        : fetch(anchor.href).then((response) => response.blob());
      source
        .then((value) => sendDownload(name, value))
        .catch(() => post({ type: "download-failed", reason: "read" }));
    },
    true,
  );

  // Resolve any CSS colour syntax to sRGB bytes by painting it.
  function toRgb(color) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return a === 255 ? [r, g, b] : null;
  }

  let lastColor = "";
  function reportTheme() {
    const shell = document.querySelector(".gateway-shell, main");
    for (const element of [shell, document.body, document.documentElement]) {
      const rgb = element && toRgb(getComputedStyle(element).backgroundColor);
      if (!rgb) continue;
      const color = `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
      if (color === lastColor) return;
      lastColor = color;
      const luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
      post({ type: "theme", color, dark: luminance < 0.5 });
      return;
    }
  }

  let pending = 0;
  function scheduleTheme() {
    clearTimeout(pending);
    pending = setTimeout(reportTheme, 50);
  }

  function watchTheme() {
    new MutationObserver(scheduleTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    // The login page and the chat shell paint different backgrounds; both are
    // mounted directly under the React root.
    const root = document.getElementById("root");
    if (root) new MutationObserver(scheduleTheme).observe(root, { childList: true });
    scheduleTheme();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watchTheme, { once: true });
  } else {
    watchTheme();
  }
  window.addEventListener("load", scheduleTheme, { once: true });
})();
