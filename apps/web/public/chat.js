/*
 * Relay website chat: the button on a business's website. Small on purpose, no libraries, and nothing it
 * draws can touch the page or be touched by the page's styles (it lives in a shadow root). The chat itself
 * is a page of ours in a frame, loaded when it's first opened, or after the page is ready for a visitor
 * who already has a chat, so an answer shows as a number on the button.
 *
 *   <script src="https://app.relay.operium.pro/chat.js" data-chat="web_…" async></script>
 *
 * The page can open and close it with RelayChat.open() and RelayChat.close().
 */
(function () {
  "use strict";
  var script = document.currentScript || document.querySelector("script[data-chat][src*='/chat.js']");
  var key = script && script.getAttribute("data-chat");
  if (!key || window.RelayChat) return;
  var home = new URL(script.src, location.href).origin;
  var store = "relay-chat:" + key;

  /** What this browser remembers: the visitor's pass, whether they have a chat, and what they've seen. */
  function saved() {
    try {
      return JSON.parse(localStorage.getItem(store) || "null") || {};
    } catch (_) {
      return memory;
    }
  }
  var memory = {};
  function save(changes) {
    memory = Object.assign({}, saved(), changes);
    try {
      localStorage.setItem(store, JSON.stringify(memory));
    } catch (_) {
      // Storage is off: the chat lasts as long as the page.
    }
  }

  var ui = null;
  var wanted = null;
  window.RelayChat = {
    open: function () {
      ui ? ui.show(true) : (wanted = true);
    },
    close: function () {
      ui ? ui.show(false) : (wanted = false);
    },
  };

  fetch(home + "/api/webchat/config/" + encodeURIComponent(key), { credentials: "omit" })
    .then(function (r) {
      return r.ok ? r.json() : null;
    })
    .then(function (config) {
      if (!config) return;
      if (config.on) return ready(config);
      if (config.reason === "website_not_allowed")
        console.warn(
          "Relay chat: add " + location.hostname + " to this chat's websites in Relay (Settings, Channels).",
        );
    })
    .catch(function () {
      // The page goes on without a chat.
    });

  function ready(config) {
    if (document.body) return start(config);
    document.addEventListener("DOMContentLoaded", function () {
      start(config);
    });
  }

  function start(config) {
    // The address the chat page is on now (this script may come from an older one that forwards here).
    var app = new URL(config.app).origin;
    var left = config.side === "left";
    var colour = /^#[0-9a-f]{6}$/i.test(config.colour) ? config.colour : "#6941c6";
    var host = document.createElement("div");
    host.setAttribute("data-relay-chat", "");
    // Over the page, and out of its layout. "all" keeps the page's own div rules away.
    host.style.cssText = "all:initial;position:fixed;z-index:2147483000;bottom:0;" + (left ? "left:0" : "right:0");
    var root = host.attachShadow({ mode: "closed" });
    var side = left ? "left" : "right";
    var style = document.createElement("style");
    style.textContent =
      ":host{color-scheme:light}*{box-sizing:border-box}" +
      ".b{position:fixed;bottom:max(20px,env(safe-area-inset-bottom));" + side + ":20px;width:56px;height:56px;border:0;border-radius:50%;" +
      "padding:0;margin:0;cursor:pointer;display:grid;place-items:center;background:" + colour + ";color:" + textOn(colour) + ";" +
      "box-shadow:0 6px 20px rgba(16,15,15,.22),0 1px 3px rgba(16,15,15,.18);transition:transform .16s ease;-webkit-tap-highlight-color:transparent}" +
      ".b:hover{transform:scale(1.05)}.b:active{transform:scale(.97)}" +
      ".b:focus-visible{outline:3px solid " + colour + ";outline-offset:3px}" +
      ".b svg{width:26px;height:26px;display:block}.b .x{display:none}.open .b .x{display:block}.open .b .c{display:none}" +
      ".n{position:absolute;top:-3px;right:-3px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#d92d20;color:#fff;" +
      "font:600 12px/20px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff}.n[hidden]{display:none}" +
      ".w{position:fixed;bottom:calc(max(20px,env(safe-area-inset-bottom)) + 70px);" + side + ":20px;width:384px;max-width:calc(100vw - 40px);" +
      "height:min(640px,calc(100vh - 120px));border-radius:16px;overflow:hidden;background:#fff;visibility:hidden;opacity:0;" +
      "transform:translateY(10px);transition:opacity .16s ease,transform .16s ease,visibility 0s .16s;" +
      "box-shadow:0 16px 48px rgba(16,15,15,.2),0 0 0 1px rgba(16,15,15,.06)}" +
      ".open .w{visibility:visible;opacity:1;transform:none;transition:opacity .16s ease,transform .16s ease}" +
      ".w iframe{display:block;width:100%;height:100%;border:0;background:#fff}" +
      "@media(max-width:480px){.w{inset:0;width:100%;max-width:none;height:100%;height:100dvh;border-radius:0}.open .b{display:none}}" +
      "@media(prefers-reduced-motion:reduce){.b,.w{transition:none!important}}";
    var box = document.createElement("div");
    box.innerHTML =
      '<div class="w" role="dialog"></div>' +
      '<button class="b" type="button" aria-expanded="false">' +
      '<svg class="c" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.7A8.4 8.4 0 1 1 21 11.5z"/></svg>' +
      '<svg class="x" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' +
      '<span class="n" hidden></span></button>';
    root.append(style, box);
    var panel = box.querySelector(".w");
    var button = box.querySelector(".b");
    var badge = box.querySelector(".n");
    var title = "Chat with " + config.name;
    panel.setAttribute("aria-label", title);

    var frame = null;
    var talking = false;
    var open = false;
    var unread = 0;
    var before = null;

    function tell(message) {
      if (frame && talking) frame.contentWindow.postMessage(Object.assign({ relayChat: 1 }, message), app);
    }
    var here = function () {
      return { url: location.href, title: document.title };
    };

    function load() {
      if (frame) return;
      frame = document.createElement("iframe");
      frame.title = title;
      frame.src = app + "/chat#" + key;
      frame.allow = "clipboard-write";
      panel.append(frame);
    }

    function show(next) {
      if (next === open) return;
      open = next;
      if (open) {
        load();
        before = document.activeElement;
      }
      box.className = open ? "open" : "";
      label();
      tell({ type: "shown", shown: open, page: here() });
      // On a phone the chat covers the page, so the page behind it stays still.
      if (matchMedia("(max-width:480px)").matches || !open)
        document.documentElement.style.overflow = open ? "hidden" : "";
      if (open) setTimeout(() => frame && frame.focus(), 60);
      else if (before && before.focus) before.focus({ preventScroll: true });
    }

    function label() {
      button.setAttribute("aria-expanded", String(open));
      button.setAttribute(
        "aria-label",
        open ? "Close the chat" : title + (unread ? ", " + unread + " new" : ""),
      );
      badge.hidden = open || !unread;
      badge.textContent = unread > 9 ? "9+" : String(unread);
    }

    window.addEventListener("message", function (e) {
      var m = e.data;
      if (!frame || e.source !== frame.contentWindow || e.origin !== app || !m || m.relayChat !== 1) return;
      if (m.type === "ready") {
        talking = true;
        var s = saved();
        tell({ type: "start", token: s.token || null, seen: s.seen || null, shown: open, page: here() });
      } else if (m.type === "save") {
        var changes = {};
        if (typeof m.token === "string") changes.token = m.token;
        if (typeof m.seen === "string") changes.seen = m.seen;
        if (m.started === true) changes.started = true;
        save(changes);
      } else if (m.type === "unread") {
        unread = Number(m.count) || 0;
        label();
      } else if (m.type === "close") {
        show(false);
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && open) show(false);
    });
    button.addEventListener("click", function () {
      show(!open);
    });
    // The chat page is on its way before they click.
    button.addEventListener("pointerenter", load, { once: true });

    label();
    document.body.append(host);
    ui = { show: show };
    if (wanted) show(true);
    else if (saved().started) {
      var later = window.requestIdleCallback || function (f) { return setTimeout(f, 1500); };
      document.readyState === "complete" ? later(load) : window.addEventListener("load", function () { later(load); });
    }
  }

  /** White or black, whichever reads better on the colour. */
  function textOn(c) {
    var part = function (at) {
      var v = parseInt(c.slice(at, at + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    var l = 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
    return 1.05 / (l + 0.05) >= (l + 0.05) / 0.0545 ? "#fff" : "#100f0f";
  }
})();
