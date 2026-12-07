/*
 * Ride demo (/ride/): plays one taxi ride against the real API and trained detector.
 * Start ride → before photo → ride → after photo → passenger report → driver or operations.
 * The bundled photos are synthetic renders of the same cab (assets/ride-demo/README.md).
 */
(() => {
  "use strict";

  const { icon, escape, hydrateIcons, toast } = window.TT;
  const $ = (selector) => document.querySelector(selector);

  const categoryLabel = {
    phone: "phone", bag: "bag", wallet: "wallet", electronics_large: "laptop or tablet",
    clothing_accessory: "clothing or accessory", keys: "keys", passport_or_id: "passport or ID", card: "card",
    electronics_small: "small electronics", medication: "medication", jewelry_or_valuable: "jewellery or valuable",
    toy_or_child_item: "toy or child item", document_paper: "document", other_unclassified: "something else",
  };
  const seatLabel = { left_seat: "left seat", right_seat: "right seat", middle_seat: "middle seat", floor: "floor", seatback_pocket: "seat-back pocket", unknown: "cabin" };
  const regionLabel = { face: "face", license_plate: "number plate", screen: "screen", document: "document" };
  const reasonLabel = {
    sensitive_item_detected: "Sensitive item: operations handles it, not the driver.",
    low_confidence_detection: "The camera is not confident, so operations checks first.",
    claim_does_not_match_detection: "The report does not match what the camera found.",
    claim_without_detection: "The after-ride photo showed nothing new.",
    driver_alert_evidence_unavailable: "No approved crop for a driver alert.",
  };
  const claimCategories = ["phone", "bag", "wallet", "keys", "electronics_large", "clothing_accessory", "passport_or_id", "card", "other_unclassified"];
  const steps = ["start", "before", "ride", "after", "report", "driver"];

  let scenarios = [];
  let scenario = null;
  let ride = null;
  let log = [];

  const api = async (path, options = {}) => {
    const response = await fetch(path, options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status}).`);
    return body;
  };
  const postJson = (path, payload) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  // ---- step tracker and system log

  const setStep = (current) => {
    const at = steps.indexOf(current);
    document.querySelectorAll("#ride-steps li").forEach((li) => {
      const index = steps.indexOf(li.dataset.step);
      li.classList.toggle("is-done", index < at || current === "done");
      li.classList.toggle("is-current", index === at);
    });
  };

  const addLog = (title, note, tone = "ok", iconName = "check") => {
    log.push({ title, note, tone, iconName, at: new Date().toISOString() });
    $("#system-log").innerHTML = log.map((entry) => `<li class="is-${entry.tone}">
        <span class="timeline-dot">${icon(entry.iconName)}</span>
        <div><p class="timeline-title">${escape(entry.title)}</p><span class="timeline-meta">${time(entry.at)}</span>
        ${entry.note ? `<p class="timeline-note">${escape(entry.note)}</p>` : ""}</div></li>`).join("");
    $("#system-log").lastElementChild?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const renderTrip = () => {
    if (ride === null) return;
    const rows = [
      ["Trip ID", `<span class="mono">${escape(ride.tripId)}</span>`],
      ["Vehicle", escape(ride.vehicleId)],
      ["Driver", escape(ride.driverId)],
      ["Case", ride.case ? `<span class="mono">${escape(ride.case.caseId.slice(0, 13))}…</span> <span class="chip chip--${statusTone(ride.case.status)}">${escape(ride.case.status.replaceAll("_", " "))}</span>` : "None yet"],
    ];
    $("#trip-facts").innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  };
  const statusTone = (status) => ({ secured: "ok", driver_alerted: "info", manual_review: "warn", detected: "info" })[status] ?? "info";

  // ---- photos with boxes

  const redactionSummary = (photo) => {
    const counts = Object.entries(photo.redaction.regionCounts ?? {}).filter(([, n]) => n > 0);
    return counts.length === 0 ? "Nothing needed masking" : `Masked: ${counts.map(([kind, n]) => plural(n, regionLabel[kind] ?? kind.replaceAll("_", " "))).join(", ")}`;
  };

  const renderPhoto = (phase) => {
    const figure = $(`#photo-${phase}`);
    const photo = ride?.photos?.[phase];
    const frame = figure.querySelector(".photo-frame");
    if (!photo) { frame.innerHTML = '<span class="photo-empty">Not taken yet</span>'; figure.querySelector(".photo-facts").textContent = ""; return; }
    const boxes = photo.detection.items.map((item) => {
      const b = item.boundingBox;
      const kind = phase === "after" && !item.alreadyThere ? "new" : "old";
      // Keep the label inside the photo: right-align it near the right edge, put it below near the top.
      const place = `${b.x + b.width / 2 > 0.6 ? " box--right" : ""}${b.y < 0.12 ? " box--below" : ""}`;
      return `<span class="box box--${kind}${place}" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.width * 100}%;height:${b.height * 100}%">
        <span class="box-label">${escape(categoryLabel[item.category] ?? item.category)} · ${escape(item.confidenceBand)}</span></span>`;
    }).join("");
    frame.innerHTML = `<img src="${photo.url}?t=${encodeURIComponent(photo.takenAt)}" alt="Redacted ${phase}-ride cabin photo">${boxes}`;
    figure.querySelector(".photo-facts").innerHTML = `${icon("shield-check")} ${escape(redactionSummary(photo))} · ${escape(plural(photo.detection.items.length, "item"))} detected`;
  };

  // ---- stage panels

  const stage = (html) => { $("#stage").innerHTML = html; hydrateIcons($("#stage")); };
  const busy = (button, on) => { button.disabled = on; button.classList.toggle("is-loading", on); };
  const fail = (button, error) => { busy(button, false); toast(error.message, "alert"); };

  const showStart = () => {
    setStep("start");
    stage(`<p class="eyebrow">Step 1</p><h2>${escape(scenario.title)}</h2><p class="muted">${escape(scenario.story)}</p>
      <button class="btn btn--primary" id="go"><span class="btn-label">Start the ride</span>${icon("arrow-right", "icon--move")}</button>`);
    $("#go").addEventListener("click", async (event) => {
      const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
      busy(button, true);
      try {
        ride = await api("/v1/rides", { method: "POST" });
        ride = await api(`/v1/rides/${encodeURIComponent(ride.tripId)}`);
        addLog("Ride started", `Trip ID ${ride.tripId} issued to the passenger.`, "ok", "car");
        renderTrip();
        showPhotoStep("before");
      } catch (error) { fail(button, error); }
    });
  };

  const photoBlob = async (phase) => {
    const custom = $("#own-photo")?.files?.[0];
    if (custom) return custom;
    const response = await fetch(scenario[phase]);
    if (!response.ok) throw new Error("The demo photo could not be loaded.");
    return response.blob();
  };

  const showPhotoStep = (phase) => {
    setStep(phase);
    $("#photos").hidden = false;
    const before = phase === "before";
    stage(`<p class="eyebrow">Step ${before ? 2 : 4}</p><h2>${before ? "Before the passenger gets in" : "After the passenger gets out"}</h2>
      <p class="muted">${before
        ? "The cabin camera takes a photo. Faces and other personal details are masked first; only the masked copy is stored and checked for items. Anything seen now belongs to the cab or the driver, not to this passenger."
        : "The camera takes a second photo. The system compares it with the first one: only items that were not there before the ride count as left behind."}</p>
      <div class="photo-preview"><img src="${escape(scenario[phase])}" alt="Camera view about to be captured"><span class="chip chip--info">${icon("scan")} Camera view</span></div>
      <details class="own"><summary>Use your own photo instead</summary><input type="file" id="own-photo" accept="image/jpeg,image/png"><p class="hint">JPEG or PNG, up to 5 MB. Use the same camera position for both photos.</p></details>
      <button class="btn btn--primary" id="go"><span class="btn-label">Take the ${phase}-ride photo</span>${icon("scan")}</button>`);
    $("#go").addEventListener("click", async (event) => {
      const button = /** @type {HTMLButtonElement} */ (event.currentTarget);
      busy(button, true);
      try {
        const blob = await photoBlob(phase);
        const result = await api(`/v1/rides/${encodeURIComponent(ride.tripId)}/photos/${phase}`, { method: "POST", headers: { "Content-Type": blob.type || "image/jpeg" }, body: blob });
        ride = result;
        const photo = ride.photos[phase];
        addLog(`${before ? "Before" : "After"}-ride photo redacted`, `${redactionSummary(photo)}. Only the masked copy was stored.`, "ok", "shield-check");
        renderPhoto(phase);
        if (before) {
          const items = photo.detection.items;
          addLog("Detector checked the empty cab", items.length === 0
            ? "No items. Anything found after the ride will be new."
            : `${plural(items.length, "item")} already in the cab (${items.map((i) => categoryLabel[i.category]).join(", ")}). These will not be reported.`, "ok", "cpu");
          showRide();
        } else {
          logComparison(photo);
          showReport();
        }
      } catch (error) { fail(button, error); }
    });
  };

  const logComparison = (photo) => {
    const left = photo.detection.items.filter((item) => !item.alreadyThere);
    const old = photo.detection.items.filter((item) => item.alreadyThere);
    if (old.length) addLog("Ignored items that were there before", old.map((i) => categoryLabel[i.category]).join(", "), "ok", "check");
    if (left.length === 0) {
      addLog("Compared with the before photo: nothing left behind", "No case was opened and nobody was alerted.", "ok", "search-x");
    } else {
      addLog(`Left behind: ${left.map((i) => `${categoryLabel[i.category]} (${i.confidenceBand} confidence, ${seatLabel[i.seatAreaHint] ?? "cabin"})`).join(", ")}`,
        "A case was opened. Nobody is alerted until the passenger reports a lost item.", "warn", "package");
    }
    renderTrip();
  };

  const showRide = () => {
    setStep("ride");
    stage(`<p class="eyebrow">Step 3</p><h2>Ride in progress</h2>
      <div class="road" aria-hidden="true"><span class="road-car">${icon("car")}</span></div>
      <p class="muted" id="ride-status">Driving to the destination…</p>`);
    const duration = window.TT.reduceMotion ? 300 : 3200;
    $("#stage .road").style.setProperty("--ride-ms", `${duration}ms`);
    window.setTimeout(() => {
      addLog("Ride ended", "The passenger has left the cab.", "ok", "map-pin");
      showPhotoStep("after");
    }, duration);
  };

  const showReport = () => {
    setStep("report");
    const claim = scenario.claim;
    stage(`<p class="eyebrow">Step 5 · passenger's phone</p><h2>Report a lost item</h2>
      <p class="muted">Later, the passenger notices something is missing and reports it with the Trip ID from their receipt. They never see the cabin photos.</p>
      <form class="phone" id="claim-form" novalidate>
        <label class="field"><span class="field-label">Trip ID</span>
          <input class="input mono" id="claim-trip" autocomplete="off" placeholder="TRIP-…" required></label>
        <button type="button" class="btn btn--ghost btn--sm receipt" id="fill-trip">${icon("file")}<span>Copy from receipt: ${escape(ride.tripId)}</span></button>
        <label class="field"><span class="field-label">What did you lose?</span>
          <select class="input" id="claim-category">${claimCategories.map((c) => `<option value="${c}" ${c === claim.category ? "selected" : ""}>${escape(categoryLabel[c][0].toUpperCase() + categoryLabel[c].slice(1))}</option>`).join("")}</select></label>
        <label class="field"><span class="field-label">Describe it</span>
          <textarea class="textarea" id="claim-text" maxlength="500" required>${escape(claim.description)}</textarea></label>
        <button class="btn btn--primary btn--block" id="go"><span class="btn-label">Send report</span>${icon("arrow-right", "icon--move")}</button>
        <p class="form-error" id="claim-error" role="alert"></p>
      </form>`);
    $("#fill-trip").addEventListener("click", () => { $("#claim-trip").value = ride.tripId; });
    $("#claim-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = $("#go");
      $("#claim-error").textContent = "";
      const tripId = $("#claim-trip").value.trim();
      if (!tripId) { $("#claim-error").textContent = "Enter the Trip ID from your receipt."; return; }
      busy(button, true);
      try {
        const result = await postJson("/v1/rides/claims", { tripId, category: $("#claim-category").value, description: $("#claim-text").value });
        addLog("Passenger reported a lost item", `${categoryLabel[$("#claim-category").value]}: “${$("#claim-text").value.trim()}”`, "ok", "message-circle");
        ride = await api(`/v1/rides/${encodeURIComponent(ride.tripId)}`);
        renderTrip();
        showOutcome(result);
      } catch (error) { busy(button, false); $("#claim-error").textContent = error.message; }
    });
  };

  const showOutcome = async (result) => {
    setStep("driver");
    const passengerCard = `<div class="phone phone--reply"><span class="eyebrow">Passenger sees</span><p>${escape(result.passengerMessage)}</p></div>`;
    if (result.outcome === "driver_alerted" && ride.alert) {
      addLog("Driver alerted", "The report matches the item the camera found. The driver gets a redacted crop of it, nothing else.", "ok", "bell");
      const alert = await api(`/v1/driver/alerts/${encodeURIComponent(ride.alert.alertId)}`);
      const item = alert.detectedItem;
      stage(`<p class="eyebrow">Step 6 · driver's app</p><h2>The driver is asked to check the car</h2>
        <div class="handoff">${passengerCard}
        <div class="phone phone--driver"><span class="chip chip--info chip--pulse">${icon("bell")} New alert</span>
          <img class="crop" src="${escape(item.imageUrl)}" alt="${escape(item.imageAlt)}">
          <p><strong>Possible ${escape(categoryLabel[item.category] ?? item.category)}</strong> · ${escape(seatLabel[item.seatAreaHint] ?? "cabin")}</p>
          <p class="hint">Trip ${escape(alert.tripId)}. Check the cabin when it is safe to do so.</p>
          <div class="driver-actions">
            <button class="btn btn--primary btn--sm" data-action="secure"><span class="btn-label">Item secured</span></button>
            <button class="btn btn--sm" data-action="no_item"><span class="btn-label">No item found</span></button>
            <button class="btn btn--ghost btn--sm" data-action="ask_operations"><span class="btn-label">Ask operations</span></button>
          </div></div></div>`);
      document.querySelectorAll("[data-action]").forEach((button) => button.addEventListener("click", async () => {
        busy(button, true);
        try {
          const done = await postJson(`/v1/driver/alerts/${encodeURIComponent(alert.alertId)}/actions`, { action: button.dataset.action });
          addLog(`Driver: ${button.textContent.trim().toLowerCase()}`, done.outcomeMessage, button.dataset.action === "secure" ? "ok" : "warn", button.dataset.action === "secure" ? "lock" : "alert");
          ride = await api(`/v1/rides/${encodeURIComponent(ride.tripId)}`);
          renderTrip();
          showDone();
        } catch (error) { fail(button, error); }
      }));
    } else {
      const reason = ride.case?.auditTimeline.at(-1)?.details?.reason;
      addLog("Sent to operations, not the driver", reasonLabel[reason] ?? "", "warn", "shield-alert");
      stage(`<p class="eyebrow">Step 6 · operations</p><h2>Operations takes over</h2>
        <div class="handoff">${passengerCard}
        <div class="phone phone--ops"><span class="chip chip--warn">${icon("shield-alert")} Manual review</span>
          <p><strong>${escape(reasonLabel[reason] ?? "Operations review")}</strong></p>
          <p class="hint">The driver was not contacted. An operations agent reviews the redacted evidence and the report.</p></div></div>
        <button class="btn btn--primary" id="finish"><span class="btn-label">See the full record</span>${icon("arrow-right", "icon--move")}</button>`);
      $("#finish").addEventListener("click", showDone);
    }
  };

  const showDone = () => {
    setStep("done");
    const timeline = ride.case?.auditTimeline ?? [];
    stage(`<p class="eyebrow">Ride complete</p><h2>${escape(scenario.title)}: done</h2>
      <p class="muted">The case history below is the append-only audit trail stored for this trip.</p>
      ${timeline.length ? `<ol class="timeline audit">${timeline.map((event) => `<li class="is-ok"><span class="timeline-dot">${icon("check")}</span><div>
        <p class="timeline-title">${escape(event.eventType.replaceAll("_", " "))}${event.status ? ` → ${escape(event.status.replaceAll("_", " "))}` : ""}</p>
        <span class="timeline-meta">${time(event.occurredAt)} · ${escape(event.actorType)}</span>
        ${event.note ? `<p class="timeline-note">${escape(event.note)}</p>` : ""}</div></li>`).join("")}</ol>` : '<p class="callout callout--ok">No case was ever opened for this trip.</p>'}
      <button class="btn btn--primary" id="again"><span class="btn-label">Try another ride</span>${icon("refresh")}</button>`);
    $("#again").addEventListener("click", reset);
  };

  // ---- scenarios

  const pick = (chosen) => {
    scenario = chosen;
    ride = null;
    log = [];
    $("#system-log").innerHTML = "";
    $("#scenarios").hidden = true;
    $("#ride-steps").hidden = false;
    $("#ride-grid").hidden = false;
    $("#restart").hidden = false;
    $("#photos").hidden = true;
    renderPhoto("before");
    renderPhoto("after");
    $("#trip-facts").innerHTML = "";
    showStart();
  };

  const reset = () => {
    $("#scenarios").hidden = false;
    $("#ride-steps").hidden = true;
    $("#ride-grid").hidden = true;
    $("#restart").hidden = true;
  };

  const renderScenarios = () => {
    $("#scenario-grid").innerHTML = scenarios.map((entry, index) => `<button type="button" class="scenario glass" role="listitem" data-index="${index}" style="--i:${index}">
        <span class="scenario-thumb"><img src="${escape(entry.after)}" alt="" loading="lazy"></span>
        <span class="scenario-body"><span class="chip chip--${entry.tone}">${icon(entry.icon)} ${escape(entry.badge)}</span>
        <strong>${escape(entry.title)}</strong><span class="muted">${escape(entry.summary)}</span></span></button>`).join("");
    hydrateIcons($("#scenario-grid"));
    document.querySelectorAll(".scenario").forEach((button) => button.addEventListener("click", () => pick(scenarios[Number(button.dataset.index)])));
  };

  const init = async () => {
    $("#restart").addEventListener("click", reset);
    try {
      const config = await (await fetch("/assets/ride-demo/scenarios.json")).json();
      scenarios = config.scenarios;
      $("#scenario-note").textContent = config.note ?? "";
      renderScenarios();
      const health = await fetch("/v1/rides/health-check");
      if (health.status === 503) toast("The API is running without the trained detector. Start it with TRIPTRACE_MODEL_DETECTION=1.", "alert");
    } catch {
      toast("Could not load the demo rides.", "alert");
    }
  };

  init();
})();
