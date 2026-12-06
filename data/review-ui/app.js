// @ts-check
import {categoryNames, statusNames, clamp, boxError, moveBox, resizeBox, drawBox, needsAttention, priority, matchesFilters, progress} from './model.js';

/** @typedef {import('./model.js').Task} Task */
/** @typedef {import('./model.js').Review} Review */
/** @typedef {import('./model.js').Annotation} Annotation */
/** @typedef {import('./model.js').Box} Box */
/** @typedef {import('./model.js').Point} Point */
/** @typedef {import('./model.js').Status} Status */
/** @typedef {{dataset_id: string, dataset_name: string, categories: string[], tasks: Task[]}} Snapshot */
/** @typedef {{kind: 'move'|'resize'|'draw', annotationId: string, start: Point, original: Box, handle: string, pointerId: number}} Drag */

/** @param {string} id @returns {HTMLElement} */
const element = (id) => {
  const found = document.getElementById(id);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing interface element: ${id}`);
  return found;
};
/** @param {string} id @returns {HTMLInputElement} */
const input = (id) => /** @type {HTMLInputElement} */ (element(id));
/** @param {string} id @returns {HTMLSelectElement} */
const select = (id) => /** @type {HTMLSelectElement} */ (element(id));
/** @param {string} id @returns {HTMLTextAreaElement} */
const textarea = (id) => /** @type {HTMLTextAreaElement} */ (element(id));

class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) { super(message); this.status = status; }
}

/** @param {string} path @param {RequestInit} options @returns {Promise<unknown>} */
async function requestJson(path, options) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let response;
    try {
      response = await fetch(path, {...options, signal: AbortSignal.timeout(8000)});
    } catch (error) {
      if (attempt === 3 || !(error instanceof TypeError || error instanceof DOMException)) throw error;
      console.warn({event: 'review_request_retry', path, attempt, error: String(error)});
      await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      continue;
    }
    const raw = await response.text();
    /** @type {unknown} */
    let payload;
    try { payload = JSON.parse(raw); } catch (error) {
      throw new Error(`The review server returned an unreadable response (HTTP ${response.status}). ${String(error)}`);
    }
    if (response.ok) return payload;
    const message = typeof payload === 'object' && payload !== null && 'error' in payload ? String(payload.error) : raw;
    if ([502, 503, 504].includes(response.status) && attempt < 3) {
      console.warn({event: 'review_request_retry', path, attempt, status: response.status});
      await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      continue;
    }
    throw new HttpError(response.status, message);
  }
  throw new Error('The review request did not complete. Reload the case before saving again.');
}

/** @returns {Promise<void>} */
async function start() {
  /** @type {Task[]} */ let tasks = [];
  /** @type {string[]} */ let categories = [];
  /** @type {Task|null} */ let current = null;
  /** @type {Review|null} */ let review = null;
  /** @type {HTMLImageElement|null} */ let sourceImage = null;
  /** @type {Drag|null} */ let drag = null;
  let selectedId = '';
  let dirty = false;
  let busy = false;
  let drawing = false;
  let scale = 1;
  const stage = element('stage');
  const inner = element('stage-inner');
  const stageSvg = document.querySelector('#image-svg');
  const stageImage = document.querySelector('#source-image');
  const stageBoxes = document.querySelector('#boxes');
  if (!(stageSvg instanceof SVGSVGElement) || !(stageImage instanceof SVGImageElement) || !(stageBoxes instanceof SVGGElement)) {
    throw new Error('Missing image review controls.');
  }
  const svg = stageSvg, imageNode = stageImage, boxesNode = stageBoxes;
  const canvas = /** @type {HTMLCanvasElement} */ (element('crop'));
  const drawingContext = canvas.getContext('2d');
  if (drawingContext === null) throw new Error('Your browser does not support the object preview.');
  const context = drawingContext;
  const coordinateIds = ['x1', 'y1', 'x2', 'y2'];

  /** @param {unknown} error @returns {void} */
  function showError(error) {
    const banner = element('error');
    banner.hidden = false;
    banner.replaceChildren(document.createTextNode(error instanceof Error ? error.message : String(error)));
    if (error instanceof HttpError && error.status === 409) {
      const button = document.createElement('button');
      button.className = 'button secondary';
      button.textContent = 'Reload saved case';
      button.addEventListener('click', () => void reloadSaved().catch(showError));
      banner.append(document.createTextNode(' '), button);
    }
    console.error({event: 'review_ui_error', error: String(error)});
  }

  /** @returns {Task[]} */
  function visibleTasks() {
    return tasks.filter((task) => matchesFilters(task, select('status-filter').value, select('category-filter').value,
      input('attention-filter').checked, input('search').value)).sort((first, second) => priority(second) - priority(first) || first.id.localeCompare(second.id));
  }

  /** @returns {Annotation|null} */
  function selectedAnnotation() { return review?.annotations.find((annotation) => annotation.id === selectedId) ?? null; }

  /** @returns {void} */
  function renderQueue() {
    const totals = progress(tasks);
    element('progress-text').textContent = `${totals.reviewed} / ${totals.total} reviewed`;
    element('progress-detail').textContent = `${totals.approved} approved · ${totals.deferred} cannot identify`;
    const progressElement = /** @type {HTMLProgressElement} */ (element('progress'));
    progressElement.max = totals.total;
    progressElement.value = totals.reviewed;
    const visible = visibleTasks();
    element('queue-count').textContent = `${visible.length} cases · attention first`;
    const list = element('task-list');
    list.replaceChildren();
    for (const task of visible) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `task-card${current?.id === task.id ? ' active' : ''}`;
      button.dataset.status = task.review.status;
      button.setAttribute('role', 'listitem');
      button.setAttribute('aria-label', `${task.id}, ${statusNames[task.review.status]}`);
      const thumb = document.createElement('img');
      thumb.src = `/api/image/${encodeURIComponent(task.id)}`;
      thumb.alt = '';
      thumb.loading = 'lazy';
      const text = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = task.id;
      const detail = document.createElement('small');
      const category = task.review.annotations[0]?.category;
      detail.textContent = `${category ? categoryNames[category] : 'Needs a category'} · ${statusNames[task.review.status]}`;
      text.append(title, detail);
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      button.append(thumb, text, dot);
      button.addEventListener('click', () => void navigate(task.id).catch(showError));
      list.append(button);
    }
    if (visible.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted small';
      empty.textContent = 'No cases match these filters. Choose All cases to revisit decisions.';
      list.append(empty);
    }
  }

  /** @returns {void} */
  function renderStatus() {
    const badge = element('decision-status');
    badge.textContent = dirty ? 'Unsaved edits' : review ? statusNames[review.status] : 'No case selected';
    badge.className = `badge ${dirty ? 'draft' : review?.status ?? ''}`;
    element('save-status').textContent = busy ? 'Saving…' : dirty ? 'Edits save as a draft when you switch cases.' : review?.updated_at ? `Saved ${new Date(review.updated_at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})} · version ${review.version}` : 'No decision saved for this case yet.';
    for (const id of ['approve', 'defer', 'exclude', 'draw', 'restore', 'delete-box', 'previous', 'next']) {
      /** @type {HTMLButtonElement} */ (element(id)).disabled = busy || current === null;
    }
    for (const id of ['restore', 'delete-box']) /** @type {HTMLButtonElement} */ (element(id)).disabled = busy || selectedAnnotation() === null;
    const visible = visibleTasks();
    const position = visible.findIndex((task) => task.id === current?.id);
    /** @type {HTMLButtonElement} */ (element('previous')).disabled = busy || position <= 0;
    /** @type {HTMLButtonElement} */ (element('next')).disabled = busy || position >= visible.length - 1;
    for (const node of element('annotation-form').querySelectorAll('input,select,textarea')) /** @type {HTMLInputElement} */ (node).disabled = busy || selectedAnnotation() === null;
    input('reviewer').disabled = busy;
    textarea('note').disabled = busy;
    input('confirm-no-target').disabled = busy;
    /** @type {HTMLButtonElement} */ (element('no-target')).disabled = busy || current === null || !input('confirm-no-target').checked;
  }

  /** @param {string} name @param {Record<string, string|number>} attributes @returns {SVGElement} */
  function svgElement(name, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    return node;
  }

  /** @returns {void} */
  function renderBoxes() {
    boxesNode.replaceChildren();
    if (current === null || review === null) return;
    if (input('show-source').checked) {
      const box = current.source_box;
      boxesNode.append(svgElement('rect', {x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1], fill: 'none', stroke: '#fff', 'stroke-width': 1.5 / scale, 'stroke-dasharray': `${5 / scale} ${4 / scale}`, 'pointer-events': 'none'}));
    }
    for (const [index, annotation] of review.annotations.entries()) {
      const [left, top, right, bottom] = annotation.box;
      const chosen = annotation.id === selectedId;
      const color = chosen ? '#7dffb5' : '#ffdd68';
      const rectangle = svgElement('rect', {x: left, y: top, width: right - left, height: bottom - top, fill: '#81ffc510', stroke: color, 'stroke-width': 2 / scale, 'data-box': annotation.id, class: 'box-shape'});
      boxesNode.append(rectangle);
      const text = svgElement('text', {x: left, y: Math.max(13 / scale, top - 6 / scale), fill: color, stroke: '#102319', 'stroke-width': 3 / scale, 'paint-order': 'stroke', 'font-size': 12 / scale, 'font-family': 'system-ui', 'pointer-events': 'none'});
      text.textContent = `${index + 1} · ${annotation.category ? categoryNames[annotation.category] : 'Choose category'}`;
      boxesNode.append(text);
      if (chosen) {
        /** @type {[string, number, number][]} */
        const handles = [['nw', left, top], ['n', (left + right) / 2, top], ['ne', right, top], ['e', right, (top + bottom) / 2], ['se', right, bottom], ['s', (left + right) / 2, bottom], ['sw', left, bottom], ['w', left, (top + bottom) / 2]];
        for (const [handle, x, y] of handles) boxesNode.append(svgElement('rect', {x: x - 4 / scale, y: y - 4 / scale, width: 8 / scale, height: 8 / scale, fill: color, stroke: '#17402a', 'stroke-width': 1 / scale, 'data-box': annotation.id, 'data-handle': handle, class: 'resize-handle'}));
      }
    }
  }

  /** @returns {void} */
  function renderCrop() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    const annotation = selectedAnnotation();
    if (annotation === null || sourceImage === null || !sourceImage.complete || current === null) {
      element('crop-size').textContent = 'Select a box to inspect it.';
      return;
    }
    const [left, top, right, bottom] = annotation.box;
    const margin = Math.max(2, Math.max(right - left, bottom - top) * 0.06);
    const x = Math.max(0, left - margin), y = Math.max(0, top - margin);
    const width = Math.min(current.width, right + margin) - x, height = Math.min(current.height, bottom + margin) - y;
    const factor = Math.min(canvas.width / width, canvas.height / height);
    context.imageSmoothingEnabled = !input('pixel-view').checked;
    context.drawImage(sourceImage, x, y, width, height, (canvas.width - width * factor) / 2, (canvas.height - height * factor) / 2, width * factor, height * factor);
    element('crop-size').textContent = `Selected box: ${right - left} × ${bottom - top} source pixels${Math.min(right - left, bottom - top) < 24 ? ' · very small object' : ''}`;
  }

  /** @returns {void} */
  function renderEditor() {
    const annotation = selectedAnnotation();
    const boxList = element('box-list');
    boxList.replaceChildren();
    for (const [index, box] of (review?.annotations ?? []).entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `box-chip${selectedId === box.id ? ' selected' : ''}`;
      button.textContent = `${index + 1} · ${box.category ? categoryNames[box.category] : 'Unlabelled'}`;
      button.addEventListener('click', () => { selectedId = box.id; renderEditor(); renderBoxes(); });
      boxList.append(button);
    }
    for (const node of element('annotation-form').querySelectorAll('input,select,textarea')) /** @type {HTMLInputElement} */ (node).disabled = busy || annotation === null;
    select('category').value = annotation?.category ?? '';
    input('color').value = annotation?.color ?? '';
    textarea('description').value = annotation?.description ?? '';
    for (const [index, id] of coordinateIds.entries()) {
      input(id).value = annotation === null ? '' : String(annotation.box[index]);
      input(id).max = String(index % 2 === 0 ? current?.width ?? 0 : current?.height ?? 0);
      input(id).setCustomValidity('');
    }
    renderCrop();
  }

  /** @returns {void} */
  function setDirty() { dirty = true; renderStatus(); }

  /** @param {Annotation} updated @returns {void} */
  function replaceAnnotation(updated) {
    if (review === null) return;
    review = {...review, annotations: review.annotations.map((annotation) => annotation.id === updated.id ? updated : annotation)};
    setDirty();
    renderBoxes();
    renderCrop();
  }

  /** @returns {void} */
  function resizeStage() {
    if (current === null) return;
    const zoom = Number(input('zoom').value) / 100;
    const base = Math.min(stage.clientWidth - 24, current.width);
    scale = base * zoom / current.width;
    const width = current.width * scale, height = current.height * scale;
    const outerWidth = Math.max(width + 24, stage.clientWidth), outerHeight = Math.max(height + 24, stage.clientHeight);
    inner.style.width = `${outerWidth}px`;
    inner.style.height = `${outerHeight}px`;
    svg.style.left = `${(outerWidth - width) / 2}px`;
    svg.style.top = `${(outerHeight - height) / 2}px`;
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    element('zoom-label').textContent = `${Math.round(zoom * 100)}%`;
    renderBoxes();
  }

  /** @returns {void} */
  function centerSelected() {
    const annotation = selectedAnnotation();
    if (annotation === null || current === null) return;
    const outerWidth = Math.max(current.width * scale + 24, stage.clientWidth);
    const outerHeight = Math.max(current.height * scale + 24, stage.clientHeight);
    stage.scrollLeft = (outerWidth - current.width * scale) / 2 + (annotation.box[0] + annotation.box[2]) / 2 * scale - stage.clientWidth / 2;
    stage.scrollTop = (outerHeight - current.height * scale) / 2 + (annotation.box[1] + annotation.box[3]) / 2 * scale - stage.clientHeight / 2;
  }

  /** @param {string} id @returns {void} */
  function openCase(id) {
    const task = tasks.find((entry) => entry.id === id);
    if (task === undefined) throw new Error(`Case not found: ${id}`);
    current = task;
    review = structuredClone(task.review);
    selectedId = review.annotations[0]?.id ?? '';
    dirty = false;
    drawing = false;
    drag = null;
    input('zoom').value = '100';
    input('confirm-no-target').checked = false;
    textarea('note').value = review.note;
    element('case-title').textContent = task.id;
    element('case-position').textContent = `OBJECT ${tasks.indexOf(task) + 1} OF ${tasks.length}`;
    element('image-size').textContent = `${task.width} × ${task.height} source image`;
    element('empty-state').hidden = true;
    svg.classList.remove('drawing');
    element('draw').setAttribute('aria-pressed', 'false');
    svg.setAttribute('viewBox', `0 0 ${task.width} ${task.height}`);
    imageNode.setAttribute('width', String(task.width));
    imageNode.setAttribute('height', String(task.height));
    const imageUrl = `/api/image/${encodeURIComponent(task.id)}`;
    imageNode.setAttribute('href', imageUrl);
    sourceImage = new Image();
    const loadingImage = sourceImage;
    loadingImage.addEventListener('load', () => { if (sourceImage === loadingImage) renderCrop(); });
    loadingImage.addEventListener('error', () => showError(new Error('The source image could not load. Reload this case before reviewing it.')));
    loadingImage.src = imageUrl;
    const predictions = element('predictions');
    predictions.replaceChildren();
    for (const [title, prediction] of [['Full-image model', task.context_prediction], ['Crop model', task.crop_prediction]]) {
      const row = document.createElement('div');
      row.className = 'prediction-note';
      const heading = document.createElement('strong');
      const item = /** @type {import('./model.js').Prediction} */ (prediction);
      heading.textContent = `${title}: ${categoryNames[item.label] ?? item.label} · ${item.visibility}`;
      const description = document.createElement('p');
      description.textContent = item.description;
      row.append(heading, description);
      predictions.append(row);
    }
    if (task.assistant_review.category !== null) {
      const note = document.createElement('p');
      note.className = 'prediction-note';
      note.textContent = `Earlier AI visual review: ${categoryNames[task.assistant_review.category]}. Your own decision is still required.`;
      predictions.append(note);
    }
    renderQueue(); renderEditor(); resizeStage(); renderStatus();
  }

  /** @returns {Box} */
  function editorBox() {
    return /** @type {Box} */ (coordinateIds.map((field) => input(field).valueAsNumber));
  }

  /** @param {() => Promise<void>} work @returns {Promise<void>} */
  async function withReviewOperation(work) {
    if (busy || drag !== null) return;
    busy = true;
    renderStatus();
    try { await work(); } finally { busy = false; renderStatus(); }
  }

  /** @param {Status} status @returns {Promise<void>} */
  async function persist(status) {
    if (current === null || review === null) return;
    const annotation = selectedAnnotation();
    if (status !== 'no_target' && annotation !== null) {
      const box = editorBox();
      const error = boxError(box, current.width, current.height);
      if (error !== null) throw new Error(error);
      if (box.some((value, index) => value !== annotation.box[index])) replaceAnnotation({...annotation, box});
    }
    if (status !== 'draft' && !input('reviewer').value.trim()) { input('reviewer').focus(); throw new Error('Enter your reviewer name before saving a decision.'); }
    if (status === 'approved' && (!review.annotations.length || review.annotations.some((annotation) => annotation.category === null))) throw new Error('Select a category for every box before approving.');
    if (status === 'excluded' && !textarea('note').value.trim()) { textarea('note').focus(); throw new Error('Add a short reason for excluding this image.'); }
    const command = {request_id: crypto.randomUUID(), expected_version: review.version, status,
      reviewer: input('reviewer').value, note: textarea('note').value,
      annotations: status === 'no_target' ? [] : review.annotations, confirmed_no_target: status === 'no_target' && input('confirm-no-target').checked};
    const saved = /** @type {Review} */ (await requestJson(`/api/review/${encodeURIComponent(current.id)}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(command)}));
    if (saved.task_id !== current.id || saved.version <= review.version) throw new Error('The save response does not match this case. Reload the saved case before continuing.');
    review = saved;
    tasks = tasks.map((task) => task.id === saved.task_id ? {...task, review: saved} : task);
    current = tasks.find((task) => task.id === saved.task_id) ?? null;
    dirty = false;
    element('error').hidden = true;
    renderQueue(); renderStatus();
  }

  /** @param {string} id @returns {Promise<void>} */
  async function navigate(id) {
    await withReviewOperation(async () => {
      if (dirty) await persist('draft');
      openCase(id);
    });
  }

  /** @param {number} offset @returns {Promise<void>} */
  async function browse(offset) {
    const visible = visibleTasks();
    if (!visible.length) return;
    const index = visible.findIndex((task) => task.id === current?.id);
    await navigate(visible[clamp(index + offset, 0, visible.length - 1)].id);
  }

  /** @param {Status} status @returns {Promise<void>} */
  async function decideAndNext(status) {
    if (busy || current === null) return;
    const visible = visibleTasks();
    const index = visible.findIndex((task) => task.id === current?.id);
    const nextId = visible[index + 1]?.id;
    await withReviewOperation(async () => {
      await persist(status);
      const remaining = visibleTasks();
      const next = remaining.find((task) => task.id === nextId) ?? remaining.find((task) => task.id !== current?.id);
      if (next) openCase(next.id); else {
        element('save-status').textContent = 'Decision saved. No further cases in this filter.';
        renderEditor(); renderBoxes();
      }
    });
  }

  /** @returns {Promise<void>} */
  async function reloadSaved() {
    await withReviewOperation(async () => {
      const id = current?.id;
      const snapshot = /** @type {Snapshot} */ (await requestJson('/api/tasks', {method: 'GET'}));
      tasks = snapshot.tasks;
      dirty = false;
      element('error').hidden = true;
      if (id) openCase(id); else renderQueue();
    });
  }

  /** @param {PointerEvent} event @returns {Point} */
  function imagePoint(event) {
    const matrix = svg.getScreenCTM();
    if (matrix === null) throw new Error('The image coordinate system is not ready.');
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return {x: point.x, y: point.y};
  }

  svg.addEventListener('pointerdown', (event) => {
    if (current === null || review === null || busy || drag !== null || event.button !== 0) return;
    const point = imagePoint(event);
    const target = event.target instanceof Element ? event.target.closest('[data-box]') : null;
    if (drawing) {
      const x = clamp(Math.round(point.x), 0, current.width - 1), y = clamp(Math.round(point.y), 0, current.height - 1);
      /** @type {Annotation} */ const annotation = {id: crypto.randomUUID(), category: null, box: [x, y, x + 1, y + 1], color: '', description: ''};
      review = {...review, annotations: [...review.annotations, annotation]};
      selectedId = annotation.id;
      drag = {kind: 'draw', annotationId: annotation.id, start: point, original: annotation.box, handle: '', pointerId: event.pointerId};
      setDirty();
    } else if (target instanceof SVGElement) {
      selectedId = target.getAttribute('data-box') ?? '';
      const annotation = selectedAnnotation();
      if (annotation === null) return;
      const handle = target.getAttribute('data-handle') ?? '';
      drag = {kind: handle ? 'resize' : 'move', annotationId: annotation.id, start: point, original: [...annotation.box], handle, pointerId: event.pointerId};
    } else return;
    svg.setPointerCapture(event.pointerId);
    event.preventDefault();
    renderEditor(); renderBoxes();
  });
  svg.addEventListener('pointermove', (event) => {
    if (busy || drag === null || drag.pointerId !== event.pointerId || current === null) return;
    const point = imagePoint(event), annotation = selectedAnnotation();
    if (annotation?.id !== drag.annotationId) return;
    /** @type {Box|null} */ let box;
    if (drag.kind === 'draw') box = drawBox(drag.start, point, current.width, current.height);
    else if (drag.kind === 'move') box = moveBox(drag.original, {x: point.x - drag.start.x, y: point.y - drag.start.y}, current.width, current.height);
    else box = resizeBox(drag.original, drag.handle, point, current.width, current.height);
    if (box !== null) { replaceAnnotation({...annotation, box}); renderEditor(); }
  });
  /** @param {PointerEvent} event @returns {void} */
  function endDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    drag = null;
    drawing = false;
    svg.classList.remove('drawing');
    element('draw').setAttribute('aria-pressed', 'false');
  }
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  select('category').addEventListener('change', () => {
    const annotation = selectedAnnotation();
    if (annotation !== null) { replaceAnnotation({...annotation, category: select('category').value || null}); renderEditor(); }
  });
  for (const id of coordinateIds) {
    input(id).addEventListener('input', setDirty);
    input(id).addEventListener('change', () => {
      const annotation = selectedAnnotation();
      if (annotation === null || current === null) return;
      for (const field of coordinateIds) input(field).setCustomValidity('');
      const box = editorBox();
      const message = boxError(box, current.width, current.height);
      if (message !== null) { input(id).setCustomValidity(message); input(id).reportValidity(); return; }
      replaceAnnotation({...annotation, box});
    });
  }
  input('color').addEventListener('input', () => { const annotation = selectedAnnotation(); if (annotation) replaceAnnotation({...annotation, color: input('color').value}); });
  textarea('description').addEventListener('input', () => { const annotation = selectedAnnotation(); if (annotation) replaceAnnotation({...annotation, description: textarea('description').value}); });
  textarea('note').addEventListener('input', setDirty);
  input('reviewer').addEventListener('input', setDirty);
  element('draw').addEventListener('click', () => { drawing = !drawing; svg.classList.toggle('drawing', drawing); element('draw').setAttribute('aria-pressed', String(drawing)); });
  element('restore').addEventListener('click', () => { const annotation = selectedAnnotation(); if (annotation && current) { replaceAnnotation({...annotation, box: [...current.source_box]}); renderEditor(); } });
  element('delete-box').addEventListener('click', () => { if (review) { review = {...review, annotations: review.annotations.filter((annotation) => annotation.id !== selectedId)}; selectedId = review.annotations[0]?.id ?? ''; setDirty(); renderEditor(); renderBoxes(); } });
  input('show-source').addEventListener('change', renderBoxes);
  input('pixel-view').addEventListener('change', renderCrop);
  input('confirm-no-target').addEventListener('change', renderStatus);
  input('zoom').addEventListener('input', () => { resizeStage(); centerSelected(); });
  for (const [id, delta] of [['zoom-in', 50], ['zoom-out', -50]]) element(String(id)).addEventListener('click', () => { input('zoom').value = String(clamp(Number(input('zoom').value) + Number(delta), 100, 800)); resizeStage(); centerSelected(); });
  element('previous').addEventListener('click', () => void browse(-1).catch(showError));
  element('next').addEventListener('click', () => void browse(1).catch(showError));
  element('approve').addEventListener('click', () => void decideAndNext('approved').catch(showError));
  element('defer').addEventListener('click', () => void decideAndNext('deferred').catch(showError));
  element('exclude').addEventListener('click', () => void decideAndNext('excluded').catch(showError));
  element('no-target').addEventListener('click', () => void decideAndNext('no_target').catch(showError));
  for (const id of ['status-filter', 'category-filter', 'attention-filter']) element(id).addEventListener('change', renderQueue);
  input('search').addEventListener('input', renderQueue);
  element('export').addEventListener('click', () => void withReviewOperation(async () => {
    if (dirty) await persist('draft');
    const payload = await requestJson('/api/export', {method: 'GET'});
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], {type: 'application/json'}));
    const link = document.createElement('a'); link.href = url; link.download = `triptrace-reviews-${new Date().toISOString().slice(0, 10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }).catch(showError));
  window.addEventListener('beforeunload', (event) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  window.addEventListener('resize', resizeStage);
  document.addEventListener('keydown', (event) => {
    if (event.target instanceof Element && event.target.closest('button, a[href], input, textarea, select, [contenteditable]')) return;
    if (event.ctrlKey || event.metaKey || event.altKey || busy) return;
    if (/^[1-9]$/.test(event.key)) { const annotation = selectedAnnotation(); if (annotation) { replaceAnnotation({...annotation, category: categories[Number(event.key) - 1]}); renderEditor(); } }
    else if (event.key === 'Enter') { event.preventDefault(); void decideAndNext('approved').catch(showError); }
    else if (event.key.toLowerCase() === 'd') { event.preventDefault(); void decideAndNext('deferred').catch(showError); }
    else if (event.key === 'ArrowRight') void browse(1).catch(showError);
    else if (event.key === 'ArrowLeft') void browse(-1).catch(showError);
    else if (event.key === 'Escape') { drawing = false; svg.classList.remove('drawing'); element('draw').setAttribute('aria-pressed', 'false'); }
  });

  const snapshot = /** @type {Snapshot} */ (await requestJson('/api/tasks', {method: 'GET'}));
  if (!Array.isArray(snapshot.tasks) || !snapshot.tasks.length) throw new Error('The review bundle contains no cases.');
  tasks = snapshot.tasks;
  categories = snapshot.categories;
  element('dataset-title').textContent = snapshot.dataset_name;
  for (const category of categories) {
    for (const id of ['category', 'category-filter']) { const option = document.createElement('option'); option.value = category; option.textContent = categoryNames[category]; select(id).append(option); }
  }
  const first = visibleTasks()[0] ?? tasks[0];
  openCase(first.id);
}

void start().catch((error) => { const banner = element('error'); banner.textContent = String(error); banner.hidden = false; console.error({event: 'review_start_failed', error: String(error)}); });
