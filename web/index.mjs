import { mountHistorySearch, OPEN_THREAD_EVENT } from "../shared/search-ui.mjs";

const RIGHT_TAB_ID = "history-search";

export async function activate(api) {
  const disposers = [];

  const openThread = async (threadId) => {
    if (!threadId) return;
    if (typeof api.navigate?.openThread === "function") {
      await api.navigate.openThread(threadId);
      return;
    }
    const url = new URL("/", window.location.origin);
    url.searchParams.set("session", threadId);
    window.open(url.toString(), "_blank", "noopener,noreferrer");
  };

  // Bridge open-thread clicks from the standalone page into native in-place Web navigation.
  const onOpenThreadEvent = (event) => {
    const detail = event?.detail;
    if (!detail?.threadId || detail.handled) return;
    if (typeof api.navigate?.openThread !== "function") return;
    detail.handled = true;
    void openThread(detail.threadId).catch(() => {});
  };
  window.addEventListener(OPEN_THREAD_EVENT, onOpenThreadEvent);
  disposers.push(() => window.removeEventListener(OPEN_THREAD_EVENT, onOpenThreadEvent));

  // Register a pinned right-sidebar tab when supported by the Web host.
  if (typeof api.rightSidebar?.registerTab === "function") {
    let iconUrl;
    try {
      iconUrl = await api.assets.url("assets/icon.png");
    } catch {
      iconUrl = undefined;
    }

    const unregisterTab = api.rightSidebar.registerTab({
      id: RIGHT_TAB_ID,
      title: { en: "History Search", "zh-CN": "历史搜索" },
      description: {
        en: "Search Codex, Antigravity, CodeBuddy, and Claude Code conversations",
        "zh-CN": "全文检索 Codex、Antigravity、CodeBuddy 与 Claude Code 历史会话",
      },
      ...(iconUrl ? { icon: iconUrl } : {}),
      showInGuide: true,
      pinInStrip: true,
      keepMounted: false,
      render(container, context) {
        return mountHistorySearch(container, api, {
          compact: true,
          hostTarget: "web",
          signal: context?.signal || api.signal,
          openThread,
        });
      },
    });
    if (typeof unregisterTab === "function") disposers.push(unregisterTab);
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const fn of disposers.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // Isolate cleanup errors.
      }
    }
  };

  if (typeof api.track === "function") api.track(dispose);
  if (api.signal) {
    if (api.signal.aborted) dispose();
    else api.signal.addEventListener("abort", dispose, { once: true });
  }
  return dispose;
}

export default { activate };
