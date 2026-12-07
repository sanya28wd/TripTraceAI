"use strict";

const tripForm = document.querySelector("#trip-form");
const claimForm = document.querySelector("#claim-form");
const tripStep = document.querySelector("#trip-step");
const claimStep = document.querySelector("#claim-step");
const statusStep = document.querySelector("#status-step");
const imageInput = document.querySelector("#item-image");
const dropzone = document.querySelector("#dropzone");
let selectedTrip = null;
let tripLookupVersion = 0;

/** @param {"trip"|"claim"|"status"} current @returns {void} */
const setStep = (current) => {
  const order = ["trip", "claim", "status"];
  const index = order.indexOf(current);
  document.querySelectorAll("#stepper li").forEach((li) => {
    const position = order.indexOf(li.dataset.step);
    li.classList.toggle("is-done", position < index);
    li.classList.toggle("is-current", position === index);
    if (position === index) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
  tripStep.classList.toggle("is-complete", index > 0);
  const state = { trip: "Awaiting trip", claim: "Trip selected", status: "Report status" };
  roleScreen.setStatus(state[current], current === "trip" ? "neutral" : "active");
  roleScreen.setContext("Trip ID", selectedTrip?.tripId ?? "No trip selected", null);
};

/** @param {Response} response @returns {Promise<object>} */
const readResponse = async (response) => {
  const payload = await response.json();
  if (!response.ok && !payload.safePassengerMessage) {
    throw new Error(`Passenger request failed: HTTP ${response.status}; response: ${JSON.stringify(payload)}`);
  }
  return payload;
};

/** @param {string} responseType @returns {string} */
const responseHeading = (responseType) => {
  const headings = {
    safe_status: "Report received",
    clarification: "One more detail",
    manual_review: "Under review",
  };
  if (!Object.hasOwn(headings, responseType)) {
    throw new Error(`Unsupported passenger response type: ${responseType}`);
  }
  return headings[responseType];
};

const statusHeading = (status, responseType) => {
  const headings = {
    detected: "Under review",
    driver_alerted: "Under review",
    secured: "Under review",
    manual_review: "Being reviewed by our team",
  };
  if (Object.hasOwn(headings, status)) {
    return headings[status];
  }
  return responseHeading(responseType);
};

const HISTORY = {
  claim_submitted: { label: "Claim submitted", icon: "file", tone: "is-ok" },
  driver_alerted: { label: "Driver notified", icon: "bell", tone: "is-ok" },
  item_secured: { label: "Item secured", icon: "shield-check", tone: "is-ok" },
  manual_review_requested: { label: "Operations review requested", icon: "users", tone: "is-warn" },
  mock_clarification_requested: { label: "More detail requested", icon: "help", tone: "is-warn" },
  clarification_submitted: { label: "You answered our question", icon: "file", tone: "is-ok" },
};

/** @param {object} result @param {string} language @returns {void} */
const showResult = (result, language) => {
  const heading = statusHeading(result.status, result.responseType);
  document.querySelector("#status-heading").textContent = heading;
  const message = document.querySelector("#status-message");
  const inReview = result.status === "manual_review" || result.responseType === "manual_review";
  message.textContent = inReview
    ? (language === "ar"
        ? "يراجع أحد مختصّي العمليات بلاغك. لا يلزمك إرسال أي معلومات إضافية الآن."
        : "An operations specialist is reviewing your report. You don’t need to send anything else right now.")
    : result.safePassengerMessage;
  message.lang = language;
  message.dir = language === "ar" ? "rtl" : "ltr";
  const clarification = document.querySelector("#clarification");
  clarification.hidden = result.responseType !== "clarification";
  clarification.reset();
  document.querySelector("#reply-error").textContent = "";
  document.querySelector("#clarification-question").textContent = result.clarificationQuestion ?? "";
  const reference = document.querySelector("#case-reference");
  reference.textContent = result.caseId ?? "";
  document.querySelector("#passenger-summary").hidden = !result.caseId;
  const history = Array.isArray(result.history) ? result.history : [];
  const historyList = document.querySelector("#history-list");
  historyList.replaceChildren(...history.map(({ eventType, occurredAt }, index) => {
    const entry = HISTORY[eventType] ?? { label: "Case updated", icon: "clock", tone: "" };
    const li = document.createElement("li");
    li.className = entry.tone;
    li.style.setProperty("--i", String(index));
    li.innerHTML = `<span class="timeline-dot">${TT.icon(entry.icon)}</span><div><div class="timeline-title"></div><span class="timeline-meta"></span></div>`;
    li.querySelector(".timeline-title").textContent = entry.label;
    li.querySelector(".timeline-meta").textContent = new Date(occurredAt).toLocaleString();
    return li;
  }));
  historyList.classList.add("stagger");
  document.querySelector("#case-history").hidden = history.length === 0;
  document.querySelector("#status-actions").hidden = !result.caseId || selectedTrip === null;
  roleScreen.clearNotice(null);
  statusStep.hidden = false;
  TT.replay(statusStep);
  setStep("status");
  if (result.responseType === "manual_review" || result.responseType === "clarification" || result.status === "manual_review") {
    roleScreen.setStatus(heading, "attention");
  }
  statusStep.focus();
};

const setBusy = (button, label) => {
  const labelEl = button.querySelector("span");
  button.disabled = label !== null;
  button.classList.toggle("is-loading", label !== null);
  if (label !== null) {
    button.dataset.idleLabel = labelEl.textContent;
    labelEl.textContent = label;
  } else if (button.dataset.idleLabel) {
    labelEl.textContent = button.dataset.idleLabel;
  }
};

document.querySelector("#trip-id").addEventListener("input", () => {
  tripLookupVersion += 1;
  claimForm.reset();
  showChosenImage();
  selectedTrip = null;
  claimStep.hidden = true;
  statusStep.hidden = true;
  setStep("trip");
  document.querySelector("#status-actions").hidden = true;
  roleScreen.clearNotice(null);
});

document.querySelectorAll(".trip-pill").forEach((pill) => pill.addEventListener("click", () => {
  const input = document.querySelector("#trip-id");
  input.value = pill.dataset.trip;
  input.dispatchEvent(new Event("input"));
  input.focus();
}));

document.querySelector("#refresh-status").addEventListener("click", async () => {
  if (selectedTrip === null) {
    throw new Error("Choose a trip before refreshing its status.");
  }
  const currentTrip = selectedTrip;
  const button = document.querySelector("#refresh-status");
  button.disabled = true;
  roleScreen.showNotice("loading", "Checking report status", "");
  try {
    const response = await fetch(`/v1/mock/cases/${encodeURIComponent(currentTrip.tripId)}`);
    const result = await readResponse(response);
    if (selectedTrip !== currentTrip) return;
    showResult(result, currentTrip.language);
    TT.toast("Status is up to date.", "refresh");
  } catch (error) {
    console.warn("Passenger status refresh failed", { tripId: currentTrip.tripId, error });
    if (selectedTrip === currentTrip) roleScreen.showNotice("error", "Status couldn’t be refreshed", "Try checking again.");
  } finally {
    button.disabled = false;
  }
});

const showChosenImage = () => {
  const file = imageInput.files[0];
  const hasImage = file !== undefined;
  document.querySelector("#consent-section").hidden = !hasImage;
  dropzone.classList.toggle("has-file", hasImage);
  document.querySelector("#dropzone-title").textContent = hasImage ? file.name : "Choose a photo or drop it here";
  if (!hasImage) {
    document.querySelector("#image-consent").checked = false;
  }
  document.querySelector("#upload-error").textContent = "";
};

imageInput.addEventListener("change", showChosenImage);
["dragenter", "dragover"].forEach((type) => dropzone.addEventListener(type, () => dropzone.classList.add("is-dragover")));
["dragleave", "drop"].forEach((type) => dropzone.addEventListener(type, () => dropzone.classList.remove("is-dragover")));

tripForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const tripId = String(new FormData(tripForm).get("tripId")).trim();
  const button = tripForm.querySelector("button[type=submit]");
  if (button.disabled) return;
  const lookupVersion = ++tripLookupVersion;
  setBusy(button, "Checking…");
  roleScreen.showNotice("loading", "Checking trip", "");
  claimStep.hidden = true;
  statusStep.hidden = true;
  selectedTrip = null;
  setStep("trip");
  try {
    const response = await fetch(`/v1/mock/cases/${encodeURIComponent(tripId)}`);
    const result = await readResponse(response);
    if (lookupVersion !== tripLookupVersion) return;
    if (!response.ok) {
      roleScreen.showNotice("empty", "Trip not found", result.safePassengerMessage);
      tripForm.querySelector("#trip-id").focus();
      return;
    }
    roleScreen.clearNotice("loading");
    selectedTrip = { tripId, language: result.language };
    claimStep.hidden = false;
    setStep("claim");
    claimStep.scrollIntoView({ behavior: TT.reduceMotion ? "auto" : "smooth", block: "nearest" });
    document.querySelector("#description").focus({ preventScroll: true });
  } catch (error) {
    console.warn("Passenger trip lookup failed", { tripId, error });
    if (lookupVersion === tripLookupVersion) roleScreen.showNotice("error", "Trip couldn’t be checked", "Try again.");
  } finally {
    setBusy(button, null);
  }
});

claimForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const image = imageInput.files[0];
  const consent = document.querySelector("#image-consent").checked;
  if (image && !consent) {
    document.querySelector("#upload-error").textContent =
      "Please consent to your uploaded image being used before continuing.";
    document.querySelector("#image-consent").focus();
    return;
  }
  if (selectedTrip === null) {
    throw new Error("Choose a trip before submitting a report.");
  }
  const currentTrip = selectedTrip;
  const button = claimForm.querySelector("button[type=submit]");
  if (button.disabled) return;
  setBusy(button, "Submitting…");
  roleScreen.showNotice("loading", "Submitting report", "");
  statusStep.hidden = true;
  try {
    const formData = new FormData(claimForm);
    formData.append("tripId", currentTrip.tripId);
    formData.append("language", currentTrip.language);
    const response = await fetch("/v1/mock/claims", {
      method: "POST",
      body: formData,
    });

    const result = await readResponse(response);
    if (selectedTrip === currentTrip) showResult(result, currentTrip.language);
  } catch (error) {
    console.warn("Passenger claim submission failed", { tripId: currentTrip.tripId, error });
    if (selectedTrip === currentTrip) roleScreen.showNotice("error", "Report couldn’t be submitted", "Your description is still here. Try again.");
  } finally {
    setBusy(button, null);
  }
});

document.querySelector("#clarification").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (selectedTrip === null) {
    throw new Error("Choose a trip before answering its question.");
  }
  const currentTrip = selectedTrip;
  const form = event.currentTarget;
  const button = form.querySelector("button[type=submit]");
  const error = document.querySelector("#reply-error");
  const reply = String(new FormData(form).get("reply")).trim();
  if (reply === "") {
    error.textContent = "Please type an answer before sending.";
    return;
  }
  if (button.disabled) return;
  setBusy(button, "Sending…");
  error.textContent = "";
  try {
    const response = await fetch(`/v1/mock/cases/${encodeURIComponent(currentTrip.tripId)}/clarification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply }),
    });
    const result = await response.json();
    if (selectedTrip !== currentTrip) return;
    if (!response.ok) {
      console.warn("Passenger clarification rejected", { tripId: currentTrip.tripId, status: response.status, result });
      error.textContent = response.status === 409
        ? "This question has already been answered. Check the latest status."
        : "Your answer couldn’t be sent. Try again.";
      return;
    }
    showResult(result, currentTrip.language);
    TT.toast("Thanks, your answer was sent.", "check");
  } catch (failure) {
    console.warn("Passenger clarification failed", { tripId: currentTrip.tripId, error: failure });
    if (selectedTrip === currentTrip) error.textContent = "Your answer couldn’t be sent. Try again.";
  } finally {
    setBusy(button, null);
  }
});

setStep("trip");
