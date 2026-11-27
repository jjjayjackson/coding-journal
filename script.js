const TABLE = "coding_journal_pages";

const config = window.CODING_JOURNAL_SUPABASE;
const supabase =
  config && window.supabase && config.url && config.key
    ? window.supabase.createClient(config.url, config.key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      })
    : null;

const leftSheet = document.querySelector("#sheet-left");
const rightSheet = document.querySelector("#sheet-right");
const leaf = document.querySelector("#leaf");
const leafFront = document.querySelector("#leaf-front");
const leafBack = document.querySelector("#leaf-back");
const prevButton = document.querySelector("#prev");
const nextButton = document.querySelector("#next");
const status = document.querySelector("#status");
const singleQuery = window.matchMedia("(max-width: 720px)");

let pages = [];
let spread = 0;
let turning = false;
let pending = 0;

function isSingle() {
  return singleQuery.matches;
}

function stepSize() {
  return isSingle() ? 1 : 2;
}

function sideFor(column) {
  if (isSingle()) return "single";
  return column;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const PLUS_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>`;
const COPY_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="7" height="7" rx="1"/><path d="M10.5 5.5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v5.5a1 1 0 0 0 1 1h1.5"/></svg>`;
const PASTE_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="3.5" width="8" height="10" rx="1"/><path d="M6.5 3.5v-.7a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v.7"/></svg>`;

function blocksFromStored(body) {
  if (!Array.isArray(body) || body.length === 0) return [{ type: "text", text: "" }];
  const blocks = [];
  for (const item of body) {
    if (typeof item === "string") blocks.push({ type: "text", text: item });
    else if (item && item.type === "code") blocks.push({ type: "code", text: String(item.text ?? "") });
    else if (item && item.type === "text") blocks.push({ type: "text", text: String(item.text ?? "") });
  }
  return blocks.length ? blocks : [{ type: "text", text: "" }];
}

function displayBlocks(blocks) {
  const list = (blocks || []).map((block) => ({ type: block.type, text: block.text }));
  if (!list.length) list.push({ type: "text", text: "" });
  return list;
}

function pageHasWriting(page) {
  if ((page.title || "").trim()) return true;
  return (page.body || []).some((block) => block.type === "code" || block.text.trim());
}

function formatStamp(date) {
  const month = date.toLocaleString("en-US", { month: "short" });
  const time = date.toLocaleString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${month} ${date.getDate()}, ${time}`;
}

const STAMP_GAP_MS = 10 * 60 * 1000;

function stampTime(value) {
  if (!value || !value.includes("T")) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

function stampLabel(value) {
  const time = stampTime(value);
  if (time === null) return value || "";
  return formatStamp(new Date(time));
}

function latestStamp(except) {
  let latest = null;
  for (const page of pages) {
    if (page === except || page.kind !== "entry") continue;
    const time = stampTime(page.kicker);
    if (time === null) continue;
    if (latest === null || time > latest) latest = time;
  }
  return latest;
}

function blockMarkup(block) {
  if (block.type === "code") {
    return `
      <div class="code-block">
        <div class="code-tools">
          <button type="button" class="code-tool code-copy" aria-label="Copy">${COPY_ICON}</button>
          <button type="button" class="code-tool code-paste" aria-label="Paste">${PASTE_ICON}</button>
        </div>
        <textarea class="code" spellcheck="false" aria-label="Code">${escapeHtml(block.text)}</textarea>
      </div>
    `;
  }

  return `
    <div class="text-block">
      <button type="button" class="plus" aria-label="Insert code block">${PLUS_ICON}</button>
      <p class="text" contenteditable="plaintext-only" spellcheck="true">${escapeHtml(block.text)}</p>
    </div>
  `;
}

function pageMarkup(page, side) {
  if (!page) {
    return `<div class="page side-${side}"></div>`;
  }

  const number = `<span class="page-num">${pages.indexOf(page) + 1}</span>`;
  const index = pages.indexOf(page);

  if (page.kind === "title") {
    return `
      <div class="page title-page side-${side}">
        <p class="page-kicker">${escapeHtml(page.kicker)}</p>
        <h1 class="page-title">${escapeHtml(page.title)}</h1>
        <div class="page-body"><p>${escapeHtml(page.body)}</p></div>
        ${number}
      </div>
    `;
  }

  const blocks = displayBlocks(page.body).map(blockMarkup).join("");
  const title = page.title
    ? `<h2 class="page-title" contenteditable="plaintext-only" spellcheck="true">${escapeHtml(page.title)}</h2>`
    : "";
  const label = stampLabel(page.kicker);

  return `
    <div class="page side-${side}" data-index="${index}">
      <p class="page-kicker"${label ? "" : " hidden"}>${escapeHtml(label)}</p>
      ${title}
      <div class="page-body"><div class="blocks">${blocks}</div></div>
      ${number}
    </div>
  `;
}

function fitCode(area) {
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
}

function mountSheet(sheet) {
  sheet.querySelectorAll("textarea.code").forEach(fitCode);
  if (flowing || turning) return;
  const pageEl = sheet.querySelector(".page[data-index]");
  if (pageEl) ensureTypingLine(pageEl);
}

let flowing = false;
let resumeCaret = null;
let resizeTimer = null;

function isOverflowing(element) {
  return element.scrollHeight > element.clientHeight + 2;
}

function softenBreak(text, best, isCode) {
  if (best <= 0 || best >= text.length) return best;
  const newline = text.lastIndexOf("\n", best - 1);
  const space = isCode ? -1 : text.lastIndexOf(" ", best - 1);
  const at = Math.max(newline, space);
  if (at < 0 || best - at > 80) return best;
  return at + 1;
}

function largestPrefix(body, fitting, last) {
  const full = last.text;
  const applyLast = (text) => {
    last.text = text;
    body.innerHTML = `<div class="blocks">${fitting.map(blockMarkup).join("")}</div>`;
    body.querySelectorAll("textarea.code").forEach(fitCode);
  };

  applyLast("");
  if (isOverflowing(body)) {
    last.text = full;
    return 0;
  }

  let lo = 0;
  let hi = full.length;
  let best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    applyLast(full.slice(0, mid));
    if (!isOverflowing(body)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  last.text = full;
  return softenBreak(full, best, last.type === "code");
}

function splitToFit(blocks, width, height, continueEmpty) {
  const fitting = blocks.map((block) => ({ type: block.type, text: block.text }));
  const host = document.createElement("div");
  host.className = "page";
  host.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;height:auto;display:block;";
  const body = document.createElement("div");
  body.className = "page-body";
  body.style.width = `${width}px`;
  body.style.height = `${height}px`;
  body.style.maxWidth = "none";
  body.style.overflow = "hidden";
  host.appendChild(body);
  document.body.appendChild(host);

  const apply = () => {
    body.innerHTML = `<div class="blocks">${fitting.map(blockMarkup).join("")}</div>`;
    body.querySelectorAll("textarea.code").forEach(fitCode);
  };

  try {
    apply();
    if (!isOverflowing(body)) return { kept: fitting, rest: null };

    const rest = [];
    let guard = 0;
    while (isOverflowing(body) && fitting.length && guard++ < 80) {
      const last = fitting[fitting.length - 1];
      if (!last.text) {
        if (fitting.length === 1) break;
        const carryCaret = continueEmpty && !rest.length && last.type === "text";
        fitting.pop();
        if (carryCaret) rest.unshift({ type: "text", text: "" });
        apply();
        continue;
      }

      const full = last.text;
      const prefix = largestPrefix(body, fitting, last);
      if (prefix >= full.length) break;
      const tail = full.slice(prefix);
      last.text = full.slice(0, prefix);
      if (!last.text) fitting.pop();
      if (rest[0]?.type === last.type) rest[0].text = tail + rest[0].text;
      else rest.unshift({ type: last.type, text: tail });
      apply();
    }

    if (!fitting.length) fitting.push({ type: "text", text: "" });
    return { kept: fitting, rest: rest.length ? rest : null };
  } finally {
    host.remove();
  }
}

function withTypingLine(blocks, width, height) {
  if (!blocks.length) return [{ type: "text", text: "" }];
  if (blocks[blocks.length - 1].type === "text") return blocks;
  const trial = blocks.concat([{ type: "text", text: "" }]);
  if (!splitToFit(trial, width, height, false).rest) return trial;
  return blocks;
}

function stripPlaceholder(blocks) {
  if (!pageHasWriting({ title: "", body: blocks })) return [];
  return (blocks || []).map((block) => ({ type: block.type, text: block.text }));
}

function joinBodies(tail, existing) {
  const base = stripPlaceholder(existing);
  const out = tail.map((block) => ({ type: block.type, text: block.text }));
  if (!out.length) return base.length ? base : [{ type: "text", text: "" }];
  if (!base.length) return out;
  const last = out[out.length - 1];
  if (last.type === base[0].type) {
    base[0] = { ...base[0], text: last.text + base[0].text };
    return out.slice(0, -1).concat(base);
  }
  return out.concat(base);
}

function claimNextPage(index) {
  const source = pages[index];
  const following = pages[index + 1];
  if (following && following.kind === "entry" && !pageHasWriting(following)) return following;

  const created = blankEntry();
  if (!Number.isInteger(source.position)) source.position = nextPosition();
  created.position = source.position + 1;
  created.needsRoom = true;
  pages.splice(index + 1, 0, created);
  for (const later of pages.slice(index + 2)) {
    if (Number.isInteger(later.position)) later.position += 1;
  }
  return created;
}

function captureCaret(pageEl) {
  const active = document.activeElement;
  if (!pageEl.contains(active)) return null;
  const blocks = [...pageEl.querySelectorAll(".text-block, .code-block")];
  if (active.classList.contains("code")) {
    return {
      block: blocks.indexOf(active.closest(".code-block")),
      offset: active.selectionStart ?? 0,
      type: "code",
    };
  }
  if (active.classList.contains("text")) {
    return {
      block: blocks.indexOf(active.closest(".text-block")),
      offset: caretOffset(active),
      type: "text",
    };
  }
  return null;
}

function applyCaret(index, caret) {
  if (!caret) return;
  const sheet = index === spread ? leftSheet : (!isSingle() && index === spread + 1 ? rightSheet : null);
  if (!sheet) return;
  const blocks = [...sheet.querySelectorAll(".text-block, .code-block")];
  const target = blocks[caret.block];
  if (!target) return;
  if (caret.type === "code") {
    const area = target.querySelector(".code");
    area.focus();
    const pos = Math.min(caret.offset, area.value.length);
    area.setSelectionRange(pos, pos);
    return;
  }
  placeCaret(target.querySelector(".text"), caret.offset);
}

function applyResume() {
  if (!resumeCaret) return;
  const caret = resumeCaret;
  resumeCaret = null;
  applyCaret(caret.index, caret);
}

function ensureTypingLine(pageEl) {
  const page = pages[Number(pageEl.dataset.index)];
  const blocks = page.body || [];
  if (!blocks.length || blocks[blocks.length - 1].type === "text") return false;
  const body = pageEl.querySelector(".page-body");
  if (!body) return false;
  const trial = withTypingLine(blocks, body.clientWidth, body.clientHeight);
  if (trial === blocks) return false;
  page.body = trial;
  pageEl.querySelector(".blocks").innerHTML = trial.map(blockMarkup).join("");
  pageEl.querySelectorAll("textarea.code").forEach(fitCode);
  return true;
}

function lastBlockOfType(blocks, type) {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].type === type) return i;
  }
  return Math.max(0, blocks.length - 1);
}

function flowPage(pageEl, persist = true) {
  if (flowing || turning || !pageEl?.dataset.index) return;
  const start = Number(pageEl.dataset.index);
  const page = pages[start];
  if (!page || page.kind === "title") return;

  const body = pageEl.querySelector(".page-body");
  if (!body || !body.clientHeight) {
    if (persist) debouncing(page);
    return;
  }
  page.body = blocksFromPageEl(pageEl);

  if (!isOverflowing(body)) {
    const caret = captureCaret(pageEl);
    const added = ensureTypingLine(pageEl);
    if (added && caret) applyCaret(start, caret);
    if (persist || added) debouncing(page);
    return;
  }

  flowing = true;
  try {
    const before = captureCaret(pageEl);
    const box = { width: body.clientWidth, height: body.clientHeight };
    const original = page.body.map((block) => ({ type: block.type, text: block.text }));
    const atEnd = before
      && before.block === original.length - 1
      && before.offset === (original[before.block]?.text.length || 0);
    const continueEmpty = Boolean(
      before
      && before.type === "text"
      && before.block === original.length - 1
      && !original[before.block].text,
    );

    const touched = [];
    let index = start;
    let guard = 0;
    while (guard++ < 24) {
      const current = pages[index];
      const snapshot = current.body.map((block) => ({ type: block.type, text: block.text }));
      const split = splitToFit(current.body, box.width, box.height, continueEmpty && index === start);
      if (split.rest && split.kept.every((block) => !block.text)) {
        current.body = snapshot;
        touched.push(current);
        break;
      }
      current.body = withTypingLine(split.kept, box.width, box.height);
      touched.push(current);
      if (!split.rest) break;
      const next = claimNextPage(index);
      const wasEmpty = !pageHasWriting(next);
      next.body = joinBodies(split.rest, stripPlaceholder(next.body));
      if (wasEmpty) noteWrite(next, null, true);
      index += 1;
    }
    ensureDraft();

    let destIndex = start;
    let caret = before;
    if (before) {
      if (atEnd) {
        destIndex = index;
        const blocks = pages[index].body;
        const block = lastBlockOfType(blocks, before.type);
        caret = { block, offset: blocks[block].text.length, type: before.type };
      } else {
        const kept = pages[start].body;
        const block = kept[before.block];
        if (block && block.type === before.type && before.offset <= block.text.length) {
          caret = before;
        } else {
          destIndex = Math.min(index, start + 1);
          const keptLen = block && block.type === before.type ? block.text.length : 0;
          caret = { block: 0, offset: Math.max(0, before.offset - keptLen), type: before.type };
        }
      }
    }

    const titleFocused = document.activeElement?.classList.contains("page-title");
    paint();

    if (before && destIndex >= spread + stepSize()) {
      const nextSpread = spread + stepSize();
      if (destIndex >= nextSpread + stepSize()) {
        spread = isSingle() ? destIndex : destIndex - (destIndex % 2);
        paint();
        applyCaret(destIndex, caret);
      } else {
        resumeCaret = { index: destIndex, ...caret };
        const turned = turn(1);
        if (!turned) {
          resumeCaret = null;
          applyCaret(destIndex, caret);
        }
      }
    } else if (before) {
      applyCaret(destIndex, caret);
    } else if (titleFocused) {
      const heading = document.querySelector(".sheet .page-title");
      if (heading) {
        heading.focus();
        placeCaret(heading, heading.textContent.length);
      }
    }

    for (const item of touched) debouncing(item);
  } finally {
    flowing = false;
  }
}

function revealFollowingPage() {
  if (!isSingle()) {
    const following = pages[spread + 1];
    if (following && !rightSheet.querySelector(".page[data-index]")) {
      rightSheet.innerHTML = pageMarkup(following, "right");
      mountSheet(rightSheet);
    }
  }
  prevButton.disabled = turning || spread <= 0;
  nextButton.disabled = turning || spread + stepSize() >= pages.length;
}

function setFace(face, page, side) {
  face.innerHTML = pageMarkup(page, side);
}

function paint() {
  if (!isSingle() && spread % 2) spread -= spread % 2;

  leftSheet.innerHTML = pageMarkup(pages[spread], sideFor("left"));
  rightSheet.innerHTML = isSingle() ? "" : pageMarkup(pages[spread + 1], "right");
  mountSheet(leftSheet);
  mountSheet(rightSheet);

  prevButton.disabled = turning || spread <= 0;
  nextButton.disabled = turning || spread + stepSize() >= pages.length;
}

function finishTurn() {
  if (!turning) return;
  spread += pending;
  pending = 0;
  turning = false;
  leaf.className = "leaf";
  paint();
  applyResume();
}

function turn(direction) {
  const step = stepSize();
  syncVisible();
  if (turning) return false;
  if (direction < 0 && spread <= 0) return false;
  if (direction > 0 && spread + step >= pages.length) return false;

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion) {
    spread += direction * step;
    paint();
    applyResume();
    return true;
  }

  turning = true;
  pending = direction * step;
  prevButton.disabled = true;
  nextButton.disabled = true;

  if (direction > 0) {
    if (isSingle()) {
      setFace(leafFront, pages[spread], "single");
      setFace(leafBack, pages[spread + 1], "single");
      leftSheet.innerHTML = pageMarkup(pages[spread + 1], "single");
    } else {
      setFace(leafFront, pages[spread + 1], "right");
      setFace(leafBack, pages[spread + 2], "left");
      rightSheet.innerHTML = pageMarkup(pages[spread + 3], "right");
    }
    leaf.className = "leaf is-on from-right flip-next";
    watchFlip();
    return true;
  }

  if (isSingle()) {
    setFace(leafFront, pages[spread], "single");
    setFace(leafBack, pages[spread - 1], "single");
    leftSheet.innerHTML = pageMarkup(pages[spread - 1], "single");
  } else {
    setFace(leafFront, pages[spread], "left");
    setFace(leafBack, pages[spread - 1], "right");
    leftSheet.innerHTML = pageMarkup(pages[spread - 2], "left");
  }
  leaf.className = "leaf is-on from-left flip-prev";
  watchFlip();
  return true;
}

function watchFlip() {
  const started = performance.now();
  const check = () => {
    if (!turning) return;
    const anim = [...leaf.getAnimations()].find(
      (item) => item.animationName === "flip-next" || item.animationName === "flip-prev",
    );
    if ((anim && anim.playState === "finished") || performance.now() - started > 1000) {
      finishTurn();
      return;
    }
    setTimeout(check, 40);
  };
  setTimeout(check, 40);
}

leaf.addEventListener("animationend", (event) => {
  if (event.target !== leaf) return;
  if (event.animationName !== "flip-next" && event.animationName !== "flip-prev") return;
  finishTurn();
});

singleQuery.addEventListener("change", () => {
  if (turning) return;
  syncVisible();
  paint();
  const left = leftSheet.querySelector(".page[data-index]");
  if (left) flowPage(left, false);
});

window.addEventListener("resize", () => {
  if (turning) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (turning) return;
    syncVisible();
    const left = leftSheet.querySelector(".page[data-index]");
    if (left) flowPage(left, false);
    if (turning) return;
    const right = rightSheet.querySelector(".page[data-index]");
    if (right) flowPage(right, false);
  }, 150);
});

function pageFromRow(row) {
  if (row.kind === "title") {
    const paragraphs = Array.isArray(row.body)
      ? row.body.filter((paragraph) => typeof paragraph === "string")
      : [];
    return {
      id: row.id,
      position: row.position,
      kind: "title",
      kicker: row.kicker || "",
      title: row.title || "",
      body: paragraphs[0] || "",
    };
  }

  return {
    id: row.id,
    position: row.position,
    kind: "entry",
    kicker: row.kicker || "",
    title: row.title || "",
    body: blocksFromStored(row.body),
    draft: false,
  };
}

function blankEntry() {
  return {
    id: null,
    position: null,
    kind: "entry",
    kicker: "",
    title: "",
    body: [{ type: "text", text: "" }],
    draft: true,
  };
}

function isBlankEntry(page) {
  if (!page || page.kind === "title") return false;
  return !pageHasWriting(page);
}

function ensureDraft() {
  const last = pages[pages.length - 1];
  if (!last || !isBlankEntry(last)) pages.push(blankEntry());
}

function blocksFromPageEl(pageEl) {
  return [...pageEl.querySelectorAll(".text-block, .code-block")].map((block) => {
    if (block.classList.contains("code-block")) {
      return { type: "code", text: block.querySelector(".code").value };
    }
    return { type: "text", text: block.querySelector(".text").textContent.replaceAll("\u00a0", " ") };
  });
}

function syncVisible() {
  for (const sheet of [leftSheet, rightSheet]) {
    const pageEl = sheet.querySelector(".page[data-index]");
    if (!pageEl) continue;
    const page = pages[Number(pageEl.dataset.index)];
    if (!page || page.kind === "title") continue;
    const title = pageEl.querySelector(".page-title");
    if (title) page.title = title.textContent.replaceAll("\u00a0", " ");
    page.body = blocksFromPageEl(pageEl);
  }
}

function caretOffset(element) {
  const selection = document.getSelection();
  if (!selection || !selection.rangeCount || !element.contains(selection.anchorNode)) {
    return element.textContent.length;
  }
  const range = selection.getRangeAt(0);
  const before = range.cloneRange();
  before.selectNodeContents(element);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().length;
}

function placeCaret(element, offset) {
  element.focus();
  const selection = document.getSelection();
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let node = walker.nextNode();
  while (node) {
    if (remaining <= node.textContent.length) {
      range.setStart(node, remaining);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    remaining -= node.textContent.length;
    node = walker.nextNode();
  }
  range.selectNodeContents(element);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function showKicker(page, pageEl) {
  const kicker = pageEl.querySelector(".page-kicker");
  if (!kicker) return;
  const label = stampLabel(page.kicker);
  kicker.hidden = !label;
  kicker.textContent = label;
}

function noteWrite(page, pageEl, writingJustBegan) {
  if (!writingJustBegan || !page || page.kicker || !pageHasWriting(page)) return;
  const now = new Date();
  const recent = latestStamp(page);
  if (recent !== null && now.getTime() - recent < STAMP_GAP_MS) return;
  page.kicker = now.toISOString();
  if (pageEl) showKicker(page, pageEl);
}

const LOCAL_STORAGE_KEY = "coding-journal-pages";

let saveTimer = null;
let pageToSave = null;

function pageRecord(page, updatedAt) {
  return {
    id: page.id,
    position: page.position,
    kind: page.kind,
    kicker: page.kicker || "",
    title: page.title || "",
    body: storedBody(page.body),
    updatedAt,
  };
}

function saveToLocalStorage(updatedAt) {
  const entries = pages
    .filter((page) => page.kind === "entry" && pageHasWriting(page))
    .map((page) => pageRecord(page, updatedAt));

  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify({
    entries,
    updatedAt,
  }));
}

async function uploadToSupabase(page, updatedAt) {
  if (!supabase || page.kind === "title") return;
  if (page.draft && !pageHasWriting(page)) return;

  const row = {
    kicker: page.kicker || "",
    title: page.title || "",
    body: storedBody(page.body),
    updated_at: updatedAt,
  };

  if (!page.id) {
    if (page.needsRoom && Number.isInteger(page.position)) {
      const movers = pages
        .filter((item) => item !== page && item.id && item.position >= page.position)
        .sort((a, b) => b.position - a.position);
      for (const item of movers) {
        const { error } = await supabase.from(TABLE).update({ position: item.position }).eq("id", item.id);
        if (error) throw error;
      }
      page.needsRoom = false;
    }
    row.position = Number.isInteger(page.position) ? page.position : nextPosition();
    row.kind = "entry";
    const { data, error } = await supabase.from(TABLE).insert(row).select("id, position").single();
    if (error) throw error;
    page.id = data.id;
    page.position = data.position;
    page.draft = false;
    ensureDraft();
    revealFollowingPage();
    saveToLocalStorage(updatedAt);
    return;
  }

  const { error } = await supabase.from(TABLE).update(row).eq("id", page.id);
  if (error) throw error;
}

let saveQueue = Promise.resolve();

async function save(page) {
  const updatedAt = new Date().toISOString();
  saveToLocalStorage(updatedAt);

  saveQueue = saveQueue
    .then(() => uploadToSupabase(page, updatedAt))
    .then(() => {
      if (status.textContent === "Couldn't save.") showStatus("");
    })
    .catch((error) => {
      console.error(error);
      showStatus("Couldn't save.");
    });
}

function debouncing(page) {
  if (pageToSave && pageToSave !== page) save(pageToSave);
  pageToSave = page;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const pending = pageToSave;
    pageToSave = null;
    save(pending);
  }, 200);
}

function nextPosition() {
  return pages.reduce((max, page) => Math.max(max, Number.isInteger(page.position) ? page.position : -1), -1) + 1;
}

function storedBody(blocks) {
  return (blocks || [])
    .filter((block) => block.type === "code" || block.type === "text")
    .map((block) => ({ type: block.type, text: block.text }));
}

function renderBlocks(pageEl, blocks, focus) {
  const page = pages[Number(pageEl.dataset.index)];
  const hadWriting = pageHasWriting(page);
  page.body = blocks;
  pageEl.querySelector(".blocks").innerHTML = displayBlocks(blocks).map(blockMarkup).join("");
  mountSheet(pageEl);
  noteWrite(page, pageEl, !hadWriting && pageHasWriting(page));

  const rendered = [...pageEl.querySelectorAll(".text-block, .code-block")];
  const target = rendered[focus.index];
  if (target && focus.type === "code") {
    const area = target.querySelector(".code");
    area.focus();
    fitCode(area);
  } else if (target) {
    placeCaret(target.querySelector(".text"), focus.offset);
  }
  flowPage(pageEl);
}

function insertCodeAt(pageEl, blockEl, offset) {
  const current = blocksFromPageEl(pageEl);
  const index = [...pageEl.querySelectorAll(".text-block, .code-block")].indexOf(blockEl);
  if (index < 0) return;
  const next = [];
  let focusIndex = 0;

  current.forEach((block, blockIndex) => {
    if (blockIndex !== index) {
      next.push(block);
      return;
    }
    if (block.type === "text" && offset !== null) {
      const before = block.text.slice(0, offset);
      const after = block.text.slice(offset);
      if (before) next.push({ type: "text", text: before });
      focusIndex = next.length;
      next.push({ type: "code", text: "" });
      next.push({ type: "text", text: after });
      return;
    }
    next.push(block);
    focusIndex = next.length;
    next.push({ type: "code", text: "" });
    if (current[blockIndex + 1]?.type !== "text") next.push({ type: "text", text: "" });
  });

  renderBlocks(pageEl, next, { type: "code", index: focusIndex });
}

function insertFromCursor(pageEl) {
  const active = document.activeElement;
  if (active?.classList.contains("code") && pageEl.contains(active)) {
    insertCodeAt(pageEl, active.closest(".code-block"), null);
    return;
  }
  const text = active?.classList.contains("text") && pageEl.contains(active)
    ? active
    : null;
  if (!text) return;
  insertCodeAt(pageEl, text.closest(".text-block"), caretOffset(text));
}

function splitParagraph(textEl) {
  const pageEl = textEl.closest(".page");
  const blockEl = textEl.closest(".text-block");
  const current = blocksFromPageEl(pageEl);
  const index = [...pageEl.querySelectorAll(".text-block, .code-block")].indexOf(blockEl);
  const offset = caretOffset(textEl);
  const next = [];
  current.forEach((block, blockIndex) => {
    if (blockIndex !== index || block.type !== "text") {
      next.push(block);
      return;
    }
    next.push({ type: "text", text: block.text.slice(0, offset) });
    next.push({ type: "text", text: block.text.slice(offset) });
  });
  const focusIndex = next.findIndex((block, blockIndex) => blockIndex > index && block.type === "text");
  renderBlocks(pageEl, next, { type: "text", index: focusIndex, offset: 0 });
}

function removeCodeBlock(blockEl) {
  const pageEl = blockEl.closest(".page");
  const current = blocksFromPageEl(pageEl);
  const index = [...pageEl.querySelectorAll(".text-block, .code-block")].indexOf(blockEl);
  const next = [];
  let focusIndex = 0;
  let offset = 0;
  current.forEach((block, blockIndex) => {
    if (blockIndex === index) return;
    const previous = next[next.length - 1];
    if (block.type === "text" && previous?.type === "text") {
      offset = previous.text.length;
      previous.text += block.text;
      focusIndex = next.length - 1;
      return;
    }
    next.push({ ...block });
    if (block.type !== "text") return;
    focusIndex = next.length - 1;
    offset = blockIndex > index ? 0 : block.text.length;
  });
  renderBlocks(pageEl, next.length ? next : [{ type: "text", text: "" }], {
    type: "text",
    index: next.length ? focusIndex : 0,
    offset: next.length ? offset : 0,
  });
}

function mergeWithPrevious(textEl) {
  const pageEl = textEl.closest(".page");
  const blockEl = textEl.closest(".text-block");
  const blocks = [...pageEl.querySelectorAll(".text-block, .code-block")];
  const index = blocks.indexOf(blockEl);
  if (index <= 0) return;
  const previous = blocks[index - 1];
  if (previous.classList.contains("code-block")) {
    const area = previous.querySelector(".code");
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    return;
  }
  const current = blocksFromPageEl(pageEl);
  const offset = current[index - 1].text.length;
  const merged = [];
  current.forEach((block, blockIndex) => {
    if (blockIndex === index && block.type === "text" && merged[merged.length - 1]?.type === "text") {
      merged[merged.length - 1].text += block.text;
      return;
    }
    if (blockIndex === index) return;
    merged.push({ ...block });
  });
  renderBlocks(pageEl, merged, { type: "text", index: index - 1, offset });
}

function flashTool(button, message) {
  button.dataset.feedback = message;
  clearTimeout(button.feedbackTimer);
  button.feedbackTimer = setTimeout(() => {
    delete button.dataset.feedback;
  }, 1200);
}

async function copyCode(button) {
  const text = button.closest(".code-block").querySelector(".code").value;
  try {
    await navigator.clipboard.writeText(text);
    flashTool(button, "Copied");
  } catch (error) {
    console.error(error);
    flashTool(button, "Couldn't copy");
  }
}

async function pasteCode(button) {
  const area = button.closest(".code-block").querySelector(".code");
  try {
    const clip = await navigator.clipboard.readText();
    const start = area.selectionStart ?? area.value.length;
    const end = area.selectionEnd ?? start;
    area.setRangeText(clip, start, end, "end");
    area.focus();
    fitCode(area);
    area.dispatchEvent(new Event("input", { bubbles: true }));
    flashTool(button, "Pasted");
  } catch (error) {
    console.error(error);
    flashTool(button, "Couldn't paste");
  }
}

function onEditorClick(event) {
  const plus = event.target.closest(".plus");
  if (plus) {
    const text = plus.closest(".text-block").querySelector(".text");
    const offset = document.activeElement === text ? caretOffset(text) : text.textContent.length;
    insertCodeAt(plus.closest(".page"), plus.closest(".text-block"), offset);
    return;
  }
  const copy = event.target.closest(".code-copy");
  if (copy) {
    copyCode(copy);
    return;
  }
  const paste = event.target.closest(".code-paste");
  if (paste) pasteCode(paste);
}

function onEditorInput(event) {
  const pageEl = event.target.closest?.(".page");
  if (!pageEl || !pageEl.dataset.index) return;
  const page = pages[Number(pageEl.dataset.index)];
  if (!page || page.kind === "title") return;
  const hadWriting = pageHasWriting(page);
  if (event.target.classList.contains("code")) fitCode(event.target);
  if (event.target.classList.contains("page-title")) {
    page.title = event.target.textContent.replaceAll("\u00a0", " ");
  } else {
    page.body = blocksFromPageEl(pageEl);
  }
  noteWrite(page, pageEl, !hadWriting && pageHasWriting(page));
  flowPage(pageEl);
}

function onEditorMouseDown(event) {
  if (event.target.closest(".plus")) event.preventDefault();
}

for (const sheet of [leftSheet, rightSheet]) {
  sheet.addEventListener("click", onEditorClick);
  sheet.addEventListener("input", onEditorInput);
  sheet.addEventListener("mousedown", onEditorMouseDown);
}

function showStatus(message) {
  status.hidden = !message;
  status.textContent = message || "";
}

async function loadPages() {
  if (!supabase) {
    showStatus("The journal isn't connected.");
    return;
  }

  const { data, error } = await supabase
    .from(TABLE)
    .select("id, position, kind, kicker, title, body")
    .order("position", { ascending: true });

  if (error) throw error;
  pages = data.map(pageFromRow);
  ensureDraft();
}

prevButton.addEventListener("click", () => turn(-1));
nextButton.addEventListener("click", () => turn(1));

function isCodeShortcut(event) {
  return event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey && event.code === "KeyC";
}

document.addEventListener("keydown", (event) => {
  const page = event.target.closest?.(".page");
  const writing = event.target.closest?.(".text, .code, .page-title");

  if (isCodeShortcut(event)) {
    if (!page || page.classList.contains("title-page") || !page.closest(".sheet")) return;
    event.preventDefault();
    insertFromCursor(page);
    return;
  }

  if (writing) {
    if (event.key === "Enter" && event.target.classList.contains("text")) {
      event.preventDefault();
      splitParagraph(event.target);
    } else if (event.key === "Enter" && event.target.classList.contains("page-title")) {
      event.preventDefault();
    } else if (event.key === "Backspace" && event.target.classList.contains("code")) {
      const area = event.target;
      if (area.selectionStart === 0 && area.selectionEnd === 0 && area.value === "") {
        event.preventDefault();
        removeCodeBlock(area.closest(".code-block"));
      }
    } else if (event.key === "Backspace" && event.target.classList.contains("text") && caretOffset(event.target) === 0) {
      event.preventDefault();
      mergeWithPrevious(event.target);
    }
    return;
  }

  const tag = event.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    turn(-1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    turn(1);
  }
});

prevButton.disabled = true;
nextButton.disabled = true;

loadPages()
  .then(() => {
    paint();
  })
  .catch((error) => {
    console.error(error);
    pages = [];
    showStatus("Couldn't load the journal.");
    paint();
  });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js");
}
