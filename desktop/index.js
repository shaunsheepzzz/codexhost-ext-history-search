(function () {
  var OPEN_THREAD_EVENT = "codexhost-history-search:open-thread";

  define({
    activate: function (api) {
      var onOpenThread = function (event) {
        var detail = event && event.detail;
        if (!detail || !detail.threadId || detail.handled) return;
        if (!api || !api.navigate || typeof api.navigate.openThread !== "function") return;
        detail.handled = true;
        Promise.resolve(api.navigate.openThread(detail.threadId)).catch(function () {});
      };

      window.addEventListener(OPEN_THREAD_EVENT, onOpenThread);
      var disposed = false;
      var dispose = function () {
        if (disposed) return;
        disposed = true;
        window.removeEventListener(OPEN_THREAD_EVENT, onOpenThread);
      };

      if (typeof api.track === "function") api.track(dispose);
      if (api.signal) {
        if (api.signal.aborted) dispose();
        else api.signal.addEventListener("abort", dispose, { once: true });
      }
      return dispose;
    },
  });
})();
