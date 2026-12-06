"use strict";

/*
 * Shared UI kit, loaded before each page script as `window.TT`.
 *
 * - TT.icon(name)        → inline SVG string (Lucide-style 24px stroke icons)
 * - TT.hydrateIcons(el)  → replaces <i data-icon="name"> placeholders inside el
 * - TT.toast(message)    → short, polite status message
 * - TT.escape(value)     → HTML-escapes a value before it goes into a template
 * - TT.reveal(el)        → scroll-reveal for .reveal elements
 * - TT.countUp(el, n)    → animates a number from 0 to n
 * - TT.segmented(el)     → wires a .segmented control with a sliding thumb
 *
 * The top bar is rendered into <header data-topbar data-active="…"> so every page shares one nav.
 */
(() => {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const ICONS = {
    "arrow-right": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    "arrow-up-right": '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
    "chevron-left": '<path d="m15 18-6-6 6-6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    "shield-check": '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    "shield-alert": '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
    "eye-off": '<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/>',
    package: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    "map-pin": '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5Z"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
    dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .71-1.53l7-6a2 2 0 0 1 2.58 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
    "image-off": '<path d="m2 2 20 20"/><path d="M10.41 10.41a2 2 0 1 1-2.83-2.83"/><path d="M13.5 13.5 6 21"/><path d="M18 12l3 3"/><path d="M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.05-.22 1.41-.59"/><path d="M21 15V5a2 2 0 0 0-2-2H9"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    "message-circle": '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    "search-x": '<path d="m13.5 8.5-5 5"/><path d="m8.5 8.5 5 5"/><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    "log-in": '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/>',
  };

  const icon = (name, className = "") => {
    const body = ICONS[name];
    if (body === undefined) throw new Error(`Unknown icon: ${name}`);
    return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  };

  const hydrateIcons = (root = document) => {
    root.querySelectorAll("i[data-icon]").forEach((placeholder) => {
      placeholder.outerHTML = icon(placeholder.dataset.icon, placeholder.className);
    });
  };

  const brandMark = (size = 30) => `<svg class="brand-mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs><linearGradient id="tt-g-${size}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ff5b5"/><stop offset="1" stop-color="#2fae62"/></linearGradient></defs>
      <rect width="32" height="32" rx="10" fill="url(#tt-g-${size})"/>
      <path d="M8 23c2.5-6 6-6.5 8.5-4S22 16 22.5 10" fill="none" stroke="#03140a" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="2.4 3.6"/>
      <circle cx="22.5" cy="10" r="3.2" fill="#03140a"/>
    </svg>`;

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

  const NAV = [
    { id: "home", href: "/", label: "Home", icon: "home" },
    { id: "passenger", href: "/passenger/", label: "Passenger", icon: "user" },
    { id: "driver", href: "/driver/", label: "Driver", icon: "car" },
    { id: "ride", href: "/ride/", label: "Ride demo", icon: "play" },
    { id: "claim", href: "/claim/", label: "Claim chat", icon: "message-circle" },
    { id: "results", href: "/results/", label: "Results", icon: "dashboard" },
    { id: "operations", href: "/operations/", label: "Operations", icon: "shield-check" },
  ];

  const renderTopbar = () => {
    const host = document.querySelector("[data-topbar]");
    if (host === null) return;
    const active = host.dataset.active;
    host.classList.add("topbar");
    host.innerHTML = `<div class="container topbar-inner">
        <a class="brand" href="/" aria-label="TripTrace AI home">${brandMark()}<span>TripTrace</span> <span class="brand-ai">AI</span></a>
        <nav class="nav" aria-label="Main">
          ${NAV.map((item) => `<a href="${item.href}" ${item.id === active ? 'aria-current="page"' : ""}>${icon(item.icon)}<span>${item.label}</span></a>`).join("")}
        </nav>
        <a class="btn btn--sm topbar-cta" href="/signin/">${icon("log-in")}<span>Sign in</span></a>
      </div>`;
  };

  const ensureBackdrop = () => {
    if (document.querySelector(".aurora") !== null) return;
    const aurora = document.createElement("div");
    aurora.className = `aurora ${document.body.dataset.aurora === "calm" ? "aurora--calm" : ""}`;
    aurora.setAttribute("aria-hidden", "true");
    aurora.innerHTML = "<span></span>";
    const grain = document.createElement("div");
    grain.className = "grain";
    grain.setAttribute("aria-hidden", "true");
    document.body.prepend(aurora, grain);
  };

  let toastRegion = null;
  const toast = (message, iconName = "check") => {
    if (toastRegion === null) {
      toastRegion = document.createElement("div");
      toastRegion.className = "toast-region";
      toastRegion.setAttribute("role", "status");
      toastRegion.setAttribute("aria-live", "polite");
      document.body.append(toastRegion);
    }
    const item = document.createElement("div");
    item.className = "toast";
    item.innerHTML = `${icon(iconName)}<span>${escapeHtml(message)}</span>`;
    toastRegion.append(item);
    window.setTimeout(() => {
      item.classList.add("is-leaving");
      item.addEventListener("animationend", () => item.remove(), { once: true });
      window.setTimeout(() => item.remove(), 400);
    }, 3200);
  };

  const revealObserver = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        revealObserver.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -10% 0px", threshold: 0.12 })
    : null;

  const reveal = (root = document) => {
    root.querySelectorAll(".reveal:not(.is-visible)").forEach((el) => {
      if (revealObserver === null || reduceMotion) el.classList.add("is-visible");
      else revealObserver.observe(el);
    });
  };

  const countUp = (el, target, duration = 900) => {
    if (reduceMotion) { el.textContent = String(target); return; }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      el.textContent = String(Math.round(target * (1 - (1 - t) ** 3)));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  /** Re-runs an entrance animation on an element that is shown again. */
  const replay = (el, className = "enter") => {
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  };

  /** Wires a .segmented control. onChange(value) runs on every selection. */
  const segmented = (root, onChange) => {
    const buttons = [...root.querySelectorAll("button[data-value]")];
    let thumb = root.querySelector(".segmented-thumb");
    if (thumb === null) {
      thumb = document.createElement("span");
      thumb.className = "segmented-thumb";
      thumb.setAttribute("aria-hidden", "true");
      root.prepend(thumb);
    }
    const select = (button) => {
      buttons.forEach((candidate) => candidate.setAttribute("aria-pressed", String(candidate === button)));
      thumb.style.width = `${button.offsetWidth}px`;
      thumb.style.transform = `translateX(${button.offsetLeft - 4}px)`;
      onChange(button.dataset.value);
    };
    buttons.forEach((button) => button.addEventListener("click", () => select(button)));
    const initial = buttons.find((button) => button.getAttribute("aria-pressed") === "true") ?? buttons[0];
    requestAnimationFrame(() => select(initial));
    window.addEventListener("resize", () => {
      const current = buttons.find((button) => button.getAttribute("aria-pressed") === "true");
      if (current) { thumb.style.width = `${current.offsetWidth}px`; thumb.style.transform = `translateX(${current.offsetLeft - 4}px)`; }
    });
  };

  window.TT = { icon, hydrateIcons, brandMark, escape: escapeHtml, toast, reveal, countUp, replay, segmented, reduceMotion };

  ensureBackdrop();
  renderTopbar();
  hydrateIcons();
  reveal();
})();
