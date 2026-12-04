"use strict";

/* Landing page: one-time splash, muted hero video, and the demo player. */

const SPLASH_KEY = "triptrace.splashSeen";

const showSplashOnce = () => {
  if (TT.reduceMotion) return;
  let seen = false;
  try { seen = window.sessionStorage.getItem(SPLASH_KEY) === "1"; } catch { /* storage blocked: show it */ }
  if (seen) return;
  try { window.sessionStorage.setItem(SPLASH_KEY, "1"); } catch { /* storage blocked */ }
  const splash = document.createElement("div");
  splash.className = "splash";
  splash.setAttribute("aria-hidden", "true");
  splash.innerHTML = `<div class="splash-inner">${TT.brandMark(64)}<div class="splash-word"><span>TripTrace <span style="color:var(--accent)">AI</span></span></div><div class="splash-bar"></div></div>`;
  document.body.append(splash);
  splash.addEventListener("animationend", (event) => { if (event.target === splash) splash.remove(); });
  window.setTimeout(() => splash.remove(), 2200);
};

const startHeroVideo = () => {
  const video = document.querySelector("#hero-video");
  if (TT.reduceMotion) { video.classList.add("is-playing"); return; } // still poster, no motion
  video.addEventListener("playing", () => video.classList.add("is-playing"), { once: true });
  video.play().catch(() => { /* Autoplay refused: the poster stays as the background. */ });
};

const wireDemoPlayer = () => {
  const video = document.querySelector("#demo-video");
  const frame = video.closest(".video-frame");
  const play = document.querySelector("#demo-play");
  play.addEventListener("click", () => {
    frame.classList.add("is-playing");
    video.play().catch(() => frame.classList.remove("is-playing"));
    video.focus();
  });
  video.addEventListener("play", () => frame.classList.add("is-playing"));
  video.addEventListener("ended", () => frame.classList.remove("is-playing"));
};

showSplashOnce();
startHeroVideo();
wireDemoPlayer();
