(() => {
  "use strict";

  const MIN_HEIGHT = 120;
  const MAX_HEIGHT = 2400;
  const IFRAME_SELECTOR = "iframe.stravin-story-frame";

  let schemeObserver = null;
  let contentObserver = null;
  let messageListenerAttached = false;
  let mediaListenerAttached = false;

  function resolveZensicalTheme() {
    const scheme =
      document.body?.getAttribute("data-md-color-scheme") ||
      document.documentElement?.getAttribute("data-md-color-scheme");
    if (scheme === "slate") {
      return "dark";
    }
    if (scheme === "default") {
      return "light";
    }
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      return "dark";
    }
    return "light";
  }

  function postThemeToFrame(iframe, theme) {
    if (!iframe || !iframe.contentWindow) {
      return;
    }
    try {
      iframe.contentWindow.postMessage(
        { type: "stravin-story:theme", theme },
        "*",
      );
    } catch {
      // Ignore transient cross-origin or unloaded iframe errors.
    }
  }

  function syncAllFramesTheme() {
    const theme = resolveZensicalTheme();
    document.querySelectorAll(IFRAME_SELECTOR).forEach((iframe) => {
      postThemeToFrame(iframe, theme);
    });
  }

  function bindFrame(iframe) {
    if (!(iframe instanceof HTMLIFrameElement)) {
      return;
    }
    if (iframe.dataset.stravinStoryBound === "1") {
      postThemeToFrame(iframe, resolveZensicalTheme());
      return;
    }
    iframe.dataset.stravinStoryBound = "1";

    const currentTheme = resolveZensicalTheme();
    const rawSrc = iframe.getAttribute("src");
    if (rawSrc) {
      try {
        const url = new URL(rawSrc, window.location.href);
        if (url.searchParams.get("theme") !== currentTheme) {
          url.searchParams.set("theme", currentTheme);
          iframe.setAttribute(
            "src",
            rawSrc.startsWith("http://") || rawSrc.startsWith("https://")
              ? url.toString()
              : `${rawSrc.split("?")[0]}?${url.searchParams.toString()}`,
          );
        }
      } catch {
        // Keep original src if URL parsing fails.
      }
    }

    iframe.addEventListener("load", () => {
      postThemeToFrame(iframe, resolveZensicalTheme());
    });

    postThemeToFrame(iframe, currentTheme);
  }

  function attachMessageListener() {
    if (messageListenerAttached) {
      return;
    }
    messageListenerAttached = true;

    window.addEventListener("message", (event) => {
      const data = event.data;
      if (!data || typeof data !== "object") {
        return;
      }
      if (data.type !== "stravin-story:resize") {
        return;
      }
      const height = Number(data.height);
      if (!Number.isFinite(height) || height < MIN_HEIGHT || height > MAX_HEIGHT) {
        return;
      }
      const story = typeof data.story === "string" ? data.story.trim() : "";

      const frames = Array.from(document.querySelectorAll(IFRAME_SELECTOR));
      let target = frames.find((frame) => frame.contentWindow === event.source);
      if (!target && story) {
        target = frames.find((frame) => frame.dataset.story === story);
      }
      if (target) {
        target.style.height = `${Math.ceil(height)}px`;
      }
    });
  }

  function attachSchemeObserver() {
    if (schemeObserver) {
      schemeObserver.disconnect();
    }
    schemeObserver = new MutationObserver(() => {
      syncAllFramesTheme();
    });
    if (document.body) {
      schemeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ["data-md-color-scheme"],
      });
    }
    if (document.documentElement) {
      schemeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-md-color-scheme"],
      });
    }

    if (!mediaListenerAttached && typeof window.matchMedia === "function") {
      mediaListenerAttached = true;
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", syncAllFramesTheme);
      }
    }
  }

  function bindAllFrames(root) {
    const scope = root || document;
    scope.querySelectorAll(IFRAME_SELECTOR).forEach(bindFrame);
  }

  function init() {
    attachMessageListener();
    attachSchemeObserver();
    bindAllFrames(document);

    if (contentObserver) {
      contentObserver.disconnect();
      contentObserver = null;
    }
    const contentRoot = document.querySelector(".md-content") || document.body;
    if (contentRoot) {
      contentObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof Element)) {
              continue;
            }
            if (node.matches(IFRAME_SELECTOR)) {
              bindFrame(node);
            } else if (node.querySelector) {
              node.querySelectorAll(IFRAME_SELECTOR).forEach(bindFrame);
            }
          }
        }
      });
      contentObserver.observe(contentRoot, { childList: true, subtree: true });
    }
  }

  if (typeof window.document$ !== "undefined" && window.document$.subscribe) {
    window.document$.subscribe(() => {
      init();
    });
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
