"use strict";

const roleScreen = (() => {
  const root = document.querySelector("[data-role-screen]");
  const content = root.querySelector("[data-screen-content]");
  const frame = document.createElement("template");
  frame.innerHTML = `
    <header class="role-heading">
      <div>
        <p class="eyebrow"></p>
        <h1 class="role-title" id="role-title"></h1>
        <p class="role-description"></p>
      </div>
      <span class="chip role-status" role="status"></span>
    </header>
    <div class="role-grid">
      <figure class="role-canvas role-panel">
        <div class="role-canvas-heading">
          <i data-icon="car"></i><h2>Vehicle cabin</h2>
        </div>
        <div class="role-map"></div>
        <figcaption class="role-context">
          <span data-context-label></span>
          <strong data-context-value></strong>
        </figcaption>
      </figure>
      <div class="role-workspace">
        <div class="role-notice" hidden>
          <span class="role-notice-icon" aria-hidden="true"></span>
          <div><strong data-notice-title></strong><p data-notice-message></p></div>
          <div class="role-skeleton" aria-hidden="true"><span></span><span></span></div>
        </div>
        <span class="visually-hidden" role="status" data-announcement></span>
      </div>
    </div>`;
  root.prepend(frame.content);
  const workspace = root.querySelector(".role-workspace");
  workspace.append(content);
  root.setAttribute("aria-labelledby", "role-title");
  root.querySelector(".role-heading .eyebrow").textContent = root.dataset.roleScreen;
  root.querySelector(".role-title").textContent = root.dataset.screenTitle;
  root.querySelector(".role-description").textContent = root.dataset.screenDescription;
  TT.hydrateIcons(root.querySelector(".role-canvas-heading"));

  const badge = root.querySelector(".role-status");
  const map = root.querySelector(".role-map");
  const contextLabel = root.querySelector("[data-context-label]");
  const contextValue = root.querySelector("[data-context-value]");
  const notice = root.querySelector(".role-notice");
  const noticeIcon = notice.querySelector(".role-notice-icon");
  const noticeTitle = notice.querySelector("[data-notice-title]");
  const noticeMessage = notice.querySelector("[data-notice-message]");
  const announcement = root.querySelector("[data-announcement]");
  const stateIcons = { loading: "clock", empty: "search", error: "shield-alert" };
  let currentNotice = null;
  let seat = null;
  map.innerHTML = TT.seatMap(seat);

  /** @param {string} label @param {"neutral"|"active"|"attention"|"complete"} tone */
  const setStatus = (label, tone) => {
    badge.dataset.tone = tone;
    badge.textContent = label;
  };

  /** @param {string} label @param {string} value @param {string|null} seatHint */
  const setContext = (label, value, seatHint) => {
    contextLabel.textContent = label;
    contextValue.textContent = value;
    if (seatHint !== seat) {
      seat = seatHint;
      map.innerHTML = TT.seatMap(seatHint);
    }
  };

  /** @param {"loading"|"empty"|"error"} kind @param {string} title @param {string} message */
  const showNotice = (kind, title, message) => {
    if (currentNotice === kind && noticeTitle.textContent === title && noticeMessage.textContent === message) return;
    currentNotice = kind;
    notice.dataset.state = kind;
    noticeIcon.innerHTML = TT.icon(stateIcons[kind]);
    noticeTitle.textContent = title;
    noticeMessage.textContent = message;
    notice.hidden = false;
    announcement.textContent = [title, message].filter(Boolean).join(". ");
  };

  /** @param {"loading"|"empty"|"error"|null} kind */
  const clearNotice = (kind) => {
    if (kind !== null && currentNotice !== kind) return;
    currentNotice = null;
    notice.hidden = true;
    announcement.textContent = "";
  };

  return { setStatus, setContext, showNotice, clearNotice };
})();
