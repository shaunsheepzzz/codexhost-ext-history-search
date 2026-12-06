import { getCopy, resolveLocale } from "../shared/i18n.mjs";
import { mountHistorySearch, OPEN_THREAD_EVENT } from "../shared/search-ui.mjs";

const POS_KEY = "cx.history-search.widget.pos.v2";
const TUCK_KEY = "cx.history-search.widget.tucked.v2";
const DRAG_THRESHOLD = 5;
const SNAP_EDGE = 36;
const GAP = 10;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function loadSavedPos() {
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY) || "null");
    if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      return {
        x: raw.x,
        y: raw.y,
        dock: raw.dock === "left" || raw.dock === "right" ? raw.dock : "",
      };
    }
  } catch {
    // Ignore storage access failures.
  }
  return { x: Infinity, y: -1, dock: "right" };
}

function savePos(pos) {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage failures.
  }
}

function loadTucked() {
  try {
    return localStorage.getItem(TUCK_KEY) === "1";
  } catch {
    return false;
  }
}

function saveTucked(value) {
  try {
    localStorage.setItem(TUCK_KEY, value ? "1" : "0");
  } catch {
    // Ignore storage failures.
  }
}

function isMacPlatform() {
  return typeof navigator !== "undefined" && /mac|iphone|ipad/iu.test(navigator.platform || navigator.userAgent || "");
}

function triggerLabel(locale) {
  return resolveLocale(locale) === "zh-CN" ? "历史搜索" : "History";
}

function searchSvg() {
  return `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.8" cy="8.8" r="5.6"/><path d="M13 13l4.2 4.2"/></svg>`;
}

export async function mount(root, api) {
  const signal = api.signal;
  let locale = resolveLocale(api.locale);
  let colorScheme = api.colorScheme === "dark" ? "dark" : "light";
  let showWidget = true;
  let isOpen = false;
  let isDragging = false;
  let tucked = loadTucked();
  let pos = loadSavedPos();
  let sessionCount = 0;
  let unmountSearch = null;
  let searchAbort = null;
  let disposed = false;

  try {
    const settings = await api.storage?.get?.();
    if (settings && settings.showWidget === false) showWidget = false;
  } catch {
    // Keep default visibility.
  }

  const shell = document.createElement("div");
  shell.className = "chsw-shell";
  shell.dataset.scheme = colorScheme;
  shell.innerHTML = `
    <div class="chsw-capsule" data-chsw-capsule>
      <button type="button" class="chsw-ear-btn" data-chsw-ear hidden>
        <span class="chsw-trigger-icon" aria-hidden="true">${searchSvg()}</span>
      </button>
      <button type="button" class="chsw-main-btn" data-chsw-main>
        <span class="chsw-trigger-icon" aria-hidden="true">${searchSvg()}</span>
        <span class="chsw-trigger-text" data-chsw-trigger-text></span>
        <span class="chsw-trigger-count" data-chsw-count hidden></span>
      </button>
      <button type="button" class="chsw-tuck-btn" data-chsw-tuck></button>
    </div>
    <div class="chsw-popover" data-chsw-popover hidden>
      <div class="chsw-popover-bar">
        <span class="chsw-popover-brand" data-chsw-brand></span>
        <div class="chsw-popover-bar-actions">
          <kbd class="chsw-kbd" data-chsw-kbd></kbd>
          <button type="button" class="chsw-icon-btn" data-chsw-close aria-label="Close">×</button>
        </div>
      </div>
      <div class="chsw-popover-body" data-chsw-body></div>
    </div>
  `;
  root.replaceChildren(shell);

  const capsule = shell.querySelector("[data-chsw-capsule]");
  const earBtn = shell.querySelector("[data-chsw-ear]");
  const mainBtn = shell.querySelector("[data-chsw-main]");
  const tuckBtn = shell.querySelector("[data-chsw-tuck]");
  const triggerText = shell.querySelector("[data-chsw-trigger-text]");
  const countBadge = shell.querySelector("[data-chsw-count]");
  const popover = shell.querySelector("[data-chsw-popover]");
  const popoverBrand = shell.querySelector("[data-chsw-brand]");
  const popoverKbd = shell.querySelector("[data-chsw-kbd]");
  const closeBtn = shell.querySelector("[data-chsw-close]");
  const popoverBody = shell.querySelector("[data-chsw-body]");

  function dockSide() {
    if (pos.dock === "left" || pos.dock === "right") return pos.dock;
    const vw = window.innerWidth || 1280;
    return Number.isFinite(pos.x) && pos.x < vw / 2 ? "left" : "right";
  }

  function updateLabels() {
    const zh = resolveLocale(locale) === "zh-CN";
    const copy = getCopy(locale);
    const side = dockSide();
    const key = isMacPlatform() ? "⌥⇧K" : "Alt+Shift+K";
    triggerText.textContent = triggerLabel(locale);
    mainBtn.title = zh ? `历史搜索（${key}）· 按住可拖动` : `History Search (${key}) · Drag to move`;
    earBtn.title = zh ? `展开历史搜索（${key}）` : `Expand History Search (${key})`;
    earBtn.setAttribute("aria-label", zh ? "展开历史搜索" : "Expand History Search");
    tuckBtn.textContent = side === "left" ? "‹" : "›";
    tuckBtn.title = zh ? "贴边收缩" : "Tuck to edge";
    tuckBtn.setAttribute("aria-label", zh ? "贴边收缩" : "Tuck to edge");
    popoverBrand.textContent = copy.title;
    popoverKbd.textContent = key;

    if (sessionCount > 0) {
      countBadge.textContent = String(sessionCount);
      countBadge.hidden = false;
    } else {
      countBadge.hidden = true;
    }

    const isTuckedState = !isOpen && tucked;
    earBtn.hidden = !isTuckedState;
    mainBtn.hidden = isTuckedState;
    tuckBtn.hidden = isTuckedState;
    capsule.dataset.tucked = isTuckedState ? "true" : "false";
    capsule.dataset.dock = side;
  }

  function applyVisibility() {
    shell.hidden = !showWidget;
    if (!showWidget && isOpen) closePopover();
  }

  function layoutCapsule() {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const isTuckedState = !isOpen && tucked;
    const side = dockSide();
    const cw = capsule.offsetWidth || (isTuckedState ? 34 : 136);
    const ch = capsule.offsetHeight || 34;

    if (pos.y < 0 || !Number.isFinite(pos.y)) {
      pos.y = Math.round(vh * 0.72);
    }
    const y = clamp(pos.y, GAP, Math.max(GAP, vh - ch - GAP));
    pos.y = y;

    let x;
    if (isTuckedState) {
      x = side === "left" ? 0 : vw - cw;
    } else if (pos.dock === "right") {
      x = vw - cw - GAP;
    } else if (pos.dock === "left") {
      x = GAP;
    } else {
      x = Number.isFinite(pos.x) ? clamp(pos.x, GAP, Math.max(GAP, vw - cw - GAP)) : vw - cw - GAP;
    }
    pos.x = x;

    capsule.dataset.dock = side;
    capsule.dataset.tucked = isTuckedState ? "true" : "false";

    if (isTuckedState && side === "right") {
      capsule.style.left = "auto";
      capsule.style.right = "0px";
      capsule.style.top = `${Math.round(y)}px`;
    } else {
      capsule.style.right = "auto";
      capsule.style.left = `${Math.round(x)}px`;
      capsule.style.top = `${Math.round(y)}px`;
    }
  }

  function layoutPopover() {
    if (!isOpen) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const tr = capsule.getBoundingClientRect();
    const pw = Math.min(480, Math.max(320, vw - GAP * 2));
    const ph = Math.min(620, Math.max(340, vh - GAP * 2));
    popover.style.width = `${pw}px`;
    popover.style.height = `${ph}px`;

    let px;
    if (tr.left + tr.width / 2 > vw / 2) {
      px = tr.left - pw - GAP;
      if (px < GAP) px = vw - pw - GAP;
    } else {
      px = tr.right + GAP;
      if (px + pw > vw - GAP) px = GAP;
    }
    let py = tr.bottom - ph;
    if (py < GAP) py = Math.min(tr.top, vh - ph - GAP);
    py = clamp(py, GAP, Math.max(GAP, vh - ph - GAP));
    px = clamp(px, GAP, Math.max(GAP, vw - pw - GAP));

    popover.style.left = `${Math.round(px)}px`;
    popover.style.top = `${Math.round(py)}px`;
  }

  async function refreshBadgeCount() {
    try {
      const st = await api.backend.invoke("status");
      if (disposed) return;
      sessionCount = Number(st?.stats?.sessions || 0);
      updateLabels();
      layoutCapsule();
    } catch {
      // Ignore transient startup errors.
    }
  }

  function closePopover() {
    if (!isOpen) return;
    isOpen = false;
    popover.hidden = true;
    mainBtn.setAttribute("aria-expanded", "false");
    searchAbort?.abort();
    searchAbort = null;
    unmountSearch?.();
    unmountSearch = null;
    updateLabels();
    layoutCapsule();
  }

  function openPopover() {
    if (disposed || !showWidget) return;
    if (isOpen) {
      popoverBody.querySelector("[data-chs-query]")?.focus();
      return;
    }
    isOpen = true;
    tucked = false;
    saveTucked(false);
    popover.hidden = false;
    mainBtn.setAttribute("aria-expanded", "true");
    updateLabels();
    layoutCapsule();
    layoutPopover();

    searchAbort = new AbortController();
    const openThreadFromWidget = async (threadId) => {
      if (!threadId) return;
      const detail = { threadId, handled: false };
      window.dispatchEvent(new CustomEvent(OPEN_THREAD_EVENT, { detail }));
      closePopover();
      if (detail.handled) return;
      if (api.hostTarget === "web") {
        const url = new URL("/", window.location.origin);
        url.searchParams.set("session", threadId);
        window.open(url.toString(), "_blank", "noopener,noreferrer");
        return;
      }
      window.location.href = `codex://threads/${encodeURIComponent(threadId)}`;
    };

    unmountSearch = mountHistorySearch(popoverBody, api, {
      compact: true,
      hostTarget: api.hostTarget || "web",
      signal: searchAbort.signal,
      openThread: openThreadFromWidget,
    });

    requestAnimationFrame(() => {
      popoverBody.querySelector("[data-chs-query]")?.focus();
    });
  }

  function togglePopover() {
    if (isOpen) closePopover();
    else openPopover();
  }

  // Pointer drag on capsule (never call setPointerCapture on pointerdown so child button clicks always fire)
  let pointerStart = null;
  let moved = false;
  let ignoreClickUntil = 0;

  const onPointerMove = (event) => {
    if (!pointerStart || event.pointerId !== pointerStart.id) return;
    const dx = event.clientX - pointerStart.clientX;
    const dy = event.clientY - pointerStart.clientY;
    if (!moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
      moved = true;
      isDragging = true;
      capsule.dataset.dragging = "true";
      if (tucked) {
        tucked = false;
        saveTucked(false);
        updateLabels();
      }
    }
    if (!moved) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const rect = capsule.getBoundingClientRect();
    pos.x = clamp(pointerStart.startX + dx, GAP, Math.max(GAP, vw - rect.width - GAP));
    pos.y = clamp(pointerStart.startY + dy, GAP, Math.max(GAP, vh - rect.height - GAP));
    pos.dock = "";
    capsule.style.right = "auto";
    capsule.style.left = `${Math.round(pos.x)}px`;
    capsule.style.top = `${Math.round(pos.y)}px`;
    if (isOpen) layoutPopover();
  };

  const finishDrag = (event) => {
    if (!pointerStart || event.pointerId !== pointerStart.id) return;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);

    const wasMoved = moved;
    pointerStart = null;
    moved = false;
    isDragging = false;
    delete capsule.dataset.dragging;

    if (wasMoved) {
      const vw = window.innerWidth || 1280;
      const rect = capsule.getBoundingClientRect();
      if (pos.x <= GAP + SNAP_EDGE) {
        pos.dock = "left";
      } else if (vw - (pos.x + rect.width) <= GAP + SNAP_EDGE) {
        pos.dock = "right";
      } else {
        pos.dock = "";
      }
      savePos(pos);
      updateLabels();
      layoutCapsule();
      if (isOpen) layoutPopover();
      ignoreClickUntil = Date.now() + 250;
    }
  };

  capsule.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (event.target.closest("[data-chsw-tuck]")) return;
    const rect = capsule.getBoundingClientRect();
    pointerStart = {
      id: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      startX: rect.left,
      startY: rect.top,
    };
    moved = false;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
  });

  mainBtn.addEventListener("click", () => {
    if (isDragging || Date.now() < ignoreClickUntil) return;
    togglePopover();
  });

  earBtn.addEventListener("click", () => {
    if (isDragging || Date.now() < ignoreClickUntil) return;
    tucked = false;
    saveTucked(false);
    updateLabels();
    layoutCapsule();
  });

  tuckBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (isOpen) closePopover();
    pos.dock = dockSide();
    tucked = true;
    savePos(pos);
    saveTucked(true);
    updateLabels();
    layoutCapsule();
  });

  closeBtn.addEventListener("click", closePopover);

  const onDocPointerDown = (event) => {
    if (!isOpen) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.includes(popover) || path.includes(capsule)) return;
    closePopover();
  };
  document.addEventListener("pointerdown", onDocPointerDown, true);

  const onKeyDown = (event) => {
    if (!showWidget) return;
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      togglePopover();
      return;
    }
    if (event.key === "Escape" && isOpen) {
      const detailView = popoverBody.querySelector("[data-chs-detail-view]");
      if (!detailView || detailView.hidden) {
        event.preventDefault();
        closePopover();
      }
    }
  };
  window.addEventListener("keydown", onKeyDown);

  const onResize = () => {
    layoutCapsule();
    if (isOpen) layoutPopover();
  };
  window.addEventListener("resize", onResize);

  const stopLocale = api.onLocaleChange?.((next) => {
    locale = resolveLocale(next);
    updateLabels();
    layoutCapsule();
  });

  const stopScheme = api.onColorSchemeChange?.((next) => {
    colorScheme = next === "dark" ? "dark" : "light";
    shell.dataset.scheme = colorScheme;
  });

  const stopStorage = api.storage?.onChange?.((next) => {
    showWidget = next?.showWidget !== false;
    applyVisibility();
    updateLabels();
    layoutCapsule();
  });

  updateLabels();
  applyVisibility();
  requestAnimationFrame(layoutCapsule);
  void refreshBadgeCount();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    closePopover();
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onResize);
    stopLocale?.();
    stopScheme?.();
    stopStorage?.();
    root.replaceChildren();
  };

  if (signal) {
    if (signal.aborted) dispose();
    else signal.addEventListener("abort", dispose, { once: true });
  }
  return dispose;
}
