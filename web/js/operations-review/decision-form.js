import { requiresVerification } from "./policy.js";
import { byId, elementWithText, formatDate, statuses } from "./view.js";

/** @typedef {import("./types.js").ReviewCase} ReviewCase */
/** @typedef {import("./types.js").ReviewerAction} ReviewerAction */
/** @typedef {import("./types.js").ReviewerDecisionPayload} ReviewerDecisionPayload */

/** @type {Readonly<Record<ReviewerAction, {label: string, placeholder: string}>>} */
const actions = {
  ACCEPT_CANDIDATE: { label: "Candidate accepted", placeholder: "Describe the evidence supporting acceptance." },
  REQUEST_CLARIFICATION: { label: "Clarification requested", placeholder: "Write the safe detail the passenger should provide." },
  CLOSE_CASE: { label: "Case closed", placeholder: "Explain why this case can be closed." },
};

/** @param {string} value @returns {value is ReviewerAction} */
function isAction(value) {
  return Object.hasOwn(actions, value);
}

/** @param {HTMLSelectElement | HTMLTextAreaElement} field @param {string} message */
function showValidation(field, message) {
  const error = byId(`${field.id}-error`);
  error.textContent = message;
  error.hidden = message === "";
  if (message) field.setAttribute("aria-invalid", "true");
  else field.removeAttribute("aria-invalid");
}

/** @param {string} reviewerId
 * @param {(id: string, payload: ReviewerDecisionPayload) => Promise<ReviewCase>} submitDecision */
export function bindDecisionForm(reviewerId, submitDecision) {
  const form = byId("decision-form");
  const action = byId("decision-action");
  const note = byId("decision-note");
  const confirmation = byId("handover-confirmation");
  const submit = byId("decision-submit");
  const fieldset = form.querySelector("fieldset");
  if (!(form instanceof HTMLFormElement) || !(action instanceof HTMLSelectElement) ||
      !(note instanceof HTMLTextAreaElement) || !(confirmation instanceof HTMLInputElement) ||
      !(submit instanceof HTMLButtonElement) || !fieldset) {
    throw new Error("Operations review decision controls are missing.");
  }

  /** @type {ReviewCase | null} */
  let currentCase = null;
  let pending = false;

  const syncGuard = () => {
    const needsConfirmation = currentCase !== null && requiresVerification(currentCase) && action.value === "ACCEPT_CANDIDATE";
    byId("handover-guard").hidden = !needsConfirmation;
    confirmation.required = needsConfirmation;
    submit.disabled = needsConfirmation && !confirmation.checked;
  };

  /** @param {ReviewCase} reviewCase */
  const render = (reviewCase) => {
    currentCase = reviewCase;
    form.reset();
    note.placeholder = "";
    showValidation(action, "");
    showValidation(note, "");
    byId("decision-error").textContent = "";
    form.hidden = ["CLOSED", "NEEDS_CLARIFICATION", "CANDIDATE_CONFIRMED"].includes(reviewCase.status);
    byId("decision-closed").hidden = !form.hidden;
    byId("decision-closed").textContent = statuses[reviewCase.status].label;
    const acceptOption = action.querySelector('option[value="ACCEPT_CANDIDATE"]');
    if (acceptOption instanceof HTMLOptionElement) acceptOption.disabled = reviewCase.status === "CANDIDATE_CONFIRMED";
    syncGuard();
    renderAudit(reviewCase);
  };

  action.addEventListener("change", () => {
    confirmation.checked = false;
    note.placeholder = isAction(action.value) ? actions[action.value].placeholder : "";
    showValidation(action, "");
    syncGuard();
  });
  note.addEventListener("input", () => showValidation(note, ""));
  confirmation.addEventListener("change", syncGuard);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending || !currentCase || currentCase.status === "CLOSED") return;

    const selectedAction = action.value;
    const safeNote = note.value.trim();
    showValidation(action, isAction(selectedAction) ? "" : "Choose a reviewer action.");
    showValidation(note, safeNote.length >= 10 ? "" : "Enter at least 10 characters in the reviewer note.");
    if (!isAction(selectedAction)) {
      action.focus();
      return;
    }
    if (safeNote.length < 10) {
      note.focus();
      return;
    }
    if (confirmation.required && !confirmation.checked) {
      confirmation.focus();
      return;
    }

    pending = true;
    fieldset.disabled = true;
    submit.textContent = "Recording decision…";
    byId("decision-error").textContent = "";
    const feedback = byId("decision-feedback");
    feedback.textContent = "Recording decision.";
    try {
      const updated = await submitDecision(currentCase.id, {
        action: selectedAction, note: safeNote, handoverVerified: confirmation.required && confirmation.checked, reviewerId,
      });
      render(updated);
      feedback.textContent = `${actions[selectedAction].label} for ${updated.id}. ${statuses[updated.status].label}.`;
    } catch (error) {
      feedback.textContent = "";
      byId("decision-error").textContent = error instanceof Error ? error.message : "The decision could not be recorded.";
    } finally {
      pending = false;
      fieldset.disabled = false;
      submit.textContent = "Record decision";
      if (form.hidden) byId("case-title").focus();
      else if (document.activeElement === document.body) action.focus();
    }
  });

  return { render, isPending: () => pending };
}

/** @param {ReviewCase} reviewCase */
function renderAudit(reviewCase) {
  byId("audit-empty").hidden = reviewCase.audit.length > 0;
  byId("audit-list").replaceChildren(...[...reviewCase.audit].reverse().map((entry) => {
    const item = document.createElement("li");
    const label = elementWithText("strong", actions[entry.action].label);
    const time = elementWithText("time", formatDate(entry.timestamp));
    time.dateTime = entry.timestamp;
    const meta = elementWithText("p", `${entry.actor} · `);
    meta.className = "muted";
    meta.append(time);
    item.append(label, meta, elementWithText("p", entry.note));
    if (entry.handoverVerified) {
      const verified = elementWithText("p", "Ownership and handover eligibility verified");
      verified.dataset.tone = "ok";
      item.append(verified);
    }
    return item;
  }));
}
