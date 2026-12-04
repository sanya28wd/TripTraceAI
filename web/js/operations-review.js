import { createMockReviewApi } from "./operations-review/mock-api.js";
import { byId, renderCase, renderQueue } from "./operations-review/view.js";

/** @type {import("./operations-review/types.js").ReviewApi} */
const api = createMockReviewApi(window.sessionStorage, () => new Date().toISOString());

async function loadQueue() {
  const cases = await api.listCases();
  const first = cases[0];
  if (!first) {
    byId("queue-feedback").textContent = "No cases in the review queue.";
    return;
  }
  renderQueue(cases, (id) => {
    const selected = cases.find((reviewCase) => reviewCase.id === id);
    if (selected) renderCase(selected);
  });
  renderCase(first);
  byId("queue-feedback").hidden = true;
  byId("review-workspace").hidden = false;
}

loadQueue().catch(() => {
  byId("queue-feedback").textContent = "The review queue could not be loaded.";
});
