"use strict";

const tripForm = document.querySelector("#trip-form");
const claimForm = document.querySelector("#claim-form");
const tripStep = document.querySelector("#trip-step");
const claimStep = document.querySelector("#claim-step");
const statusStep = document.querySelector("#status-step");
const tripError = document.querySelector("#trip-error");
const claimError = document.querySelector("#claim-error");
const imageInput = document.querySelector("#item-image");
const dropzone = document.querySelector("#dropzone");
let selectedTrip = null;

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
  claimStep.classList.toggle("is-complete", index > 1);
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
};

/** @param {object} result @param {string} language @returns {void} */
const showResult = (result, language) => {
  const heading = result.responseType ? statusHeading(result.status, result.responseType) : "Trip not found";
  document.querySelector("#status-heading").textContent = heading;
  const chip = document.querySelector("#status-chip");
  chip.hidden = !result.responseType;
  const message = document.querySelector("#status-message");
  message.textContent = result.safePassengerMessage;
  message.lang = language;
  message.dir = language === "ar" ? "rtl" : "ltr";
  const clarification = document.querySelector("#clarification");
  clarification.hidden = result.responseType !== "clarification";
  document.querySelector("#clarification-question").textContent = result.clarificationQuestion ?? "";
  document.querySelector("#review-note").hidden = result.responseType !== "manual_review";
  const reference = document.querySelector("#case-reference");
  reference.textContent = result.caseId ? `Case reference · ${result.caseId}` : "";
  reference.hidden = !result.caseId;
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
  document.querySelector("#refresh-status").hidden = !result.caseId || selectedTrip === null;
  document.querySelector("#status-error").textContent = "";
  statusStep.hidden = false;
  TT.replay(statusStep);
  setStep(result.responseType ? "status" : "trip");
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
  selectedTrip = null;
  claimStep.hidden = true;
  statusStep.hidden = true;
  setStep("trip");
  document.querySelector("#refresh-status").hidden = true;
  document.querySelector("#status-error").textContent = "";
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
  const button = document.querySelector("#refresh-status");
  button.disabled = true;
  document.querySelector("#status-error").textContent = "";
  try {
    const response = await fetch(`/v1/mock/cases/${encodeURIComponent(selectedTrip.tripId)}`);
    const result = await readResponse(response);
    showResult(result, selectedTrip.language);
    TT.toast("Status is up to date.", "refresh");
  } catch (error) {
    console.warn("Passenger status refresh failed", { tripId: selectedTrip.tripId, error });
    document.querySelector("#status-error").textContent = "We couldn’t refresh this status. Please try again.";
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
  setBusy(button, "Checking…");
  tripError.textContent = "";
  claimStep.hidden = true;
  statusStep.hidden = true;
  selectedTrip = null;
  try {
    const response = await fetch(`/v1/mock/cases/${encodeURIComponent(tripId)}`);
    const result = await readResponse(response);
    if (!response.ok) {
      showResult(result, "en");
      return;
    }
    selectedTrip = { tripId, language: result.language };
    claimStep.hidden = false;
    setStep("claim");
    claimStep.scrollIntoView({ behavior: TT.reduceMotion ? "auto" : "smooth", block: "nearest" });
    document.querySelector("#description").focus({ preventScroll: true });
  } catch (error) {
    console.warn("Passenger trip lookup failed", { tripId, error });
    tripError.textContent = "We couldn’t check this trip. Please try again.";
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
  const button = claimForm.querySelector("button[type=submit]");
  setBusy(button, "Submitting…");
  claimError.textContent = "";
  statusStep.hidden = true;
  try {
    const formData = new FormData(claimForm);
    formData.append("tripId", selectedTrip.tripId);
    formData.append("language", selectedTrip.language);
    const response = await fetch("/v1/mock/claims", {
      method: "POST",
      body: formData,
    });

    const result = await readResponse(response);
    showResult(result, selectedTrip.language);
  } catch (error) {
    console.warn("Passenger claim submission failed", { tripId: selectedTrip.tripId, error });
    claimError.textContent = "We couldn’t submit this report. Please try again.";
  } finally {
    setBusy(button, null);
  }
});
