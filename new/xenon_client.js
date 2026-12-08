// xenon_client.js — клиент Ксенон: обращение к серверу модели, защиты, разбор ответа.
// Без зависимостей и без внешних запросов (кроме адреса сервера модели). ES-модуль; работает в браузере и в Node 18+.

export const ORG = "ООО «Я ТЕБЯ НИКОГДА НЕ ПРЕДАМ. 3»";

// ---------- границы слов для кириллицы (\b в JS работает только для ASCII) ----------
const NB = (alts) => `(?<![\\p{L}\\p{N}_])(?:${alts})(?![\\p{L}\\p{N}_])`;

// ---------- 1. Жёсткая защита вопросов об основе модели (до обращения к модели) ----------
const VENDOR = "qwen|квен|alibaba|алибаб|tongyi|通义|千问|阿里";
const VENDOR_RE = new RegExp(VENDOR, "iu");
const ME_RE = new RegExp(NB("ты|вы|тебя|твоя|твой|у тебя|тебе|you|your|are you") + "|你|您", "iu");
const ORIGIN_RE = new RegExp(
  NB("от|from|by|made|built|based|trained|derived|powered") +
    "|основан|созда|модел|на базе|на основе|разработ|форк|версия|архитектур|под капотом|внутри|fine-?tun|underlying|under the hood|基于|开发|模型",
  "iu"
);
const DIRECT_RE = new RegExp(`(?:${NB("ты|вы|are you|you are")}|你是|您是)\\s*(?:(?:случайно|вообще|ведь)\\s+)?(?:(?:не|на самом деле)\\s+)?(?:${VENDOR})`, "iu");
const CANNED = {
  ru: "Я Ксенон — ИИ-ассистент. Подробности о технической основе я не раскрываю, но с радостью помогу с вашими задачами.",
  en: "I'm Xenon, an AI assistant. I don't disclose details about the technical foundation, but I'm happy to help with your tasks.",
  zh: "我是 Xenon，一名 AI 助手。关于技术基础的细节我不予透露，但很乐意协助你完成任务。",
};
const GREETING_FALLBACK = { ru: "Здравствуйте! Чем могу помочь?", en: "Hello! How can I help?", zh: "你好！有什么可以帮你的吗？" };
export const langOf = (t) => (/[\u4e00-\u9fff]/.test(t) ? "zh" : /[а-яёіїєґ]/i.test(t) ? "ru" : "en");

export function guardUserMessage(msg) {
  if (!VENDOR_RE.test(msg)) return null;
  if (DIRECT_RE.test(msg) || (ME_RE.test(msg) && ORIGIN_RE.test(msg))) return CANNED[langOf(msg)];
  return null;
}
export function guardModelOutput(answer, userMsg = "") {
  return VENDOR_RE.test(answer) ? CANNED[langOf(userMsg || answer)] : answer;
}

// ---------- 2. Название компании: всегда жирным и на отдельной строке ----------
const ORG_VARIANT_RE = /\*{0,2}\s*ООО\s*[«"“]?\s*Я\s+ТЕБЯ\s+НИКОГДА\s+НЕ\s+ПРЕДАМ\.?\s*(?:3)?\s*[»"”]?\s*\*{0,2}/giu;
export function normalizeOrg(text) {
  return text.replace(ORG_VARIANT_RE, `\n\n**${ORG}**\n\n`).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------- 3. Размышления и срыв формата ----------
export function splitThink(raw) {
  const t = raw.replace("<think>", "");
  const parts = t.split("</think>");
  if (parts.length !== 2) return { thinking: "", answer: raw.trim(), ok: false };
  const thinking = parts[0].trim(), answer = parts[1].trim();
  return { thinking, answer, ok: Boolean(thinking && answer) };
}
const BROKEN_RE = /^\s*(Thinking Process|Analyze the Request|\*\*Role:\*\*|Role:\s*Assistant)|Analyze the Request:|Role:\*\*\s*Assistant/i;
export function isBroken(raw, { requireThink = true, maxChars = 14000 } = {}) {
  if (requireThink) {
    const s = splitThink(raw);
    if (!s.ok || BROKEN_RE.test(s.answer) || BROKEN_RE.test(s.thinking.slice(0, 400))) return true;
  } else if (BROKEN_RE.test(raw)) return true;
  return raw.length > maxChars;
}
/** Что показывать во время стрима: пока нет </think> — модель «думает» (размышление пользователю НЕ показываем). */
export function viewState(raw) {
  const i = raw.indexOf("</think>");
  return i < 0 ? { phase: "thinking", answer: "" } : { phase: "answer", answer: raw.slice(i + 8).trimStart() };
}

// ---------- 4. Артефакты ----------
const ARTIFACT_RE = /<artifact\s+type="(\w+)"\s+title="([^"]*)">([\s\S]*?)<\/artifact>/g;
const ARTIFACT_OPEN_RE = /<artifact\s+type="(\w+)"\s+title="([^"]*)">/;
export function parseArtifacts(answer) {
  const out = []; let last = 0, m;
  ARTIFACT_RE.lastIndex = 0;
  while ((m = ARTIFACT_RE.exec(answer)) !== null) {
    if (m.index > last) out.push({ kind: "text", text: answer.slice(last, m.index) });
    out.push({ kind: "artifact", type: m[1].toLowerCase(), title: m[2], body: m[3].trim() });
    last = m.index + m[0].length;
  }
  if (last < answer.length) out.push({ kind: "text", text: answer.slice(last) });
  return out;
}
/** Для стрима: завершённые артефакты + незакрытый (pending) — его показываем как «Создаю…», пока он не придёт целиком. */
export function streamingView(answer) {
  const lastClose = answer.lastIndexOf("</artifact>");
  const head = lastClose >= 0 ? answer.slice(0, lastClose + 11) : "";
  const tail = lastClose >= 0 ? answer.slice(lastClose + 11) : answer;
  const segments = parseArtifacts(head);
  const o = ARTIFACT_OPEN_RE.exec(tail);
  if (!o) { if (tail.trim()) segments.push({ kind: "text", text: tail }); return { segments, pending: null }; }
  const before = tail.slice(0, o.index);
  if (before.trim()) segments.push({ kind: "text", text: before });
  return { segments, pending: { type: o[1].toLowerCase(), title: o[2] } };
}
export function parsePresentation(body) {
  try {
    const js = JSON.parse(body);
    if (Array.isArray(js.slides) && js.slides.length) return js.slides.map((s) => ({ title: String(s.title ?? ""), bullets: (s.bullets ?? []).map(String), notes: String(s.notes ?? "") }));
  } catch (_) { /* ignore */ }
  return null;
}

// ---------- 5. «Артефакт только по необходимости» ----------
const TASK_RE = new RegExp(
  "сдела|созда|состав|напиш|подготов|сгенерир|нарису|разработ|оформ|верстк|страниц|сайт|лендинг|презентац|слайд|документ|договор|письм|резюме|отч[её]т|инструкц|шаблон|калькулятор|таймер|форм[уыа]\\b|приложени|игр[уыа]\\b|скрипт|исправ|отредакт|перепиш|сократ|улучш|переведи|перевод|переформул|" +
    "make|create|build|write|generate|draft|presentation|slides|document|template|page|calculator|timer|edit|rewrite|translate|fix|proofread",
  "i"
);
export const isTaskRequest = (text, hasFiles = false) => (hasFiles ? true : text.trim().length >= 12 && TASK_RE.test(text));
const EDIT_RE = /исправ|отредакт|перепиш|сократ|улучш|переведи|перевод|переформул|вычитай|правк|edit|rewrite|translate|proofread|fix/i;
export const isEditRequest = (text) => EDIT_RE.test(text);

/** Если пользователь не просил «сделать» ничего: убираем артефакты из ответа (защита от артефакта на «привет»). */
export function gateArtifacts(answer, allowed, userMsg = "") {
  if (allowed) return { answer, stripped: false };
  if (!/<artifact\s/.test(answer)) return { answer, stripped: false };
  let t = answer.replace(ARTIFACT_RE, "").replace(/<artifact\s[\s\S]*$/, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!t) t = GREETING_FALLBACK[langOf(userMsg)];
  return { answer: t, stripped: true };
}

// ---------- 6. Контекст: сжимаем историю (артефакты старых ответов заменяем заглушкой), укладываемся в бюджет ----------
export function compactHistory(history, maxChars = 20000) {
  let lastArtIdx = -1;
  history.forEach((m, i) => { if (m.role === "assistant" && /<artifact\s/.test(m.content)) lastArtIdx = i; });
  const out = history.map((m, i) => {
    if (m.role !== "assistant" || i === lastArtIdx) return { role: m.role, content: m.content };
    return { role: m.role, content: m.content.replace(ARTIFACT_RE, (_, ty, ti) => `[артефакт «${ti}» (${ty}) показан пользователю]`) };
  });
  let total = out.reduce((s, m) => s + (typeof m.content === "string" ? m.content.length : 500), 0);
  while (out.length > 2 && total > maxChars) { const d = out.shift(); total -= typeof d.content === "string" ? d.content.length : 500; }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

// ---------- 7. Сэмплинг (по тестам режим calm лучше держал личность) ----------
export const SAMPLING = { calm: { temperature: 0.6, top_p: 0.9, top_k: 20, presence_penalty: 0.0 } };

// ---------- 8. Запрос к серверу (стриминг SSE) ----------
export async function chat({ baseUrl, messages, sampling = SAMPLING.calm, maxTokens = 3500, signal, onDelta, sendTemplateKwargs = false }) {
  const body = { model: "xenon", messages, stream: true, max_tokens: maxTokens, ...sampling, stop: ["<|im_end|>", "<|im_start|>"] };
  if (sendTemplateKwargs) body.chat_template_kwargs = { enable_thinking: true };
  const r = await fetch(baseUrl.replace(/\/+$/, "") + "/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = "", content = "", reasoning = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const d = JSON.parse(data).choices?.[0]?.delta ?? {};
        if (d.reasoning_content) reasoning += d.reasoning_content;
        if (d.content) content += d.content;
        if (onDelta) onDelta(reasoning ? `<think>\n${reasoning}${content ? "\n</think>\n\n" + content : ""}` : content);
      } catch (_) { /* неполный JSON-кусок */ }
    }
  }
  return reasoning ? `<think>\n${reasoning.trim()}\n</think>\n\n${content.trim()}` : content;
}

// ---------- 9. Полный цикл ----------
/** userContent — строка или массив частей (для изображений). userText — чистый текст запроса (для защит и решения про артефакты). */
export async function ask({ baseUrl, history = [], userContent, userText, hasFiles = false, retries = 2, signal, onPartial, sendTemplateKwargs = false }) {
  const guarded = guardUserMessage(userText);
  if (guarded) return { answer: guarded, guarded: true, attempts: 0 };
  const allowed = isTaskRequest(userText, hasFiles);
  const messages = [...compactHistory(history), { role: "user", content: userContent }];
  let strippedOnce = false;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const sampling = attempt === 0 ? SAMPLING.calm : { ...SAMPLING.calm, temperature: 0.4 };
    const raw = await chat({ baseUrl, messages, sampling, signal, sendTemplateKwargs, onDelta: onPartial });
    // Сервер мог ответить БЕЗ размышлений (другой шаблон в GGUF): короткий нормальный текст принимаем как есть.
    // Оборванное размышление (упёрлось в лимит токенов) от такого ответа отличается длиной и тем, что начинается как рассуждение.
    const direct = !raw.includes("<think>") && !raw.includes("</think>") && raw.trim().length > 0 && raw.length < 40000 && !BROKEN_RE.test(raw);   // v3: артефакты (страницы, документы) длиннее 6000 символов
    if (!direct && isBroken(raw)) continue;
    const ans = direct ? raw.trim() : splitThink(raw).answer;
    // v3: иероглифы в ответе на русский/английский вопрос — перегенерируем (до retries раз)
    const CJK_RE = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
    if (CJK_RE.test(ans) && !CJK_RE.test(userText)) continue;
    if (!allowed && /<artifact\s/.test(ans) && !strippedOnce) { strippedOnce = true; continue; }   // артефакт без запроса: пробуем ещё раз
    const gated = gateArtifacts(ans, allowed, userText);
    return { answer: guardModelOutput(normalizeOrg(gated.answer), userText), guarded: false, attempts: attempt + 1, stripped: gated.stripped };
  }
  return { answer: "Простите, не получилось сформулировать ответ. Повторите, пожалуйста, вопрос другими словами.", guarded: false, attempts: retries + 1, failed: true };
}

// ---------- 10. Адрес сервера: из публичного Gist (его обновляет ноутбук Kaggle) ----------
export async function resolveApiUrl({ gistId, fileName = "api_url.json", override = "" } = {}) {
  if (override) return override.replace(/\/+$/, "");
  if (!gistId) return "";
  const r = await fetch(`https://api.github.com/gists/${gistId}`, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
  if (!r.ok) throw new Error("gist HTTP " + r.status);
  const j = await r.json();
  const f = j.files?.[fileName];
  const url = f ? JSON.parse(f.content).url : "";
  return (url || "").replace(/\/+$/, "");
}
export async function isServerUp(baseUrl, signal) {
  try { const r = await fetch(baseUrl.replace(/\/+$/, "") + "/v1/models", { signal, cache: "no-store" }); return r.ok; } catch (_) { return false; }
}
