"use strict";

const POLL_INTERVAL_MS = 15000;
const alertList = document.querySelector("#alert-list");
const emptyState = document.querySelector("#driver-empty");
const detail = document.querySelector("#alert-detail");
const detailActions = document.querySelector("#detail-actions");
const errorMessage = document.querySelector("#driver-error");
const filterButtons = [...document.querySelectorAll(".alert-filters button")];
let alerts = [];
let activeFilter = "all";
let selectedAlertId = null;
let previousUnreadCount = 0;
let hasLoaded = false;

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

const alertEndpoint = requestJson("/v1/driver/demo-config").then(({ inbox }) => {
  if (inbox === "persistent") return "/v1/driver/alerts";
  if (inbox === "mock") return "/v1/mock/driver/alerts";
  throw new Error("The driver inbox mode is unavailable.");
});

const setCounts = () => {
  const counts = { all: alerts.length, new: 0, in_progress: 0, completed: 0 };
  alerts.forEach((alert) => { counts[alert.alertStatus] += 1; });
  document.querySelector("#count-all").textContent = String(counts.all);
  document.querySelector("#count-new").textContent = String(counts.new);
  document.querySelector("#count-in-progress").textContent = String(counts.in_progress);
  document.querySelector("#count-completed").textContent = String(counts.completed);
};

const renderInbox = (animate = false) => {
  const esc = TT.escape;
  alertList.classList.toggle("no-anim", !animate);
  const visibleAlerts = filterAlerts();
  alertList.replaceChildren(...visibleAlerts.map((alert, index) => {
    const item = alert.detectedItem;
    const card = document.createElement("article");
    card.className = `alert-row glass ${alert.alertStatus === "new" ? "is-unread" : ""} ${alert.alertId === selectedAlertId ? "is-selected" : ""}`;
    card.style.setProperty("--i", String(index));
    card.innerHTML = `<img src="${esc(item.imageUrl)}" alt="${esc(item.imageAlt)}" loading="lazy">
      <div class="alert-row-main">
        <div class="alert-row-meta"><span class="chip ${statusChip(alert.alertStatus)}">${esc(statusLabel(alert.alertStatus))}</span><time>${esc(formatTime(alert.createdAt))}</time></div>
        <h2>${esc(displayValue(item.category))}</h2>
        <p>${esc(displayValue(item.colour))} · ${esc(TT.seatLabel(item.seatAreaHint))}</p>
        <small>Trip ${esc(alert.tripId)} · ${esc(alert.caseId)}</small>
      </div>
      <button class="btn btn--sm" type="button" data-alert-id="${esc(alert.alertId)}"><span>Review</span>${TT.icon("arrow-right", "icon--move")}</button>`;
    return card;
  }));
  emptyState.hidden = visibleAlerts.length !== 0;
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
  document.querySelector("#vehicle-label").textContent = session.vehicle.label;
};

const loadAlerts = async () => {
  const payload = await requestJson(await alertEndpoint);
  alerts = payload.alerts;
  const unreadCount = alerts.filter((alert) => alert.readAt === null).length;
  showNewBanner(unreadCount);
  previousUnreadCount = unreadCount;
  renderInbox(!hasLoaded);
  hasLoaded = true;
};

const renderDetail = (alert) => {
  selectedAlertId = alert.alertId;
  const item = alert.detectedItem;
  const state = document.querySelector("#detail-state");
  state.textContent = statusLabel(alert.alertStatus);
  state.className = `chip ${statusChip(alert.alertStatus)}`;
  document.querySelector("#detail-time").textContent = `Alerted ${formatTime(alert.createdAt)}`;
  document.querySelector("#detail-trip").textContent = `Trip ${alert.tripId} · ${alert.caseId}`;
  document.querySelector("#alert-detail-heading").textContent = `${displayValue(item.colour)} ${displayValue(item.category)}`;
  document.querySelector("#detail-image").src = item.imageUrl;
  document.querySelector("#detail-image").alt = item.imageAlt;
  document.querySelector("#detail-seat-map").innerHTML = TT.seatMap(item.seatAreaHint);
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
  const wasHidden = detail.hidden;
  detail.hidden = false;
  if (!wasHidden) TT.replay(detail, "pop");
  renderInbox();
  detail.focus({ preventScroll: window.innerWidth > 960 });
};

const openAlert = async (alertId) => {
  const alert = await requestJson(`${await alertEndpoint}/${encodeURIComponent(alertId)}`);
  if (alert.readAt === null) await requestJson(`${await alertEndpoint}/${encodeURIComponent(alertId)}/read`, { method: "POST" });
  await loadAlerts();
  const updatedAlert = alerts.find((candidate) => candidate.alertId === alertId);
  if (updatedAlert === undefined) throw new Error("The selected alert is no longer available.");
  renderDetail(updatedAlert);
};

const ACTION_TOASTS = { secure: ["Item secured. Thank you!", "shield-check"], no_item: ["Operations will review this alert.", "users"], ask_operations: ["Help request sent to operations.", "help"] };

const runAction = async (action) => {
  if (selectedAlertId === null) throw new Error("Open an alert before recording an action.");
  detailActions.querySelectorAll("button").forEach((button) => { button.disabled = true; });
  try {
    const url = `${await alertEndpoint}/${encodeURIComponent(selectedAlertId)}`;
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
      await loadAlerts();
      if (selectedAlertId === alert.alertId) renderDetail(alert);
      TT.toast("This alert already has an update.", "info");
      return;
    }
    await loadAlerts();
    if (selectedAlertId === alert.alertId) renderDetail(alert);
    const [message, iconName] = ACTION_TOASTS[action];
    TT.toast(message, iconName);
  } finally {
    detailActions.querySelectorAll("button").forEach((button) => { button.disabled = false; });
  }
};

alertList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-alert-id]");
  if (button === null) return;
  openAlert(button.dataset.alertId).catch((error) => { errorMessage.textContent = `We couldn’t open this alert: ${error.message}`; });
});

detailActions.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (button === null) return;
  runAction(button.dataset.action).catch((error) => {
    detailActions.querySelectorAll("button").forEach((candidate) => { candidate.disabled = false; });
    errorMessage.textContent = `We couldn’t save this update: ${error.message}`;
  });
});

filterButtons.forEach((button) => button.addEventListener("click", () => {
  activeFilter = button.dataset.filter;
  filterButtons.forEach((candidate) => candidate.classList.toggle("active", candidate === button));
  renderInbox(true);
}));

const refreshButton = document.querySelector("#refresh-alerts");
refreshButton.addEventListener("click", () => {
  TT.replay(refreshButton, "is-spinning");
  loadAlerts().then(() => TT.toast("Inbox refreshed.", "refresh")).catch((error) => { errorMessage.textContent = `We couldn’t refresh alerts: ${error.message}`; });
});
document.querySelector("#close-detail").addEventListener("click", () => { detail.hidden = true; selectedAlertId = null; renderInbox(); });

Promise.all([loadSession(), loadAlerts()]).catch((error) => {
  alertList.replaceChildren();
  errorMessage.textContent = `We couldn’t load your driver inbox: ${error.message}`;
});
window.setInterval(() => loadAlerts().catch((error) => { errorMessage.textContent = `We couldn’t refresh alerts: ${error.message}`; }), POLL_INTERVAL_MS);
