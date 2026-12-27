// ModuleLoader 客户端只报告渲染层加载状态。余额仍由独立注入脚本显示。
(function () {
  "use strict";

  var loader = window.__ModuleLoader__;
  if (!loader || typeof loader.load !== "function") return;

  loader.load({
    id: "dsh-up-t",
    factory: function () {
      var plugin = { inject: [], apply: apply };
      Object.defineProperty(plugin, Symbol.toStringTag, { value: "Module" });
      return plugin;

      function apply() {
        // 旧宿主可能没有握手路由。握手失败不能阻止其他插件加载。
        try {
          fetch("/dsh-up-t/seen", {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-dsh-up-t": "1" },
            body: JSON.stringify({ via: "bundle" }),
          }).catch(function () {});
        } catch { /* 客户端可离线启动 */ }
      }
    },
  });
})();
