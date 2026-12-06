import { getCopy, resolveLocale, SOURCE_LABELS } from "./i18n.mjs";

export const OPEN_THREAD_EVENT = "codexhost-history-search:open-thread";

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function compactText(text, max = 280) {
  const normalized = String(text || "").replace(/\s+/gu, " ").trim();
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
}

function highlight(text, query) {
  const value = String(text || "");
  const needle = String(query || "").trim();
  if (!needle) return escapeHtml(value);
  const lower = value.toLocaleLowerCase();
  const target = needle.toLocaleLowerCase();
  let cursor = 0;
  let result = "";
  for (let index = lower.indexOf(target, cursor); index >= 0; index = lower.indexOf(target, cursor)) {
    result += `${escapeHtml(value.slice(cursor, index))}<mark>${escapeHtml(value.slice(index, index + needle.length))}</mark>`;
    cursor = index + needle.length;
  }
  return result + escapeHtml(value.slice(cursor));
}

function formatDate(value, locale) {
  const ts = Number(value);
  if (!Number.isFinite(ts) || ts <= 0) return "";
  try {
    return new Intl.DateTimeFormat(resolveLocale(locale), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}

function sourceLabel(source) {
  return SOURCE_LABELS[source] || source;
}

function resumeCommand(session) {
  if (!session?.nativeId) return "";
  switch (session.source) {
    case "codex":
      return `codex resume ${session.nativeId}`;
    case "antigravity":
      return `agy --conversation ${session.nativeId}`;
    case "codebuddy":
      return `codebuddy --resume ${session.nativeId}`;
    case "claude-code":
      return `claude --resume ${session.nativeId}`;
    default:
      return "";
  }
}

function resumeButtonLabel(source, copy) {
  switch (source) {
    case "codex":
      return copy.copyResumeCodex;
    case "antigravity":
      return copy.copyResumeAgy;
    case "codebuddy":
      return copy.copyResumeCodebuddy;
    case "claude-code":
      return copy.copyResumeClaude;
    default:
      return copy.copyId;
  }
}

function shareableLink(session, hostTarget) {
  if (!session?.hostThreadId) return "";
  if (hostTarget === "web" && typeof window !== "undefined" && window.location?.origin) {
    try {
      const url = new URL("/", window.location.origin);
      url.searchParams.set("session", session.hostThreadId);
      return url.toString();
    } catch {
      // Fall through to codex:// deep link.
    }
  }
  return session.deepLink || `codex://threads/${session.hostThreadId}`;
}

async function copyText(button, text, copiedLabel) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const original = button.dataset.chsLabel || button.textContent;
    button.dataset.chsLabel = original;
    button.textContent = copiedLabel;
    clearTimeout(button._chsCopyTimer);
    button._chsCopyTimer = setTimeout(() => {
      button.textContent = original;
    }, 1200);
  } catch {
    // Clipboard access may be blocked in restricted browser contexts.
  }
}

async function defaultOpenThread(threadId, hostTarget) {
  if (!threadId) return;
  const detail = { threadId, handled: false };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_THREAD_EVENT, { detail }));
    if (detail.handled) return;
    if (hostTarget === "web") {
      const url = new URL("/", window.location.origin);
      url.searchParams.set("session", threadId);
      window.open(url.toString(), "_blank", "noopener,noreferrer");
      return;
    }
    window.location.href = `codex://threads/${encodeURIComponent(threadId)}`;
  }
}

export function mountHistorySearch(root, api, options = {}) {
  const compact = options.compact === true;
  const hostTarget = options.hostTarget || api.hostTarget || "web";
  const signal = options.signal || api.signal;
  const openThread =
    typeof options.openThread === "function"
      ? (threadId) => options.openThread(threadId)
      : (threadId) => defaultOpenThread(threadId, hostTarget);

  let locale = resolveLocale(api.locale);
  let copy = getCopy(locale);
  let activeSource = "all";
  let currentQuery = "";
  let debounceTimer = null;
  let pollTimer = null;
  let searchGeneration = 0;
  let shownResults = 0;
  let observedIndexAt = null;
  let lastStatus = null;
  let currentSession = null;
  let disposed = false;

  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-chs-root", "");
  if (compact) wrapper.setAttribute("data-chs-compact", "true");
  root.replaceChildren(wrapper);

  function renderShell() {
    wrapper.innerHTML = `
      <div class="chs-shell">
        <header class="chs-header">
          <div class="chs-heading">
            ${compact ? "" : `<p class="chs-eyebrow">${escapeHtml(copy.eyebrow)}</p>`}
            <h1 class="chs-title">${escapeHtml(copy.title)}</h1>
            ${compact ? "" : `<p class="chs-subtitle">${escapeHtml(copy.subtitle)}</p>`}
          </div>
          <div class="chs-header-actions">
            <button type="button" class="chs-btn chs-btn-secondary" data-chs-reindex>${escapeHtml(copy.reindex)}</button>
          </div>
        </header>

        <section class="chs-search-panel">
          <label class="chs-search-box">
            <span class="chs-search-icon" aria-hidden="true">⌕</span>
            <input type="search" data-chs-query autocomplete="off" placeholder="${escapeHtml(copy.searchPlaceholder)}" />
            <button type="button" class="chs-clear-btn" data-chs-clear aria-label="${escapeHtml(copy.clearSearch)}" hidden>×</button>
          </label>
          <div class="chs-filters" role="group">
            <button type="button" class="chs-filter ${activeSource === "all" ? "is-active" : ""}" data-chs-source="all">${escapeHtml(copy.allSources)}</button>
            <button type="button" class="chs-filter ${activeSource === "codex" ? "is-active" : ""}" data-chs-source="codex">Codex</button>
            <button type="button" class="chs-filter ${activeSource === "antigravity" ? "is-active" : ""}" data-chs-source="antigravity">Antigravity</button>
            <button type="button" class="chs-filter ${activeSource === "codebuddy" ? "is-active" : ""}" data-chs-source="codebuddy">CodeBuddy</button>
            <button type="button" class="chs-filter ${activeSource === "claude-code" ? "is-active" : ""}" data-chs-source="claude-code">Claude Code</button>
            <span class="chs-status" data-chs-status>${escapeHtml(copy.loadingStatus)}</span>
          </div>
        </section>

        <section class="chs-list-view" data-chs-list-view>
          <div class="chs-results" data-chs-results aria-live="polite"></div>
          <div class="chs-load-more-wrap">
            <button type="button" class="chs-btn chs-btn-secondary" data-chs-load-more hidden>${escapeHtml(copy.loadMore)}</button>
          </div>
        </section>

        <section class="chs-detail-view" data-chs-detail-view hidden>
          <div class="chs-detail-head">
            <button type="button" class="chs-btn chs-btn-ghost" data-chs-back>← ${escapeHtml(copy.backToResults)}</button>
            <div class="chs-detail-heading">
              <span class="chs-badge" data-chs-detail-source></span>
              <h2 class="chs-detail-title" data-chs-detail-title></h2>
              <p class="chs-detail-meta" data-chs-detail-meta></p>
            </div>
          </div>
          <div class="chs-detail-actions">
            <button type="button" class="chs-btn chs-btn-primary" data-chs-detail-open hidden>${escapeHtml(copy.openInHost)}</button>
            <button type="button" class="chs-btn chs-btn-secondary" data-chs-detail-copy-link hidden>${escapeHtml(hostTarget === "web" ? copy.copyLink : copy.copyDeepLink)}</button>
            <button type="button" class="chs-btn chs-btn-secondary" data-chs-detail-copy-resume hidden></button>
            <button type="button" class="chs-btn chs-btn-secondary" data-chs-detail-copy-id>${escapeHtml(copy.copyId)}</button>
          </div>
          <div class="chs-messages" data-chs-messages></div>
        </section>
      </div>
    `;
  }

  renderShell();

  const el = (selector) => wrapper.querySelector(selector);

  function renderStatus(state) {
    lastStatus = state;
    const statusEl = el("[data-chs-status]");
    const reindexBtn = el("[data-chs-reindex]");
    if (!statusEl || !state) return;
    const bySource = Array.isArray(state.stats?.bySource) ? state.stats.bySource : [];
    const counts = bySource.map((item) => `${sourceLabel(item.source)} ${item.count}`).join(" · ");
    const parts = [copy.sessionsCount(Number(state.stats?.sessions || 0))];
    if (counts) parts.push(counts);
    if (state.indexing) parts.push(copy.updatingIndex);
    if (state.lastError) parts.push(`${copy.indexErrorPrefix}${state.lastError}`);
    statusEl.textContent = parts.join(" · ");
    if (reindexBtn) {
      reindexBtn.disabled = Boolean(state.indexing);
      reindexBtn.textContent = state.indexing ? copy.indexing : copy.reindex;
    }
  }

  function schedulePoll(isIndexing) {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (disposed || !isIndexing) return;
    pollTimer = setTimeout(() => {
      void loadStatus();
    }, 1800);
  }

  async function loadStatus() {
    if (disposed) return;
    try {
      const state = await api.backend.invoke("status");
      if (disposed) return;
      renderStatus(state);
      const completedAt = Number(state?.lastIndex?.completedAt || 0);
      if (observedIndexAt !== null && completedAt > observedIndexAt) {
        void runSearch(false);
      }
      observedIndexAt = completedAt;
      schedulePoll(Boolean(state?.indexing));
    } catch (error) {
      const statusEl = el("[data-chs-status]");
      if (statusEl) {
        statusEl.textContent = `${copy.indexErrorPrefix}${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }

  async function runSearch(append = false) {
    if (disposed) return;
    const generation = append ? searchGeneration : ++searchGeneration;
    const resultsEl = el("[data-chs-results]");
    const loadMoreBtn = el("[data-chs-load-more]");
    if (!resultsEl || !loadMoreBtn) return;

    if (!append) {
      shownResults = 0;
      resultsEl.innerHTML = `<div class="chs-empty">${escapeHtml(copy.searching)}</div>`;
    }
    loadMoreBtn.hidden = true;
    loadMoreBtn.disabled = true;

    let body;
    try {
      body = await api.backend.invoke("search", {
        query: currentQuery,
        source: activeSource,
        limit: compact ? 30 : 60,
        offset: shownResults,
      });
    } catch {
      if (!disposed && generation === searchGeneration) {
        if (!append) resultsEl.innerHTML = `<div class="chs-empty">${escapeHtml(copy.searchFailed)}</div>`;
        loadMoreBtn.disabled = false;
        if (append) loadMoreBtn.hidden = false;
      }
      return;
    }

    if (disposed || generation !== searchGeneration) return;
    const list = Array.isArray(body?.results) ? body.results : [];
    if (list.length === 0 && !append) {
      resultsEl.innerHTML = `<div class="chs-empty">${escapeHtml(copy.emptyResults)}</div>`;
      return;
    }

    const cards = list
      .map((item) => {
        const matches = item.matches?.length
          ? [...item.matches].sort((a, b) => (a.role === "user" ? -1 : 1) - (b.role === "user" ? -1 : 1))
          : [{ role: item.role, snippet: item.snippet }];
        const openBtn = item.hostThreadId
          ? `<button type="button" class="chs-quick-open" data-chs-open-thread="${escapeHtml(item.hostThreadId)}">${escapeHtml(copy.openSession)} ↗</button>`
          : "";
        return `
          <article class="chs-card" data-chs-card-id="${escapeHtml(item.id)}" tabindex="0">
            <div class="chs-card-top">
              <span class="chs-badge chs-badge-${escapeHtml(item.source)}">${escapeHtml(sourceLabel(item.source))}</span>
              <div class="chs-card-meta">
                ${openBtn}
                <time>${escapeHtml(formatDate(item.updatedAt, locale))}</time>
              </div>
            </div>
            <h2 class="chs-card-title">${highlight(compactText(item.title, compact ? 120 : 220), currentQuery)}</h2>
            ${item.cwd ? `<p class="chs-card-cwd">${escapeHtml(item.cwd)}</p>` : ""}
            ${matches
              .map(
                (match) => `
                  <p class="chs-snippet">
                    <span class="chs-role-tag">${escapeHtml(match.role === "user" ? copy.you : copy.assistant)}</span>
                    ${highlight(match.snippet, currentQuery)}
                  </p>
                `,
              )
              .join("")}
          </article>
        `;
      })
      .join("");

    if (append) resultsEl.insertAdjacentHTML("beforeend", cards);
    else resultsEl.innerHTML = cards;
    shownResults += list.length;
    loadMoreBtn.hidden = !body?.hasMore;
    loadMoreBtn.disabled = false;
  }

  function closeDetail() {
    currentSession = null;
    const listView = el("[data-chs-list-view]");
    const detailView = el("[data-chs-detail-view]");
    if (listView) listView.hidden = false;
    if (detailView) detailView.hidden = true;
  }

  function renderDetail(session) {
    currentSession = session;
    const listView = el("[data-chs-list-view]");
    const detailView = el("[data-chs-detail-view]");
    if (!listView || !detailView) return;

    const badge = el("[data-chs-detail-source]");
    const titleEl = el("[data-chs-detail-title]");
    const metaEl = el("[data-chs-detail-meta]");
    const openBtn = el("[data-chs-detail-open]");
    const copyLinkBtn = el("[data-chs-detail-copy-link]");
    const copyResumeBtn = el("[data-chs-detail-copy-resume]");
    const messagesEl = el("[data-chs-messages]");

    badge.textContent = sourceLabel(session.source);
    badge.className = `chs-badge chs-badge-${session.source}`;
    titleEl.textContent = session.title;
    metaEl.textContent = [formatDate(session.updatedAt, locale), session.cwd, session.nativeId].filter(Boolean).join(" · ");

    openBtn.hidden = !session.hostThreadId;
    copyLinkBtn.hidden = !session.hostThreadId;
    const cmd = resumeCommand(session);
    copyResumeBtn.hidden = !cmd;
    if (cmd) copyResumeBtn.textContent = resumeButtonLabel(session.source, copy);

    messagesEl.innerHTML = (session.messages || [])
      .map(
        (message) => `
          <section class="chs-message chs-message-${escapeHtml(message.role)}">
            <div class="chs-message-role">
              <span>${escapeHtml(message.role === "user" ? copy.you : copy.assistant)}</span>
              <time>${escapeHtml(formatDate(message.createdAt, locale))}</time>
            </div>
            <pre class="chs-message-body">${highlight(message.content, currentQuery)}</pre>
          </section>
        `,
      )
      .join("");

    listView.hidden = true;
    detailView.hidden = false;
    detailView.querySelector(".chs-message mark")?.scrollIntoView({ block: "center" });
  }

  async function openDetail(id) {
    if (disposed || !id) return;
    try {
      const session = await api.backend.invoke("getSession", { id });
      if (!disposed && session) renderDetail(session);
    } catch {
      // Ignore fetch errors on transient session lookups.
    }
  }

  function bindEvents() {
    const queryInput = el("[data-chs-query]");
    const clearBtn = el("[data-chs-clear]");
    const reindexBtn = el("[data-chs-reindex]");
    const loadMoreBtn = el("[data-chs-load-more]");
    const resultsEl = el("[data-chs-results]");
    const backBtn = el("[data-chs-back]");
    const detailOpenBtn = el("[data-chs-detail-open]");
    const copyLinkBtn = el("[data-chs-detail-copy-link]");
    const copyResumeBtn = el("[data-chs-detail-copy-resume]");
    const copyIdBtn = el("[data-chs-detail-copy-id]");

    queryInput.value = currentQuery;
    clearBtn.hidden = !currentQuery;

    queryInput.addEventListener("input", () => {
      currentQuery = queryInput.value;
      clearBtn.hidden = !currentQuery;
      closeDetail();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void runSearch(false);
      }, 180);
    });

    clearBtn.addEventListener("click", () => {
      currentQuery = "";
      queryInput.value = "";
      clearBtn.hidden = true;
      closeDetail();
      queryInput.focus();
      void runSearch(false);
    });

    wrapper.querySelectorAll("[data-chs-source]").forEach((button) => {
      button.addEventListener("click", () => {
        activeSource = button.dataset.chsSource || "all";
        wrapper.querySelectorAll("[data-chs-source]").forEach((item) => {
          item.classList.toggle("is-active", item === button);
        });
        closeDetail();
        void runSearch(false);
      });
    });

    reindexBtn.addEventListener("click", async () => {
      reindexBtn.disabled = true;
      reindexBtn.textContent = copy.indexing;
      try {
        const next = await api.backend.invoke("reindex");
        if (!disposed) {
          renderStatus(next);
          observedIndexAt = Number(next?.lastIndex?.completedAt || Date.now());
          await runSearch(false);
        }
      } catch (error) {
        if (!disposed) {
          const statusEl = el("[data-chs-status]");
          if (statusEl) statusEl.textContent = `${copy.indexErrorPrefix}${error instanceof Error ? error.message : String(error)}`;
          reindexBtn.disabled = false;
          reindexBtn.textContent = copy.reindex;
        }
      }
    });

    loadMoreBtn.addEventListener("click", () => {
      void runSearch(true);
    });

    resultsEl.addEventListener("click", (event) => {
      const openBtn = event.target.closest("[data-chs-open-thread]");
      if (openBtn) {
        event.stopPropagation();
        void openThread(openBtn.dataset.chsOpenThread);
        return;
      }
      const card = event.target.closest("[data-chs-card-id]");
      if (card) void openDetail(card.dataset.chsCardId);
    });

    resultsEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.target.closest("[data-chs-open-thread]")) {
        const card = event.target.closest("[data-chs-card-id]");
        if (card) void openDetail(card.dataset.chsCardId);
      }
    });

    backBtn.addEventListener("click", closeDetail);

    detailOpenBtn.addEventListener("click", () => {
      if (currentSession?.hostThreadId) void openThread(currentSession.hostThreadId);
    });

    copyLinkBtn.addEventListener("click", () => {
      void copyText(copyLinkBtn, shareableLink(currentSession, hostTarget), copy.copied);
    });

    copyResumeBtn.addEventListener("click", () => {
      void copyText(copyResumeBtn, resumeCommand(currentSession), copy.copied);
    });

    copyIdBtn.addEventListener("click", () => {
      void copyText(copyIdBtn, currentSession?.nativeId || "", copy.copied);
    });

    wrapper.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && currentSession) {
        event.stopPropagation();
        closeDetail();
      }
    });
  }

  bindEvents();

  const onKeyDown = (event) => {
    if (compact) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "k") {
      const input = el("[data-chs-query]");
      if (!input) return;
      event.preventDefault();
      input.focus();
      input.select();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown, signal ? { signal } : undefined);
  }

  const stopLocale =
    typeof api.onLocaleChange === "function"
      ? api.onLocaleChange((nextLocale) => {
          locale = resolveLocale(nextLocale);
          copy = getCopy(locale);
          const sessionSnapshot = currentSession;
          renderShell();
          bindEvents();
          if (lastStatus) renderStatus(lastStatus);
          if (sessionSnapshot) renderDetail(sessionSnapshot);
          else void runSearch(false);
        })
      : null;

  const stopStorage =
    typeof api.storage?.onChange === "function"
      ? api.storage.onChange(() => {
          void api.backend
            .invoke("reindex")
            .then((next) => {
              if (!disposed) {
                renderStatus(next);
                void runSearch(false);
              }
            })
            .catch(() => {});
        })
      : null;

  void Promise.all([loadStatus(), runSearch(false)]);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(debounceTimer);
    clearTimeout(pollTimer);
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
    }
    stopLocale?.();
    stopStorage?.();
    root.replaceChildren();
  };

  if (signal) {
    if (signal.aborted) dispose();
    else signal.addEventListener("abort", dispose, { once: true });
  }

  return dispose;
}
