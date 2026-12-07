/*
 * Claim chat (/claim/): the passenger picks a ride-demo scenario, then the model questions them about
 * the item the driver found and decides whether it is theirs. The found item's details stay on the
 * server; this page only shows the questions and the outcome.
 */
(() => {
  "use strict";

  const { icon, escape, hydrateIcons } = window.TT;
  const $ = (selector) => document.querySelector(selector);

  const copy = {
    en: {
      title: "Claim your item | TripTrace AI",
      intro: "Is it",
      introEmphasis: "yours?",
      introBody: "Pick a ride, then chat with TripTrace. It asks about the item the driver found and checks your answers before handing it back.",
      demoNotice: "Demo with synthetic rides. Answer as the passenger would, and leave out personal information.",
      language: "Language",
      pickHeading: "Choose a ride",
      pickBody: "Each ride ends with something left in the cab, or nothing at all.",
      presenter: "Presenter view: what the driver found",
      presenterHint: "Hidden from the passenger. Use it to answer as the real owner, or ignore it and try to fool the assistant.",
      messageLabel: "Your message",
      send: "Send",
      sending: "Thinking…",
      restart: "Choose another ride",
      passenger: "You",
      assistant: "TripTrace",
      confirmedTitle: "Confirmed: this item is yours",
      pickupLabel: "Pickup code",
      endedNote: "This chat has ended. Operations can help if something is wrong.",
      answersLeft: "Answers left: {n}",
      startError: "We couldn't start the chat. Please try again.",
      requestError: "TripTrace couldn't answer. Your message is still here; please send it again.",
      rateLimited: "Too many messages. Wait a minute and try again.",
      expired: "This chat has expired. Choose a ride to start again.",
      loadError: "The demo rides couldn't be loaded.",
    },
    ar: {
      title: "استلم غرضك | TripTrace AI",
      intro: "هل هو",
      introEmphasis: "لك؟",
      introBody: "اختر رحلة، ثم تحدّث مع TripTrace. سيسألك عن الغرض الذي عثر عليه السائق ويتحقق من إجاباتك قبل إعادته.",
      demoNotice: "عرض تجريبي برحلات افتراضية. أجب كما سيجيب الراكب، ولا تُدخل معلومات شخصية.",
      language: "اللغة",
      pickHeading: "اختر رحلة",
      pickBody: "تنتهي كل رحلة بغرض متروك في السيارة، أو بلا شيء.",
      presenter: "عرض المقدّم: ما عثر عليه السائق",
      presenterHint: "مخفي عن الراكب. استخدمه للإجابة كالمالك الحقيقي، أو تجاهله وحاول خداع المساعد.",
      messageLabel: "رسالتك",
      send: "إرسال",
      sending: "جارٍ التفكير…",
      restart: "اختر رحلة أخرى",
      passenger: "أنت",
      assistant: "TripTrace",
      confirmedTitle: "تم التأكيد: هذا الغرض لك",
      pickupLabel: "رمز الاستلام",
      endedNote: "انتهت هذه المحادثة. يمكن لفريق العمليات المساعدة إذا كان هناك خطأ.",
      answersLeft: "الإجابات المتبقية: {n}",
      startError: "تعذّر بدء المحادثة. يرجى المحاولة مرة أخرى.",
      requestError: "تعذّر على TripTrace الرد. رسالتك ما زالت هنا؛ يرجى إرسالها مرة أخرى.",
      rateLimited: "أرسلت رسائل كثيرة. انتظر دقيقة ثم حاول مرة أخرى.",
      expired: "انتهت صلاحية هذه المحادثة. اختر رحلة للبدء من جديد.",
      loadError: "تعذّر تحميل الرحلات التجريبية.",
    },
  };

  const form = /** @type {HTMLFormElement} */ ($("#message-form"));
  const input = /** @type {HTMLTextAreaElement} */ ($("#message"));
  const sendButton = /** @type {HTMLButtonElement} */ (form.querySelector("button[type='submit']"));
  const thread = /** @type {HTMLOListElement} */ ($("#conversation"));

  /** @type {"en" | "ar"} */
  let language = "en";
  let scenarios = [];
  /** @type {{id: string, title: string, story: string, after: string} | null} */
  let scenario = null;
  /** @type {string | null} */
  let sessionId = null;
  let answersLeft = 0;

  const text = (key) => copy[language][key];

  const renderLanguage = () => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
    document.title = text("title");
    $("#language").value = language;
    document.querySelectorAll("[data-copy]").forEach((element) => { element.textContent = text(element.getAttribute("data-copy")); });
    $("#answers-left").textContent = sessionId === null ? "" : text("answersLeft").replace("{n}", String(answersLeft));
  };

  /** @param {string} selector @param {string | null} key */
  const setError = (selector, key) => { $(selector).textContent = key === null ? "" : text(key); };

  /** @param {"passenger" | "assistant"} role @param {string} message @returns {HTMLLIElement} */
  const addTurn = (role, message) => {
    const turn = document.createElement("li");
    turn.className = `response-thread ${role}-turn`;
    const label = document.createElement("span");
    label.className = "thread-label";
    label.dataset.copy = role;
    label.textContent = text(role);
    const body = document.createElement("p");
    body.dir = "auto";
    body.textContent = message;
    turn.append(label, body);
    thread.append(turn);
    turn.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return turn;
  };

  /** @param {string} path @param {object} body */
  const post = async (path, body) => {
    const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(`${response.status} ${path}`), { status: response.status, payload });
    return payload;
  };

  /** Shows the chat's state: still asking, confirmed with a pickup code, or finished. */
  const showState = (view) => {
    answersLeft = view.answersLeft;
    const asking = view.state === "asking";
    form.hidden = !asking;
    $("#confirmed-box").hidden = view.state !== "confirmed";
    $("#ended-box").hidden = asking || view.state === "confirmed";
    if (view.state === "confirmed") $("#pickup-code").textContent = view.pickupCode;
    renderLanguage();
    if (asking) input.focus();
  };

  const pick = async (chosen) => {
    setError("#pick-error", null);
    document.querySelectorAll(".scenario").forEach((button) => { button.disabled = true; });
    try {
      const view = await post("/v1/ownership-chats", { scenarioId: chosen.id, language });
      scenario = chosen;
      sessionId = view.sessionId;
      thread.replaceChildren();
      form.reset();
      setError("#message-error", null);
      $("#chat-heading").textContent = chosen.title;
      $("#presenter-photo").src = chosen.after;
      $("#presenter-view").open = false;
      $("#pick-step").hidden = true;
      $("#chat-step").hidden = false;
      addTurn("assistant", view.message);
      showState(view);
    } catch (error) {
      console.warn("Could not start the ownership chat", { error });
      setError("#pick-error", "startError");
    } finally {
      document.querySelectorAll(".scenario").forEach((button) => { button.disabled = false; });
    }
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = input.value.trim();
    if (message === "" || sessionId === null) return;
    setError("#message-error", null);
    sendButton.disabled = true;
    input.readOnly = true;
    sendButton.querySelector("span").textContent = text("sending");
    const mine = addTurn("passenger", message);
    const typing = addTurn("assistant", "…");
    typing.classList.add("is-typing");
    try {
      const view = await post(`/v1/ownership-chats/${encodeURIComponent(sessionId)}/messages`, { text: message });
      typing.querySelector("p").textContent = view.message;
      typing.classList.remove("is-typing");
      input.value = "";
      showState(view);
    } catch (error) {
      console.warn("Ownership chat message failed", { error });
      mine.remove();
      typing.remove();
      const status = error && typeof error === "object" && "status" in error ? error.status : null;
      setError("#message-error", status === 429 ? "rateLimited" : status === 404 ? "expired" : "requestError");
      input.focus();
    } finally {
      sendButton.disabled = false;
      input.readOnly = false;
      sendButton.querySelector("span").textContent = text("send");
    }
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
  });

  $("#restart").addEventListener("click", () => {
    sessionId = null;
    scenario = null;
    $("#chat-step").hidden = true;
    $("#pick-step").hidden = false;
    renderLanguage();
  });

  $("#language").addEventListener("change", (event) => {
    language = event.target.value === "ar" ? "ar" : "en";
    renderLanguage();
  });

  const renderScenarios = () => {
    // No photos on the cards: the after-ride photo would give the answers away.
    $("#scenario-list").innerHTML = scenarios.map((entry, index) => `<button type="button" class="scenario glass" role="listitem" data-index="${index}" style="--i:${index}">
        <span class="scenario-body"><span class="chip chip--${escape(entry.tone)}">${icon(entry.icon)} ${escape(entry.badge)}</span>
        <strong>${escape(entry.title)}</strong><span class="muted">${escape(entry.story)}</span></span></button>`).join("");
    hydrateIcons($("#scenario-list"));
    document.querySelectorAll(".scenario").forEach((button) => button.addEventListener("click", () => pick(scenarios[Number(button.dataset.index)])));
  };

  renderLanguage();
  hydrateIcons(document.body);
  fetch("/assets/ride-demo/scenarios.json")
    .then((response) => response.json())
    .then((config) => { scenarios = config.scenarios; renderScenarios(); })
    .catch((error) => { console.warn("Could not load scenarios", { error }); setError("#pick-error", "loadError"); });
})();
