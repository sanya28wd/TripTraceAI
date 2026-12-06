import { bindDecisionForm } from "./operations-review/decision-form.js";
import { createLiveReviewApi } from "./operations-review/live-api.js";
import { byId, renderCase, renderQueue } from "./operations-review/view.js";

const api = createLiveReviewApi();

/** @type {readonly import("./operations-review/types.js").ReviewCase[]} */
let cases = [];
/** @type {string | null} */
let selectedId = null;

const decisionForm = bindDecisionForm("demo-reviewer", async (id, payload) => {
  const updated = await api.submitDecision(id, payload);
  cases = cases.map((reviewCase) => reviewCase.id === id ? updated : reviewCase);
  renderQueue(cases, selectCase);
  renderCase(updated);
  return updated;
});

/** @param {string} id */
function selectCase(id) {
  if (decisionForm.isPending() || selectedId === id) return;
  const selected = cases.find((reviewCase) => reviewCase.id === id);
  if (!selected) return;
  selectedId = selected.id;
  renderCase(selected);
  decisionForm.render(selected);
  byId("decision-feedback").textContent = `${selected.itemLabel}, ${selected.id} selected.`;
}

async function loadQueue() {
  const feedback = byId("queue-feedback");
  const loading = byId("queue-loading");
  const error = byId("queue-error");
  const errorTitle = byId("queue-error-title");
  const empty = byId("queue-empty");
  const workspace = byId("review-workspace");
  const retry = byId("queue-retry");
  const retrying = document.activeElement === retry;
  loading.hidden = false;
  error.hidden = true;
  errorTitle.textContent = "";
  empty.hidden = true;
  workspace.hidden = true;
  feedback.textContent = "Loading review cases…";

  try {
    cases = await api.listCases();
    const first = cases[0];
    if (!first) {
      empty.hidden = false;
      feedback.textContent = "No cases in the review queue.";
      if (retrying) byId("queue-empty-title").focus();
      return;
    }
    renderQueue(cases, selectCase);
    selectedId = null;
    selectCase(first.id);
    workspace.hidden = false;
    feedback.textContent = `${cases.length} review cases loaded.`;
    if (retrying) byId("review-queue").querySelector("button")?.focus();
  } catch (cause) {
    feedback.textContent = "";
    error.hidden = false;
    errorTitle.textContent = cause instanceof Error ? cause.message : "The review queue could not be loaded";
    if (retrying) retry.focus();
  } finally {
    loading.hidden = true;
  }
}

byId("queue-retry").addEventListener("click", loadQueue);
void loadQueue();
