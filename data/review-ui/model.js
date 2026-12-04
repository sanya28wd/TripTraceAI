// @ts-check

/** @typedef {[number, number, number, number]} Box */
/** @typedef {{x: number, y: number}} Point */
/** @typedef {{id: string, category: string|null, box: Box, color: string, description: string}} Annotation */
/** @typedef {'pending'|'draft'|'approved'|'deferred'|'excluded'|'no_target'} Status */
/** @typedef {{task_id: string, version: number, status: Status, reviewer: string, note: string, annotations: Annotation[], confirmed_no_target: boolean, updated_at: string|null}} Review */
/** @typedef {{label: string, visibility: string, description: string, color: string|null}} Prediction */
/** @typedef {{id: string, image: string, source_image: string, sha256: string, width: number, height: number, source_box: Box, capture_group: string, proposed_category: string|null, context_prediction: Prediction, crop_prediction: Prediction, review_reasons: string[], assistant_review: {category: string|null, status: string, reviewer_kind: string|null}, review: Review}} Task */

/** @type {Record<string, string>} */
export const categoryNames = Object.freeze({smartphone: 'Phone', laptop: 'Laptop', suitcase: 'Suitcase', wallet: 'Wallet', backpack: 'Backpack', clothing: 'Loose clothing', keys: 'Keys', glasses: 'Glasses', handbag: 'Handbag / tote', other_portable_item: 'Other portable item', unknown: 'Unknown'});
/** @type {Record<Status, string>} */
export const statusNames = Object.freeze({pending: 'Not reviewed', draft: 'Draft saved', approved: 'Approved', deferred: 'Cannot identify', excluded: 'Excluded', no_target: 'No target object'});

/** @param {number} value @param {number} low @param {number} high @returns {number} */
export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** @param {Box} box @param {number} width @param {number} height @returns {string|null} */
export const boxError = (box, width, height) => box.every(Number.isInteger) && box[0] >= 0 && box[1] >= 0 && box[2] <= width && box[3] <= height && box[2] > box[0] && box[3] > box[1] ? null : `Keep the box inside ${width} × ${height} pixels, with positive width and height.`;

/** @param {Box} box @param {Point} delta @param {number} width @param {number} height @returns {Box} */
export const moveBox = (box, delta, width, height) => {
  const x = clamp(Math.round(box[0] + delta.x), 0, width - (box[2] - box[0]));
  const y = clamp(Math.round(box[1] + delta.y), 0, height - (box[3] - box[1]));
  return [x, y, x + box[2] - box[0], y + box[3] - box[1]];
};

/** @param {Box} box @param {string} handle @param {Point} point @param {number} width @param {number} height @returns {Box} */
export const resizeBox = (box, handle, point, width, height) => {
  const [left, top, right, bottom] = box;
  return [handle.includes('w') ? clamp(Math.round(point.x), 0, right - 1) : left,
    handle.includes('n') ? clamp(Math.round(point.y), 0, bottom - 1) : top,
    handle.includes('e') ? clamp(Math.round(point.x), left + 1, width) : right,
    handle.includes('s') ? clamp(Math.round(point.y), top + 1, height) : bottom];
};

/** @param {Point} start @param {Point} end @param {number} width @param {number} height @returns {Box|null} */
export const drawBox = (start, end, width, height) => {
  /** @type {Box} */
  const box = [clamp(Math.round(Math.min(start.x, end.x)), 0, width), clamp(Math.round(Math.min(start.y, end.y)), 0, height),
    clamp(Math.round(Math.max(start.x, end.x)), 0, width), clamp(Math.round(Math.max(start.y, end.y)), 0, height)];
  return boxError(box, width, height) === null ? box : null;
};

/** @param {Task} task @returns {boolean} */
export const needsAttention = (task) => task.review_reasons.some((reason) => /uncertain|unknown|tiny|disagree/.test(reason)) || Math.min(task.source_box[2] - task.source_box[0], task.source_box[3] - task.source_box[1]) < 24;

/** @param {Task} task @returns {number} */
export const priority = (task) => (task.review.annotations.some((box) => box.category === 'smartphone' || box.category === 'wallet') ? 100 : 0) + (Math.min(task.source_box[2] - task.source_box[0], task.source_box[3] - task.source_box[1]) < 24 ? 80 : 0) + (needsAttention(task) ? 40 : 0);

/** @param {Task} task @param {string} status @param {string} category @param {boolean} attention @param {string} query @returns {boolean} */
export const matchesFilters = (task, status, category, attention, query) => {
  const statusMatch = status === 'all' || (status === 'unreviewed' ? ['pending', 'draft'].includes(task.review.status) : task.review.status === status);
  const labels = task.review.annotations.map((annotation) => annotation.category);
  const categoryMatch = category === 'all' || (category === 'unknown' ? labels.length > 0 && labels.every((label) => label === null) : labels.includes(category));
  const searchable = [task.id, ...labels, task.context_prediction.description, task.crop_prediction.description, task.review.note].join(' ').toLowerCase();
  return statusMatch && categoryMatch && (!attention || needsAttention(task)) && searchable.includes(query.trim().toLowerCase());
};

/** @param {Task[]} tasks @returns {{reviewed: number, approved: number, deferred: number, total: number}} */
export const progress = (tasks) => ({total: tasks.length, reviewed: tasks.filter((task) => ['approved', 'deferred', 'excluded', 'no_target'].includes(task.review.status)).length,
  approved: tasks.filter((task) => task.review.status === 'approved').length, deferred: tasks.filter((task) => task.review.status === 'deferred').length});
