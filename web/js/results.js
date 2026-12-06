"use strict";

/*
 * Results screen (Phase 4, Student A).
 * Renders the view models from evidence-view.js. All safety decisions live there.
 *
 * Data source: live records from GET /v1/evidence (detection uploads). When the API is
 * unreachable or has no detection results yet, the sample records in evidence-fixtures.js are
 * shown and the "Sample data" chip stays, so samples are never mistaken for live results.
 */

const { buildResultView } = window.TT_EVIDENCE_VIEW;
const list = document.querySelector("#results-list");
const detail = document.querySelector("#result-detail");
const esc = TT.escape;
let views = [];
let selectedId = null;
let filter = "all";

const samples = () => structuredClone(window.TT_EVIDENCE_FIXTURES);
const loadRecords = async () => {
  let records;
  try {
    const response = await fetch("/v1/evidence", { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) return samples();
    ({ records } = await response.json());
  } catch {
    return samples();
  }
  if (!Array.isArray(records) || records.length === 0) return samples();
  const chip = document.querySelector("#data-source");
  if (chip !== null) chip.innerHTML = `${TT.icon("check")}Live data`;
  return records;
};

const TONE_CHIP = { ok: "chip--ok", warn: "chip--warn", danger: "chip--danger", info: "chip--info", neutral: "" };
const STEP_META = {
  upload: { label: "Upload", icon: "upload" },
  redact: { label: "Redact", icon: "eye-off" },
  detect: { label: "Detect", icon: "scan" },
  result: { label: "Result", icon: "check" },
};
const STATE_TEXT = { done: "complete", failed: "failed", skipped: "skipped", pending: "waiting", active: "in progress", warn: "needs attention" };
const EVENT_META = {
  image_received: { label: "Photo received", icon: "upload", tone: "" },
  redaction_passed: { label: "Redaction passed", icon: "shield-check", tone: "is-ok" },
  redaction_failed: { label: "Redaction failed", icon: "shield-alert", tone: "is-danger" },
  redacted_image_stored: { label: "Redacted copy stored", icon: "lock", tone: "is-ok" },
  image_discarded: { label: "Photo discarded — not stored", icon: "x", tone: "is-danger" },
  case_created: { label: "Case created", icon: "clock", tone: "" },
  image_uploaded: { label: "Redacted copy stored", icon: "lock", tone: "is-ok" },
  privacy_check_failed: { label: "Privacy check failed — not stored", icon: "shield-alert", tone: "is-danger" },
  driver_alerted: { label: "Driver alerted", icon: "package", tone: "is-ok" },
  detection_no_item: { label: "No item detected", icon: "search-x", tone: "" },
  item_detected: { label: "Item detected", icon: "package", tone: "is-ok" },
  no_item_detected: { label: "No item detected", icon: "search-x", tone: "" },
  clarification_requested: { label: "Clarification requested", icon: "help", tone: "is-warn" },
  manual_review_requested: { label: "Manual review requested", icon: "users", tone: "is-warn" },
  case_blocked: { label: "Case blocked", icon: "shield-alert", tone: "is-danger" },
};

const formatTime = (value) => value ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
const matchesFilter = (view) => filter === "all"
  || (filter === "item" && (view.outcome === "item" || view.outcome === "low_confidence"))
  || (filter === "no_item" && view.outcome === "no_item")
  || (filter === "blocked" && (view.outcome === "blocked" || view.outcome === "invalid"));

const renderStats = () => {
  const count = (fn) => views.filter(fn).length;
  TT.countUp(document.querySelector("#stat-total"), views.length);
  TT.countUp(document.querySelector("#stat-item"), count((v) => v.outcome === "item" || v.outcome === "low_confidence"));
  TT.countUp(document.querySelector("#stat-none"), count((v) => v.outcome === "no_item"));
  TT.countUp(document.querySelector("#stat-blocked"), count((v) => v.outcome === "blocked"));
};

const renderList = () => {
  const visible = views.filter(matchesFilter);
  list.replaceChildren(...visible.map((view, index) => {
    const li = document.createElement("li");
    li.style.setProperty("--i", String(index));
    const lead = view.items?.[0];
    const summary = lead ? `${lead.categoryLabel} · ${lead.bandLabel} confidence` : view.title;
    li.innerHTML = `<button type="button" class="result-row ${view.caseId === selectedId ? "is-selected" : ""}" data-case="${esc(view.caseId)}" aria-pressed="${view.caseId === selectedId}">
        <span class="result-row-icon tone-${esc(view.tone)}">${TT.icon(view.icon)}</span>
        <span class="result-row-main">
          <span class="result-row-top"><strong class="mono">${esc(view.caseId)}</strong><span class="chip ${TONE_CHIP[view.tone]}">${esc(view.chip)}</span></span>
          <span class="result-row-sub">${esc(summary)}</span>
          <span class="result-row-meta">${esc(view.tripId)} · ${esc(formatTime(view.uploadedAt))}</span>
        </span>
      </button>`;
    return li;
  }));
  if (visible.length === 0) {
    list.innerHTML = `<li class="empty"><span class="feature-icon">${TT.icon("search")}</span><p>No uploads match this filter.</p></li>`;
  }
};

const renderPipeline = (steps) => `<ol class="pipe" aria-label="Pipeline status">${steps.map(({ step, state }, index) => {
  const meta = STEP_META[step];
  const glyph = state === "failed" ? "x" : state === "done" ? "check" : state === "warn" ? "alert" : meta.icon;
  return `<li class="pipe-step is-${state}" style="--i:${index}"><span class="pipe-node">${TT.icon(glyph)}</span><span class="pipe-label">${meta.label}<span class="visually-hidden">: ${STATE_TEXT[state]}</span></span></li>`;
}).join("")}</ol>`;

const renderItem = (item, index) => `
  <section class="evidence-card" style="--i:${index}">
    <div class="evidence-media">
      ${item.crop
        ? `<figure class="crop"><img src="${esc(item.crop.url)}" alt="${esc(item.crop.alt)}"><figcaption>${TT.icon("shield-check")} Redacted crop</figcaption></figure>`
        : `<div class="crop crop--none">${TT.icon("image-off")}<span>No crop shown</span><small>${item.band === "low" ? "Low-confidence results don’t produce a crop for drivers." : "A crop is shared only after review."}</small></div>`}
      <div class="seat-tile">${TT.seatMap(item.seatAreaHint)}</div>
    </div>
    <dl class="evidence-fields">
      <div><dt>Category</dt><dd>${esc(item.categoryLabel)}${item.sensitive ? ` <span class="chip chip--warn">${TT.icon("lock")}Sensitive</span>` : ""}</dd></div>
      <div><dt>Colour</dt><dd>${esc(item.colour ?? "Not determined")}</dd></div>
      <div><dt>Seat area</dt><dd>${esc(item.seatLabel.charAt(0).toUpperCase() + item.seatLabel.slice(1))}</dd></div>
      <div><dt>Confidence</dt><dd><span class="band band--${esc(item.band)}" aria-hidden="true"><i></i><i></i><i></i></span> ${esc(item.bandLabel)}<small>${esc(item.bandDescription)}</small></dd></div>
    </dl>
  </section>`;

const renderTimeline = (events) => events.length === 0 ? "" : `
  <section class="detail-section">
    <h3 class="eyebrow">Case history</h3>
    <ol class="timeline stagger">${events.map((event, index) => {
      const meta = EVENT_META[event.eventType] ?? { label: "Case updated", icon: "clock", tone: "" };
      return `<li class="${meta.tone}" style="--i:${index}"><span class="timeline-dot">${TT.icon(meta.icon)}</span><div><div class="timeline-title">${esc(meta.label)}</div><span class="timeline-meta">${esc(formatTime(event.occurredAt))} · ${esc(event.actorType)}</span>${event.note ? `<p class="timeline-note">${esc(event.note)}</p>` : ""}</div></li>`;
    }).join("")}</ol>
  </section>`;

const renderDetail = (view) => {
  const calloutTone = { ok: "callout--ok", warn: "callout--warn", danger: "callout--danger", info: "", neutral: "callout--neutral" }[view.tone];
  detail.innerHTML = `
    <header class="detail-head">
      <div>
        <p class="eyebrow">${esc(view.tripId)} · ${esc(formatTime(view.uploadedAt))}</p>
        <h2 class="mono">${esc(view.caseId)}</h2>
      </div>
      <span class="chip ${TONE_CHIP[view.tone]}">${TT.icon(view.icon)}${esc(view.chip)}</span>
    </header>
    ${renderPipeline(view.pipeline)}
    <div class="outcome callout ${calloutTone}">
      ${TT.icon(view.icon)}
      <div>
        <strong class="outcome-title">${esc(view.title)}</strong>
        <p>${esc(view.explanation)}</p>
        <p class="outcome-next"><b>Next step:</b> ${esc(view.nextStep)}</p>
      </div>
    </div>
    ${view.items.length > 0 ? `<div class="evidence-list">${view.items.map(renderItem).join("")}</div>` : ""}
    ${view.outcome === "no_item" || view.outcome === "blocked" ? `<div class="no-image">${TT.icon(view.outcome === "blocked" ? "shield-alert" : "image-off")}<span>${view.outcome === "blocked" ? "Nothing from this photo was stored or shown." : "No item, so there is no crop to show."}</span></div>` : ""}
    <dl class="meta-grid">
      <div><dt>Redaction</dt><dd>${esc(view.redactionSummary ?? "—")}</dd></div>
      <div><dt>Detector</dt><dd class="mono">${esc(view.modelVersion ?? "Did not run")}</dd></div>
      <div><dt>Raw image</dt><dd>Never shown</dd></div>
    </dl>
    ${renderTimeline(view.timeline ?? [])}`;
  TT.replay(detail, "enter");
};

const select = (caseId, { focus = false } = {}) => {
  const view = views.find((candidate) => candidate.caseId === caseId);
  if (view === undefined) throw new Error(`Unknown case: ${caseId}`);
  selectedId = caseId;
  renderList();
  renderDetail(view);
  try { window.history.replaceState(null, "", `#${encodeURIComponent(caseId)}`); } catch { /* sandboxed */ }
  if (focus && window.innerWidth <= 960) detail.scrollIntoView({ behavior: TT.reduceMotion ? "auto" : "smooth", block: "start" });
};

list.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-case]");
  if (button !== null) select(button.dataset.case, { focus: true });
});

document.querySelectorAll(".filter-row button").forEach((button) => button.addEventListener("click", () => {
  filter = button.dataset.filter;
  document.querySelectorAll(".filter-row button").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
  renderList();
}));

const viewAtFragment = () => {
  let caseId;
  try { caseId = decodeURIComponent(window.location.hash.slice(1)); } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
  return views.find((view) => view.caseId === caseId);
};

window.addEventListener("hashchange", () => {
  const view = viewAtFragment();
  if (view !== undefined && view.caseId !== selectedId) select(view.caseId);
});

loadRecords()
  .then((records) => {
    views = records.map(buildResultView);
    renderStats();
    const view = viewAtFragment() ?? views[0];
    if (view === undefined) {
      renderList();
      detail.textContent = "No uploaded evidence yet.";
    } else {
      select(view.caseId);
    }
  })
  .catch((error) => {
    console.error("Results failed to load", error);
    document.querySelector("#results-error").textContent = "We couldn’t load results. Refresh to try again.";
  });
