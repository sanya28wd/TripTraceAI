"use strict";

/*
 * Top-down rear-cabin diagram that highlights a seat-area hint.
 * Values follow data/labels/attribute-vocabulary.md (seat_area_hint).
 * Phase 2 fixtures also use `rear_seat`, which highlights the whole rear bench.
 *
 * TT.seatLabel(hint) → readable label, TT.seatMap(hint) → SVG string.
 */
(() => {
  const LABELS = {
    left_seat: "Rear left seat",
    right_seat: "Rear right seat",
    middle_seat: "Rear middle seat",
    rear_seat: "Rear seat",
    floor: "Rear floor",
    seatback_pocket: "Seatback pocket",
    unknown: "Seat area unknown",
  };

  // Which diagram regions light up for each hint.
  const REGIONS = {
    left_seat: ["left"],
    right_seat: ["right"],
    middle_seat: ["middle"],
    rear_seat: ["left", "middle", "right"],
    floor: ["floor"],
    seatback_pocket: ["pocket-l", "pocket-r"],
    unknown: [],
  };

  const seatLabel = (hint) => LABELS[hint] ?? String(hint ?? "unknown").replaceAll("_", " ");

  const seatMap = (hint) => {
    const on = new Set(REGIONS[hint] ?? []);
    const cls = (id) => `seat-region${on.has(id) ? " is-on" : ""}`;
    return `<svg class="seat-map" viewBox="0 0 160 200" role="img" aria-label="${hint === null ? "Cabin layout" : TT.escape(seatLabel(hint))}">
      <rect x="10" y="6" width="140" height="188" rx="40" class="seat-shell"/>
      <text x="80" y="24" class="seat-caption">FRONT</text>
      <rect x="26" y="34" width="46" height="40" rx="10" class="seat-front"/>
      <rect x="88" y="34" width="46" height="40" rx="10" class="seat-front"/>
      <rect x="30" y="78" width="38" height="8" rx="3" class="${cls("pocket-l")}"/>
      <rect x="92" y="78" width="38" height="8" rx="3" class="${cls("pocket-r")}"/>
      <rect x="22" y="94" width="116" height="34" rx="10" class="${cls("floor")}"/>
      <rect x="22" y="136" width="38" height="46" rx="10" class="${cls("left")}"/>
      <rect x="62" y="136" width="36" height="46" rx="10" class="${cls("middle")}"/>
      <rect x="100" y="136" width="38" height="46" rx="10" class="${cls("right")}"/>
      ${hint !== null && on.size === 0 ? '<text x="80" y="115" class="seat-caption">?</text>' : ""}
    </svg>`;
  };

  window.TT = Object.assign(window.TT ?? {}, { seatLabel, seatMap });
})();
