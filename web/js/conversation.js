// @ts-check
"use strict";

/** @typedef {"en" | "ar"} Language */
/** @typedef {{tripId: string}} Trip */
/** @typedef {{caseId: string}} PassengerCase */
/**
 * @typedef {object} ParseResult
 * @property {string} caseId
 * @property {{language: Language, category: string, colour: string, sensitive: boolean, confidenceBand: "high" | "medium" | "low"}} claim
 * @property {"clarification" | "manual_review" | "continue"} routingHint
 */
/** @typedef {{status: string, driverCheckPending: boolean, clarificationQuestion: string|null}} PassengerMatch */

const copy = {
  en: {
    title: "Report an item | TripTrace AI",
    intro: "Something left",
    introEmphasis: "behind?",
    introBody: "Tell us what you may have left in the vehicle. We’ll show you the next step.",
    demoNotice: "Use a demo trip and a sample description. Please leave out personal information.",
    sampleTrips: "Use a scripted sample trip",
    language: "Language",
    tripHeading: "Find your trip",
    tripId: "Trip ID",
    findTrip: "Continue",
    createTrip: "Create a demo trip",
    demoReport: "Create a demo report",
    sampleClaim: "I left a black backpack on the left seat.",
    tripNotFound: "We couldn’t find that Trip ID. Check it and try again.",
    tripError: "We couldn’t open the trip. Please try again.",
    claimHeading: "Describe your item",
    descriptionLabel: "What did you leave behind?",
    example: "For example, a small black bag",
    sendClaim: "Send report",
    conversation: "Your conversation",
    replyLabel: "Your reply",
    sendReply: "Send reply",
    caseReference: "Case reference",
    passenger: "You",
    assistant: "TripTrace",
    askItem: "What kind of item did you leave behind?",
    askColour: "What colour was the item, if you remember?",
    askDetail: "Can you clarify the type or colour of the item?",
    driverCheck: "We’ve asked the driver to check for an item. Keep this case reference for updates.",
    received: "Your description has been recorded. This report does not confirm a match, ownership, or return.",
    review: "A person needs to review this report. Keep the case reference. This report does not confirm a match, ownership, or return.",
    requestError: "We couldn’t process this message. Your text is still here. Please try again.",
    rateLimited: "Too many messages. Wait a minute and try again.",
    pending: "Please wait…",
  },
  ar: {
    title: "الإبلاغ عن غرض مفقود | TripTrace AI",
    intro: "هل تركت شيئًا",
    introEmphasis: "في المركبة؟",
    introBody: "أخبرنا بما قد تكون تركته في المركبة. سنوضح لك الخطوة التالية.",
    demoNotice: "استخدم رحلة تجريبية ووصفًا افتراضيًا. يرجى عدم إدخال معلومات شخصية.",
    sampleTrips: "استخدم رحلة تجريبية محددة مسبقًا",
    language: "اللغة",
    tripHeading: "ابحث عن رحلتك",
    tripId: "معرّف الرحلة",
    findTrip: "متابعة",
    createTrip: "إنشاء رحلة تجريبية",
    demoReport: "إنشاء بلاغ تجريبي",
    sampleClaim: "نسيت حقيبة ظهر سوداء على المقعد الأيسر.",
    tripNotFound: "لم نعثر على معرّف الرحلة. تحقّق منه وحاول مرة أخرى.",
    tripError: "تعذّر فتح الرحلة. يرجى المحاولة مرة أخرى.",
    claimHeading: "صِف غرضك",
    descriptionLabel: "ما الغرض الذي تركته في المركبة؟",
    example: "مثلًا، حقيبة سوداء صغيرة",
    sendClaim: "إرسال البلاغ",
    conversation: "محادثتك",
    replyLabel: "ردّك",
    sendReply: "إرسال الرد",
    caseReference: "الرقم المرجعي للبلاغ",
    passenger: "أنت",
    assistant: "TripTrace",
    askItem: "ما نوع الغرض الذي تركته؟",
    askColour: "ما لون الغرض، إن كنت تتذكّره؟",
    askDetail: "هل يمكنك توضيح نوع الغرض أو لونه؟",
    driverCheck: "طلبنا من السائق التحقق من وجود غرض. احتفظ بالرقم المرجعي لمتابعة البلاغ.",
    received: "تم تسجيل وصفك. لا يؤكّد هذا البلاغ العثور على غرض مطابق أو ملكيته أو إعادته.",
    review: "يحتاج هذا البلاغ إلى مراجعة بشرية. احتفظ بالرقم المرجعي. لا يؤكّد هذا البلاغ العثور على غرض مطابق أو ملكيته أو إعادته.",
    requestError: "تعذّرت معالجة رسالتك. لا يزال النص موجودًا. يرجى المحاولة مرة أخرى.",
    rateLimited: "أرسلت رسائل كثيرة. انتظر دقيقة ثم حاول مرة أخرى.",
    pending: "يرجى الانتظار…",
  },
};

/** @typedef {keyof typeof copy.en} CopyKey */
/** @typedef {"askItem" | "askColour" | "askDetail"} QuestionKey */
/** @typedef {{tripId: string, caseId: string | null, description: string | null}} Conversation */

const tripForm = /** @type {HTMLFormElement} */ (document.querySelector("#trip-form"));
const tripInput = /** @type {HTMLInputElement} */ (document.querySelector("#trip-id"));
const demoTrip = /** @type {HTMLButtonElement} */ (document.querySelector("#demo-trip"));
const demoReport = /** @type {HTMLButtonElement} */ (document.querySelector("#demo-report"));
const claimForm = /** @type {HTMLFormElement} */ (document.querySelector("#claim-form"));
const claimStep = /** @type {HTMLElement} */ (document.querySelector("#claim-step"));
const descriptionInput = /** @type {HTMLTextAreaElement} */ (document.querySelector("#description"));
const replyForm = /** @type {HTMLFormElement} */ (document.querySelector("#clarification"));
const replyInput = /** @type {HTMLTextAreaElement} */ (document.querySelector("#clarification-reply"));
const statusStep = /** @type {HTMLElement} */ (document.querySelector("#status-step"));
const thread = /** @type {HTMLOListElement} */ (document.querySelector("#conversation"));
const caseReference = /** @type {HTMLElement} */ (document.querySelector("#case-reference"));
const languageControl = /** @type {HTMLSelectElement} */ (document.querySelector("#language"));
const controls = [
  tripInput, demoTrip, demoReport, descriptionInput, replyInput,
  ...document.querySelectorAll("button[type='submit']"),
];

/** @type {Language} */
let language = "en";
let languageChosen = false;
/** @type {Conversation | null} */
let conversation = null;

/** @param {Language} nextLanguage @returns {void} */
const renderLanguage = (nextLanguage) => {
  language = nextLanguage;
  document.documentElement.lang = language;
  document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  document.title = copy[language].title;
  languageControl.value = language;
  descriptionInput.placeholder = copy[language].example;
  document.querySelectorAll("[data-copy]").forEach((element) => {
    const key = /** @type {CopyKey} */ (element.getAttribute("data-copy"));
    element.textContent = copy[language][key];
  });
};

/** @param {string} selector @param {CopyKey | null} key @returns {void} */
const setError = (selector, key) => {
  const element = /** @type {HTMLElement} */ (document.querySelector(selector));
  if (key === null) {
    delete element.dataset.copy;
    element.textContent = "";
    return;
  }
  element.dataset.copy = key;
  element.textContent = copy[language][key];
};

/** @param {boolean} busy @returns {void} */
const setBusy = (busy) => {
  controls.forEach((control) => {
    if (control instanceof HTMLButtonElement) control.disabled = busy;
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) control.readOnly = busy;
  });
};

/** @param {string} url @param {RequestInit} options @returns {Promise<unknown>} */
const requestJson = async (url, options) => {
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(`${response.status} ${url}`), { status: response.status, payload });
  }
  return payload;
};

/** @param {string} url @param {Record<string, string>} body @returns {Promise<unknown>} */
const postJson = (url, body) => requestJson(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** @param {unknown} error @returns {number | null} */
const httpStatus = (error) => (
  error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : null
);

/** @param {Trip} trip @returns {void} */
const openTrip = ({ tripId }) => {
  tripInput.value = tripId;
  if (conversation?.tripId === tripId) return;

  conversation = { tripId, caseId: null, description: null };
  thread.replaceChildren();
  claimForm.reset();
  replyForm.reset();
  setError("#claim-error", null);
  setError("#reply-error", null);
  statusStep.hidden = true;
  replyForm.hidden = true;
  claimStep.hidden = false;
  descriptionInput.focus();
};

/** @param {Promise<unknown>} tripRequest @returns {Promise<boolean>} true when the trip opened */
const selectTrip = async (tripRequest) => {
  setBusy(true);
  setError("#trip-error", null);
  try {
    const trip = /** @type {Trip} */ (await tripRequest);
    openTrip(trip);
    return true;
  } catch (error) {
    console.warn("Passenger trip request failed", { error });
    setError("#trip-error", httpStatus(error) === 404 ? "tripNotFound" : "tripError");
    if (conversation !== null) tripInput.value = conversation.tripId;
    return false;
  } finally {
    setBusy(false);
  }
};

/** @param {"passenger" | "assistant"} role @returns {HTMLParagraphElement} */
const appendTurn = (role) => {
  const turn = document.createElement("li");
  turn.className = `response-thread ${role}-turn`;
  const label = document.createElement("span");
  label.className = "thread-label";
  label.dataset.copy = role;
  label.textContent = copy[language][role];

  const message = document.createElement("p");
  turn.append(label, message);
  thread.append(turn);
  return message;
};

/** @param {string} text @param {ParseResult} result @param {PassengerMatch} match @param {boolean} followUp @returns {void} */
const showTurn = (text, result, match, followUp) => {
  if (!followUp && !languageChosen) renderLanguage(result.claim.language);

  const replyNeeded = match.status === "clarification_needed";
  const nextMessage = match.status === "manual_review" ? "review" : match.driverCheckPending ? "driverCheck" : "received";
  const passengerTurn = appendTurn("passenger");
  passengerTurn.dir = "auto";
  if (!followUp) passengerTurn.lang = result.claim.language;
  passengerTurn.textContent = text;
  const assistantTurn = appendTurn("assistant");
  if (replyNeeded) {
    assistantTurn.id = "clarification-question";
    assistantTurn.textContent = match.clarificationQuestion ?? copy[language].askDetail;
  } else {
    assistantTurn.dataset.copy = nextMessage;
    assistantTurn.textContent = copy[language][nextMessage];
  }

  caseReference.textContent = result.caseId;
  claimStep.hidden = true;
  statusStep.hidden = false;
  replyForm.hidden = !replyNeeded;
  if (replyNeeded) {
    replyInput.value = "";
    const remaining = 1000 - (conversation?.description?.length ?? 0);
    replyInput.maxLength = followUp ? remaining - 1 : Math.floor((remaining - 2) / 2);
    replyInput.focus();
  }
  else statusStep.focus();
};

/**
 * Reuses the claim case on retry. The parser accepts a single description, so the reply is sent
 * with the original report as untrusted text. The combined length fits the API's 1,000-character limit.
 * @param {Conversation} current
 * @param {string} text
 * @returns {Promise<ParseResult>}
 */
const parseMessage = async (current, text) => {
  const { caseId } = current.caseId === null
    ? /** @type {PassengerCase} */ (await postJson("/v1/cases", { tripId: current.tripId, sourceType: "passenger_claim" }))
    : { caseId: current.caseId };
  conversation = { ...current, caseId };
  const description = current.description === null ? text : `${current.description}\n${text}`;
  return /** @type {ParseResult} */ (await postJson(`/v1/cases/${encodeURIComponent(caseId)}/parse-claim`, { description }));
};

/** @param {HTMLFormElement} form @param {HTMLTextAreaElement} input @param {string} errorSelector @param {CopyKey} buttonLabel @returns {void} */
const wireMessageForm = (form, input, errorSelector, buttonLabel) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (conversation === null) throw new Error("Select a trip before sending a passenger message.");
    const text = input.value.trim();
    if (text === "") {
      input.value = "";
      input.reportValidity();
      return;
    }
    const current = conversation;
    const sendingLabel = /** @type {HTMLElement} */ (form.querySelector("button [data-copy]"));
    sendingLabel.dataset.copy = "pending";
    sendingLabel.textContent = copy[language].pending;
    setBusy(true);
    setError(errorSelector, null);
    try {
      const result = await parseMessage(current, text);
      const match = /** @type {PassengerMatch} */ (await requestJson(
        `/v1/cases/${encodeURIComponent(result.caseId)}/passenger-match`, { method: "POST" },
      ));
      conversation = { ...current, caseId: result.caseId, description: current.description === null ? text : `${current.description}\n${text}` };
      showTurn(text, result, match, current.description !== null);
    } catch (error) {
      console.warn("Passenger message request failed", { caseId: conversation?.caseId, error });
      setError(errorSelector, httpStatus(error) === 429 ? "rateLimited" : "requestError");
      input.focus();
    } finally {
      setBusy(false);
      sendingLabel.dataset.copy = buttonLabel;
      sendingLabel.textContent = copy[language][buttonLabel];
    }
  });
};

languageControl.addEventListener("change", () => {
  languageChosen = true;
  renderLanguage(languageControl.value === "ar" ? "ar" : "en");
});
tripForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const tripId = tripInput.value.trim().toUpperCase();
  void selectTrip(requestJson(`/v1/trips/${encodeURIComponent(tripId)}`, { method: "GET" }));
});
demoTrip.addEventListener("click", () => {
  void selectTrip(requestJson("/v1/trips", { method: "POST" }));
});
// One click: a new demo trip plus a clear, non-sensitive sample report, so the case is recorded without manual review.
demoReport.addEventListener("click", async () => {
  if (!(await selectTrip(requestJson("/v1/trips", { method: "POST" })))) return;
  descriptionInput.value = copy[language].sampleClaim;
  claimForm.requestSubmit();
});
wireMessageForm(claimForm, descriptionInput, "#claim-error", "sendClaim");
wireMessageForm(replyForm, replyInput, "#reply-error", "sendReply");
renderLanguage(language);
