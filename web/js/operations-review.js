import { bindDecisionForm } from "./operations-review/decision-form.js";
import { createMockReviewApi, demoReviewer } from "./operations-review/mock-api.js";
import { byId, renderCase, renderQueue } from "./operations-review/view.js";

/** @type {import("./operations-review/types.js").ReviewApi} */
const api = createMockReviewApi(window.sessionStorage, () => new Date().toISOString());

/** @type {readonly import("./operations-review/types.js").ReviewCase[]} */
let cases = [];

const decisionForm = bindDecisionForm(demoReviewer, async (id, payload) => {
  const updated = await api.submitDecision(id, payload);
  cases = cases.map((reviewCase) => reviewCase.id === id ? updated : reviewCase);
  renderQueue(cases, selectCase);
  renderCase(updated);
  return updated;
});

/** @param {string} id */
function selectCase(id) {
  if (decisionForm.isPending()) return;
  const selected = cases.find((reviewCase) => reviewCase.id === id);
  if (!selected) return;
  renderCase(selected);
  decisionForm.render(selected);
  byId("decision-feedback").textContent = `${selected.itemLabel}, ${selected.id} selected.`;
}

async function loadQueue() {
  cases = await api.listCases();
  const first = cases[0];
  if (!first) {
    byId("queue-feedback").textContent = "No cases in the review queue.";
    return;
  }
  renderQueue(cases, selectCase);
  selectCase(first.id);
  byId("queue-feedback").hidden = true;
  byId("review-workspace").hidden = false;
}

loadQueue().catch(() => {
  byId("queue-feedback").textContent = "The review queue could not be loaded.";
});
