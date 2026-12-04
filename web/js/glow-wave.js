"use strict";

/*
 * Glow wave: fills every <div class="glow-wave"> with a blurred green ribbon.
 *
 * The ribbon is drawn once and never reshaped. Motion comes only from slow CSS transforms on
 * the wrapping layers, which the browser composites on the GPU without re-blurring, so it
 * glides instead of flickering. The CSS stops it for people who prefer reduced motion.
 */
(() => {
  const blur = (id, amount) => `<filter id="${id}" filterUnits="userSpaceOnUse" x="-600" y="-600" width="2640" height="2100"><feGaussianBlur stdDeviation="${amount}"/></filter>`;

  const ribbon = "M-200 820 C 160 700, 360 420, 640 470 S 1080 300, 1640 60";
  const echo = "M300 -100 C 560 120, 900 60, 1100 260 S 1400 420, 1640 380";

  const bodySvg = `<svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" focusable="false">
    <defs>
      ${blur("gw-soft", 70)}${blur("gw-mid", 40)}${blur("gw-core", 20)}
      <linearGradient id="gw-grad" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" stop-color="#0d5a2c"/><stop offset=".45" stop-color="#4fd667"/><stop offset=".75" stop-color="#1f8f45"/><stop offset="1" stop-color="#0a3a1d"/>
      </linearGradient>
    </defs>
    <path fill="none" stroke="url(#gw-grad)" stroke-width="300" stroke-linecap="round" opacity=".5" filter="url(#gw-soft)" d="${ribbon}"/>
    <path fill="none" stroke="url(#gw-grad)" stroke-width="150" stroke-linecap="round" opacity=".7" filter="url(#gw-mid)" d="${ribbon}"/>
    <path fill="none" stroke="#7cf08a" stroke-width="44" stroke-linecap="round" opacity=".5" filter="url(#gw-core)" d="${ribbon}"/>
  </svg>`;

  const echoSvg = `<svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" focusable="false">
    <defs>${blur("gw-echo", 80)}</defs>
    <path fill="none" stroke="#1a7a3c" stroke-width="180" stroke-linecap="round" opacity=".5" filter="url(#gw-echo)" d="${echo}"/>
  </svg>`;

  document.querySelectorAll(".glow-wave").forEach((host) => {
    host.setAttribute("aria-hidden", "true");
    host.innerHTML = `<div class="wave-layer wave-layer--echo">${echoSvg}</div><div class="wave-layer wave-layer--body">${bodySvg}</div><div class="wave-light"></div>`;
  });
})();
