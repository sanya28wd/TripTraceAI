"use strict";

const POLL_INTERVAL_MS = 15000;
const alertList = document.querySelector("#alert-list");
const inbox = document.querySelector(".driver-inbox");
const detail = document.querySelector("#alert-detail");
const detailActions = document.querySelector("#detail-actions");
const vehicleLabel = document.querySelector("#vehicle-label");
const filterButtons = [...document.querySelectorAll(".alert-filters button")];
let alerts = [];
let activeFilter = "all";
let selectedAlertId = null;
let previousUnreadCount = 0;
let hasLoaded = false;
let alertEndpoint;
let inboxVersion = 0;
let openingAlert = false;
let savingAction = false;

const displayValue = (value) => String(value).replaceAll("_", " ");
const formatTime = (value) => new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(new Date(value));
const filterAlerts = () => activeFilter === "all" ? alerts : alerts.filter((alert) => alert.alertStatus === activeFilter);
const statusLabel = (status) => ({ new: "New", in_progress: "In progress", completed: "Completed" })[status] ?? "Updated";
const statusChip = (status) => ({ new: "chip--ok chip--pulse", in_progress: "chip--warn", completed: "" })[status] ?? "";

const requestJson = async (url, options) => {
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(typeof payload.message === "string" ? payload.message : `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
};

const resolveAlertEndpoint = async () => {
  if (alertEndpoint !== undefined) return alertEndpoint;
  const { inbox: mode } = await requestJson("/v1/driver/demo-config", { method: "GET" });
  if (mode !== "persistent" && mode !== "mock") throw new Error("The driver inbox mode is unavailable.");
  alertEndpoint = mode === "persistent" ? "/v1/driver/alerts" : "/v1/mock/driver/alerts";
  return alertEndpoint;
};

const setCounts = () => {
  const counts = { all: alerts.length, new: 0, in_progress: 0, completed: 0 };
  alerts.forEach((alert) => { counts[alert.alertStatus] += 1; });
  document.querySelector("#count-all").textContent = String(counts.all);
  document.querySelector("#count-new").textContent = String(counts.new);
  document.querySelector("#count-in-progress").textContent = String(counts.in_progress);
  document.querySelector("#count-completed").textContent = String(counts.completed);
};

const renderInbox = () => {
  const esc = TT.escape;
  const visibleAlerts = filterAlerts();
  alertList.replaceChildren(...visibleAlerts.map((alert) => {
    const item = alert.detectedItem;
    const card = document.createElement("article");
    card.className = "alert-row";
    card.innerHTML = `<img src="${esc(item.imageUrl)}" alt="${esc(item.imageAlt)}" loading="lazy">
      <div class="alert-row-main">
        <div class="alert-row-meta"><span class="chip ${statusChip(alert.alertStatus)}">${esc(statusLabel(alert.alertStatus))}</span><time>${esc(formatTime(alert.createdAt))}</time></div>
        <h3>${esc(displayValue(item.category))}</h3>
        <p>${esc(displayValue(item.colour))} · ${esc(TT.seatLabel(item.seatAreaHint))}</p>
        <small>${esc(alert.tripId)} · ${esc(alert.caseId)}</small>
      </div>
      <button class="btn btn--sm" type="button" data-alert-id="${esc(alert.alertId)}"><span>Review</span>${TT.icon("arrow-right", "icon--move")}</button>`;
    card.querySelector("button").disabled = openingAlert;
    return card;
  }));
  if (selectedAlertId === null && hasLoaded) {
    roleScreen.setStatus(alerts.length === 0 ? "No alerts" : "Inbox ready", alerts.length === 0 ? "neutral" : "active");
    if (visibleAlerts.length === 0) {
      const message = activeFilter === "all" ? "Alerts assigned to this vehicle will appear here." : "Choose another filter to see more alerts.";
      roleScreen.showNotice("empty", "No alerts here", message);
    } else {
      roleScreen.clearNotice("empty");
    }
  }
  setCounts();
};

const showNewBanner = (unreadCount) => {
  if (unreadCount <= previousUnreadCount) return;
  const newCount = unreadCount - previousUnreadCount;
  document.querySelector("#new-alert-message").textContent = `${newCount} new item ${newCount === 1 ? "alert is" : "alerts are"} assigned to your vehicle.`;
  document.querySelector("#new-alert-banner").hidden = false;
};

const loadSession = async () => {
  const session = await requestJson("/v1/mock/driver/session");
  document.querySelector("#driver-name").textContent = session.driver.name;
  vehicleLabel.textContent = session.vehicle.label;
  if (selectedAlertId === null) roleScreen.setContext("Vehicle", session.vehicle.label, null);
};

const loadAlerts = async () => {
  const version = ++inboxVersion;
  const payload = await requestJson(await resolveAlertEndpoint());
  if (version !== inboxVersion) return;
  alerts = payload.alerts;
  const unreadCount = alerts.filter((alert) => alert.readAt === null).length;
  showNewBanner(unreadCount);
  previousUnreadCount = unreadCount;
  hasLoaded = true;
  renderInbox();
};

const renderDetail = (alert) => {
  selectedAlertId = alert.alertId;
  const item = alert.detectedItem;
  const state = document.querySelector("#detail-state");
  state.textContent = statusLabel(alert.alertStatus);
  state.className = `chip ${statusChip(alert.alertStatus)}`;
  document.querySelector("#detail-time").textContent = `Alerted ${formatTime(alert.createdAt)}`;
  document.querySelector("#detail-trip").textContent = alert.tripId;
  document.querySelector("#alert-detail-heading").textContent = `${displayValue(item.colour)} ${displayValue(item.category)}`;
  document.querySelector("#detail-image").src = item.imageUrl;
  document.querySelector("#detail-image").alt = item.imageAlt;
  roleScreen.setContext("Seat location", TT.seatLabel(item.seatAreaHint), item.seatAreaHint);
  roleScreen.setStatus(statusLabel(alert.alertStatus), alert.alertStatus === "completed" ? "complete" : "active");
  document.querySelector("#detail-colour").textContent = displayValue(item.colour);
  document.querySelector("#detail-seat").textContent = TT.seatLabel(item.seatAreaHint);
  document.querySelector("#detail-case").textContent = alert.caseId;
  const actionAvailable = alert.allowedActions.length > 0;
  detailActions.hidden = !actionAvailable;
  detailActions.querySelectorAll("button").forEach((button) => { button.disabled = false; });
  const outcome = document.querySelector("#detail-outcome");
  outcome.hidden = actionAvailable;
  outcome.innerHTML = `${TT.icon("check")}<div><strong>Done</strong><p></p></div>`;
  outcome.querySelector("p").textContent = alert.outcomeMessage ?? "This alert is complete.";
  detail.hidden = false;
  inbox.hidden = true;
  roleScreen.clearNotice(null);
  detail.focus();
};

/** @param {object} alert */
const applyReturnedAlert = (alert) => {
  inboxVersion += 1;
  alerts = alerts.map((current) => current.alertId === alert.alertId ? alert : current);
  previousUnreadCount = alerts.filter((current) => current.readAt === null).length;
  renderInbox();
};

const openAlert = async (alertId) => {
  const url = `${await resolveAlertEndpoint()}/${encodeURIComponent(alertId)}`;
  const alert = await requestJson(url);
  const opened = alert.readAt === null ? await requestJson(`${url}/read`, { method: "POST" }) : alert;
  applyReturnedAlert(opened);
  renderDetail(opened);
};

const ACTION_TOASTS = { secure: ["Item secured. Thank you!", "shield-check"], no_item: ["Operations will review this alert.", "users"], ask_operations: ["Help request sent to operations.", "help"] };

const runAction = async (action) => {
  if (selectedAlertId === null) throw new Error("Open an alert before recording an action.");
  const alertId = selectedAlertId;
  detailActions.querySelectorAll("button").forEach((button) => { button.disabled = true; });
  try {
    const url = `${await resolveAlertEndpoint()}/${encodeURIComponent(alertId)}`;
    let alert;
    try {
      alert = await requestJson(`${url}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
    } catch (error) {
      if (error.status !== 409) throw error;
      alert = await requestJson(url);
      applyReturnedAlert(alert);
      if (selectedAlertId === alert.alertId) renderDetail(alert);
      TT.toast("This alert already has an update.", "info");
      return;
    }
    applyReturnedAlert(alert);
    if (selectedAlertId === alert.alertId) renderDetail(alert);
    const [message, iconName] = ACTION_TOASTS[action];
    TT.toast(message, iconName);
  } finally {
    detailActions.querySelectorAll("button").forEach((button) => { button.disabled = false; });
  }
};

alertList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-alert-id]");
  if (button === null || openingAlert) return;
  openingAlert = true;
  alertList.querySelectorAll("button").forEach((candidate) => { candidate.disabled = true; });
  roleScreen.showNotice("loading", "Opening alert", "");
  openAlert(button.dataset.alertId).catch((error) => {
    console.warn("Driver alert request failed", { alertId: button.dataset.alertId, error });
    roleScreen.showNotice("error", "Alert couldn’t be opened", "Try opening it again.");
  }).finally(() => {
    openingAlert = false;
    alertList.querySelectorAll("button").forEach((candidate) => { candidate.disabled = false; });
  });
});

detailActions.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (button === null || savingAction || selectedAlertId === null) return;
  savingAction = true;
  const alertId = selectedAlertId;
  roleScreen.showNotice("loading", "Saving update", "");
  runAction(button.dataset.action).catch((error) => {
    console.warn("Driver action request failed", { alertId, action: button.dataset.action, error });
    if (selectedAlertId === alertId) roleScreen.showNotice("error", "Update couldn’t be saved", "Try again.");
  }).finally(() => {
    savingAction = false;
    roleScreen.clearNotice("loading");
  });
});

filterButtons.forEach((button) => button.addEventListener("click", () => {
  activeFilter = button.dataset.filter;
  filterButtons.forEach((candidate) => candidate.setAttribute("aria-pressed", String(candidate === button)));
  renderInbox();
}));

const refreshButton = document.querySelector("#refresh-alerts");
const refreshInbox = async () => {
  roleScreen.showNotice("loading", "Checking for alerts", "");
  refreshButton.disabled = true;
  try {
    if (vehicleLabel.textContent === "") await loadSession();
    await loadAlerts();
  } catch (error) {
    console.warn("Driver inbox request failed", { error });
    if (!hasLoaded) roleScreen.setStatus("Inbox unavailable", "attention");
    roleScreen.showNotice("error", "Inbox couldn’t be refreshed", "Use Refresh alerts to try again.");
  } finally {
    roleScreen.clearNotice("loading");
    refreshButton.disabled = false;
  }
};

refreshButton.addEventListener("click", () => { void refreshInbox(); });
document.querySelector("#close-detail").addEventListener("click", () => {
  const previousAlert = selectedAlertId;
  detail.hidden = true;
  inbox.hidden = false;
  selectedAlertId = null;
  roleScreen.clearNotice(null);
  roleScreen.setContext("Vehicle", vehicleLabel.textContent, null);
  renderInbox();
  const previousButton = [...alertList.querySelectorAll("[data-alert-id]")].find((button) => button.dataset.alertId === previousAlert);
  (previousButton ?? refreshButton).focus();
});

roleScreen.setStatus("Checking alerts", "neutral");
roleScreen.setContext("Vehicle", "Checking assignment", null);
void refreshInbox();
window.setInterval(() => {
  loadAlerts().catch((error) => {
    console.warn("Driver inbox polling failed", { error });
    if (!hasLoaded) roleScreen.showNotice("error", "Inbox couldn’t be loaded", "Use Refresh alerts to try again.");
  });
}, POLL_INTERVAL_MS);
