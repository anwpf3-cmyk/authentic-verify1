// app.js — чат Ксенон: связь с моделью, артефакты (карточка в чате -> панель справа), вложения.
import { ask, viewState, streamingView, parseArtifacts, parsePresentation, normalizeOrg, isEditRequest, resolveApiUrl, isServerUp } from "./xenon_client.js";
import { renderMarkdown, escapeHtml } from "./xenon_ui.js";
import { readAttachment } from "./xenon_files.js";
import { toDocxBlob, toPptxBlob } from "./xenon_export.js";
import { CONFIG } from "./config.js";

const $ = (id) => document.getElementById(id);
const msgs = $("msgs"), greetBox = $("greetBox"), mainEl = $("main"), inp = $("inp"), sndBtn = $("sndBtn"), attBtn = $("attBtn"), fInp = $("fInp"), filesBox = $("filesBox");
const apanel = $("apanel"), apName = $("apName"), apType = $("apType"), apTabs = $("apTabs"), apBody = $("apBody"), apActions = $("apActions"), artOpen = $("artOpen"), connEl = $("conn"), connTxt = $("connTxt");
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- состояние
let history = [];            // только финальные ответы (без размышлений)
let files = [];              // вложения, ещё не отправленные
const arts = new Map();      // артефакты текущего чата
let nextId = 1, activeId = null, busy = false, controller = null, apiBase = "";

const TYPE_LABEL = { html: "Страница", document: "Документ", presentation: "Презентация" };
const ICONS = {
  html: '<svg viewBox="0 0 24 24"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
  document: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><polyline points="14 3 14 8 19 8"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="13" y2="17"/></svg>',
  presentation: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="12" y1="16" x2="12" y2="20"/><line x1="8" y1="20" x2="16" y2="20"/></svg>',
};
const iconFor = (t) => ICONS[t] || ICONS.document;

// ---------------------------------------------------------------- подключение к модели
function setConn(state) {
  connEl.dataset.state = state;
  connTxt.textContent = state === "ok" ? "нейросеть в сети" : state === "down" ? "нейросеть не отвечает" : state === "off" ? "нейросеть выключена (запустите ноутбук Kaggle)" : "не задан gistId в config.js";
}
async function refreshApi() {
  try {
    apiBase = await resolveApiUrl({ gistId: params.get("gist") || CONFIG.gistId, fileName: CONFIG.gistFile, override: params.get("api") || CONFIG.apiOverride });
  } catch (_) { apiBase = ""; }
  const configured = Boolean(params.get("gist") || CONFIG.gistId || params.get("api") || CONFIG.apiOverride);
  const up = apiBase ? await isServerUp(apiBase) : false;
  setConn(up ? "ok" : apiBase ? "down" : configured ? "off" : "none");
  return up;
}
refreshApi();
setInterval(() => { if (!busy) refreshApi(); }, 60000);

// ---------------------------------------------------------------- вспомогательное
function download(name, blob) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
const textBlob = (t, type) => new Blob([t], { type: type + ";charset=utf-8" });
const safeName = (s) => (s || "xenon").replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "xenon";
const scrollDown = () => { msgs.scrollTop = msgs.scrollHeight; };
const updBtn = () => sndBtn.classList.toggle("vis", busy || inp.value.length > 0 || files.length > 0);

// ---------------------------------------------------------------- карточки артефактов в чате
function slideCount(a) { const s = a.type === "presentation" ? parsePresentation(a.body) : null; return s ? s.length : 0; }
function subLine(a) {
  const base = TYPE_LABEL[a.type] || "Артефакт";
  const n = slideCount(a);
  return (n ? `${base} · ${n} ${n % 10 === 1 && n % 100 !== 11 ? "слайд" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "слайда" : "слайдов"}` : base) + " · нажмите, чтобы открыть";
}
function makeCard(a) {
  const b = document.createElement("button"); b.type = "button"; b.className = "art-card"; b.dataset.id = a.id;
  b.innerHTML = `<span class="art-ico">${iconFor(a.type)}</span><span class="art-meta"><span class="art-title">${escapeHtml(a.title || "Без названия")}</span><span class="art-sub">${escapeHtml(subLine(a))}</span></span>`;
  b.onclick = () => openArtifact(a.id);
  return b;
}
function makePending(p) {
  const b = document.createElement("div"); b.className = "art-card pending";
  b.innerHTML = `<span class="art-ico">${iconFor(p.type)}</span><span class="art-meta"><span class="art-title">${escapeHtml(p.title || "Без названия")}</span><span class="art-sub"><span class="pulse"></span> создаю…</span></span>`;
  return b;
}

/** Рисует ответ: текст (Markdown) + карточки артефактов. final=true: артефакты регистрируются и становятся кликабельными. */
function renderSegments(el, segments, pending, final) {
  el.innerHTML = "";
  for (const s of segments) {
    if (s.kind === "text") { const t = s.text.trim(); if (!t) continue; const d = document.createElement("div"); d.className = "md"; d.innerHTML = renderMarkdown(normalizeOrg(t)); el.appendChild(d); }
    else if (final) { const a = { id: nextId++, type: s.type, title: s.title, body: s.body }; arts.set(a.id, a); el.appendChild(makeCard(a)); }
    else el.appendChild(makePending(s));
  }
  if (pending) el.appendChild(makePending(pending));
  if (final) refreshOpenBtn();
  scrollDown();
}

// ---------------------------------------------------------------- панель артефакта справа
function refreshOpenBtn() {
  const panelOpen = document.body.classList.contains("ap-open");
  artOpen.hidden = panelOpen || arts.size === 0;
  artOpen.dataset.count = arts.size > 1 ? String(arts.size) : "";
}
function openArtifact(id) {
  const a = arts.get(id); if (!a) return;
  activeId = id;
  document.body.classList.add("ap-open"); apanel.setAttribute("aria-hidden", "false");
  document.querySelectorAll(".art-card").forEach((c) => c.classList.toggle("active", Number(c.dataset.id) === id));
  renderPanel(a); refreshOpenBtn();
}
function closePanel() {
  document.body.classList.remove("ap-open"); apanel.setAttribute("aria-hidden", "true");
  document.querySelectorAll(".art-card.active").forEach((c) => c.classList.remove("active"));
  apBody.innerHTML = ""; refreshOpenBtn();
}
$("apClose").onclick = closePanel;
artOpen.onclick = () => { const id = activeId && arts.has(activeId) ? activeId : [...arts.keys()].pop(); if (id) openArtifact(id); };

function button(label, fn) {
  const b = document.createElement("button"); b.type = "button"; b.className = "ap-btn"; b.textContent = label;
  b.onclick = async () => { const old = b.textContent; b.disabled = true; b.textContent = "Готовлю…"; try { await fn(); } catch (e) { alert("Не получилось: " + e.message); } b.disabled = false; b.textContent = old; };
  return b;
}
function showCode(text) { apBody.className = "ap-body"; apBody.innerHTML = `<pre class="codeview"><code>${escapeHtml(text)}</code></pre>`; }
function showDoc(text) { apBody.className = "ap-body"; apBody.innerHTML = `<div class="md docview">${renderMarkdown(text)}</div>`; }
function showHtml(text) {
  apBody.className = "ap-body flush"; apBody.innerHTML = "";
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts allow-forms allow-modals");      // БЕЗ allow-same-origin: код модели не видит страницу чата
  f.setAttribute("referrerpolicy", "no-referrer"); f.title = "Предпросмотр"; f.srcdoc = text; apBody.appendChild(f);
}
let slideIdx = 0, slideData = [];
function showSlides(slides) {
  slideData = slides; slideIdx = 0; apBody.className = "ap-body";
  apBody.innerHTML = `<div class="slide-stage" id="slideStage"></div><div class="slide-nav"><button class="ap-btn" id="spPrev" type="button">←</button><span id="spPos"></span><button class="ap-btn" id="spNext" type="button">→</button></div><div class="slide-notes" id="spNotes"></div>`;
  const draw = () => {
    const s = slideData[slideIdx];
    $("slideStage").innerHTML = `<h2>${escapeHtml(s.title)}</h2>${s.bullets.length ? "<ul>" + s.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("") + "</ul>" : ""}`;
    $("spPos").textContent = `${slideIdx + 1} / ${slideData.length}`; $("spNotes").textContent = s.notes ? "Заметки: " + s.notes : "";
  };
  $("spPrev").onclick = () => { slideIdx = (slideIdx - 1 + slideData.length) % slideData.length; draw(); };
  $("spNext").onclick = () => { slideIdx = (slideIdx + 1) % slideData.length; draw(); };
  draw();
}
function renderPanel(a) {
  apName.textContent = a.title || "Без названия"; apType.textContent = TYPE_LABEL[a.type] || "Артефакт";
  apTabs.innerHTML = ""; apActions.innerHTML = "";
  const name = safeName(a.title);
  let tabs = [], actions = [];
  if (a.type === "html") {
    tabs = [["Просмотр", () => showHtml(a.body)], ["Код", () => showCode(a.body)]];
    actions = [["Скачать .html", () => download(name + ".html", textBlob(a.body, "text/html"))], ["Копировать код", () => navigator.clipboard.writeText(a.body)]];
  } else if (a.type === "presentation") {
    const slides = parsePresentation(a.body);
    if (slides) {
      tabs = [["Слайды", () => showSlides(slides)], ["JSON", () => showCode(a.body)]];
      actions = [["Скачать .pptx", async () => download(name + ".pptx", await toPptxBlob(a.title, slides))], ["Скачать .json", () => download(name + ".json", textBlob(a.body, "application/json"))]];
    } else { tabs = [["JSON", () => showCode(a.body)]]; actions = [["Скачать как есть", () => download(name + ".json", textBlob(a.body, "application/json"))]]; }
  } else {
    tabs = [["Просмотр", () => showDoc(a.body)], ["Markdown", () => showCode(a.body)]];
    actions = [["Скачать .docx", async () => download(name + ".docx", await toDocxBlob(a.title, a.body))], ["Скачать .md", () => download(name + ".md", textBlob(a.body, "text/markdown"))], ["Копировать", () => navigator.clipboard.writeText(a.body)]];
  }
  tabs.forEach(([label, fn], i) => {
    const t = document.createElement("button"); t.type = "button"; t.className = "ap-tab" + (i === 0 ? " on" : ""); t.textContent = label;
    t.onclick = () => { apTabs.querySelectorAll(".ap-tab").forEach((x) => x.classList.remove("on")); t.classList.add("on"); fn(); };
    apTabs.appendChild(t);
  });
  actions.forEach(([label, fn]) => apActions.appendChild(button(label, fn)));
  tabs[0][1]();
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("ap-open")) closePanel();
  if (document.body.classList.contains("ap-open") && $("slideStage") && document.activeElement !== inp) {
    if (e.key === "ArrowRight") $("spNext").click(); if (e.key === "ArrowLeft") $("spPrev").click();
  }
});

// ---------------------------------------------------------------- вложения
function renderFiles() {
  filesBox.innerHTML = ""; filesBox.classList.toggle("show", files.length > 0);
  files.forEach((f, i) => {
    const d = document.createElement("div"); d.className = "chip" + (f.kind === "unsupported" ? " bad" : "");
    d.innerHTML = `<span>${escapeHtml(f.name)}<small> · ${escapeHtml(f.note || "")}</small></span><button type="button">&times;</button>`;
    d.querySelector("button").onclick = () => { files.splice(i, 1); renderFiles(); updBtn(); };
    filesBox.appendChild(d);
  });
}
async function addFiles(list) {
  for (const f of Array.from(list)) files.push(await readAttachment(f));
  renderFiles(); updBtn();
}
attBtn.onclick = () => fInp.click();
fInp.onchange = async (e) => { await addFiles(e.target.files); fInp.value = ""; };
mainEl.addEventListener("dragover", (e) => e.preventDefault());
mainEl.addEventListener("drop", async (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) await addFiles(e.dataTransfer.files); });

// ---------------------------------------------------------------- отправка
function addUserMsg(text, fileList) {
  const u = document.createElement("div"); u.className = "msg user";
  const t = document.createElement("div"); t.textContent = text; u.appendChild(t);
  if (fileList.length) { const w = document.createElement("div"); w.className = "u-files"; fileList.forEach((f) => { const c = document.createElement("span"); c.className = "chip"; c.textContent = f.name; w.appendChild(c); }); u.appendChild(w); }
  msgs.appendChild(u); scrollDown();
}
function addAiMsg() { const a = document.createElement("div"); a.className = "msg ai"; msgs.appendChild(a); return a; }

async function send() {
  if (busy) { controller?.abort(); return; }
  const text = inp.value.trim();
  if (!text && !files.length) return;

  const useFiles = files.slice(); files = []; renderFiles();
  const docs = useFiles.filter((f) => f.kind === "text"), imgs = useFiles.filter((f) => f.kind === "image"), bad = useFiles.filter((f) => f.kind === "unsupported");
  greetBox.style.display = "none"; msgs.classList.add("active"); mainEl.classList.add("started");
  inp.value = ""; inp.style.height = "auto";
  addUserMsg(text || "(только вложение)", useFiles);
  const ai = addAiMsg();

  let promptText = text || (docs.length ? "Прочитай файл и кратко расскажи, о чём он." : "Опиши, что на изображении.");
  const base = promptText;
  for (const f of docs) promptText += `\n\nФайл «${f.name}»${f.truncated ? " (показано только начало)" : ""}:\n<<<\n${f.text}\n>>>`;
  if (docs.length && isEditRequest(base)) promptText += `\n\nВерни полный исправленный текст целиком одним блоком <artifact type="document" title="...">...</artifact> и коротко опиши, что изменено.`;
  let userContent = promptText, notes = [];
  if (imgs.length) {
    if (CONFIG.vision) userContent = [{ type: "text", text: promptText }, ...imgs.map((i) => ({ type: "image_url", image_url: { url: i.dataUrl } }))];
    else notes.push("Просмотр изображений пока не подключён к серверу модели: изображение не отправлено.");
  }
  if (bad.length) notes.push("Не удалось прочитать: " + bad.map((f) => `${f.name} (${f.note})`).join("; "));
  if (docs.some((f) => f.truncated)) notes.push("Длинный файл обрезан: модель видит только начало.");

  busy = true; sndBtn.textContent = "■"; updBtn();
  ai.innerHTML = `<div class="status"><span class="pulse"></span><span class="stt">Ксенон думает…</span></div>`;
  const t0 = Date.now(); const timer = setInterval(() => { const s = ai.querySelector(".stt"); if (s) s.textContent = `Ксенон думает… ${Math.round((Date.now() - t0) / 1000)} с`; }, 500);
  controller = new AbortController();
  try {
    if (!apiBase || !(await isServerUp(apiBase))) { await refreshApi(); }
    if (!apiBase) throw new Error("нейросеть выключена или адрес не задан");
    const r = await ask({
      baseUrl: apiBase, history, userContent, userText: text, hasFiles: docs.length > 0, signal: controller.signal,
      onPartial: (raw) => { const v = viewState(raw); if (v.phase === "answer") { const sv = streamingView(v.answer); renderSegments(ai, sv.segments, sv.pending, false); } },
    });
    clearInterval(timer);
    renderSegments(ai, parseArtifacts(r.answer), null, true);
    for (const n of notes) { const d = document.createElement("div"); d.className = "note"; d.textContent = n; ai.appendChild(d); }
    history.push({ role: "user", content: promptText }, { role: "assistant", content: r.answer });
  } catch (e) {
    clearInterval(timer);
    ai.innerHTML = "";
    const d = document.createElement("div"); d.className = "note";
    d.textContent = e.name === "AbortError" ? "Остановлено." : "Нет связи с нейросетью (" + e.message + "). Проверьте, что сервер запущен, и повторите.";
    ai.appendChild(d);
    if (e.name !== "AbortError") refreshApi();
  } finally { busy = false; controller = null; sndBtn.textContent = "^"; updBtn(); scrollDown(); }
}

inp.oninput = function () { this.style.height = "auto"; this.style.height = this.scrollHeight + "px"; updBtn(); };
sndBtn.onclick = send;
inp.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };

$("newBtn").onclick = () => {
  controller?.abort();
  msgs.innerHTML = ""; msgs.classList.remove("active"); mainEl.classList.remove("started"); greetBox.style.display = "flex";
  inp.value = ""; inp.style.height = "auto"; files = []; renderFiles();
  history = []; arts.clear(); activeId = null; closePanel(); refreshOpenBtn(); updBtn();
  if (window.setG) window.setG();
};
