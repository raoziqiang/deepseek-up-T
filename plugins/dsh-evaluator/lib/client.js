// Harness 的客户端加载器接收经典脚本和 CommonJS factory。
(function () {
  "use strict";
  const loader = window.__ModuleLoader__;
  if (!loader || typeof loader.load !== "function") return;

  loader.load({
    id: "dsh-evaluator",
    factory(require) {
      const React = require("react");
      const h = React.createElement;

      async function api(action, payload = {}) {
        const response = await fetch("/dsh-evaluator/api", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-dsh-evaluator": "1" },
          cache: "no-store",
          body: JSON.stringify({ action, ...payload }),
        });
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || "评估服务暂时不可用。");
        return data;
      }

      function EvaluationPanel() {
        const [status, setStatus] = React.useState(null);
        const [form, setForm] = React.useState({
          mode: "off", baseUrl: "", key: "", model: "", protocol: "decisions", clearKey: false
        });
        const [models, setModels] = React.useState([]);
        const [warnings, setWarnings] = React.useState([]);
        const [search, setSearch] = React.useState("");
        const [loaded, setLoaded] = React.useState(false);
        const [selected, setSelected] = React.useState("");
        const [error, setError] = React.useState("");
        const [busy, setBusy] = React.useState("");
        const request = React.useRef(0);
        const locked = React.useRef(false);

        const applyStatus = (s, resetForm) => {
          setStatus(s);
          if (resetForm) setForm({ ...s.config, key: "", clearKey: false });
          const tasks = s.tasks || [];
          setSelected(current => {
            if (tasks.some(t => `${t.sessionId}:${t.turn}` === current)) return current;
            return tasks.length ? `${tasks[0].sessionId}:${tasks[0].turn}` : "";
          });
        };

        const refresh = async () => {
          const id = ++request.current;
          const s = await api("status");
          if (id === request.current) applyStatus(s, !status);
          return s;
        };

        React.useEffect(() => {
          let live = true;
          const id = ++request.current;
          api("status").then(s => {
            if (live && id === request.current) applyStatus(s, true);
          }).catch(e => {
            if (live && id === request.current) setError(e.message || "读取设置失败");
          });
          return () => { live = false; request.current++; };
        }, []);

        React.useEffect(() => {
          if (status?.config.mode !== "auto") return;
          const timer = setInterval(() => {
            if (!locked.current && !document.hidden) refresh().catch(() => setError("读取评估状态失败"));
          }, 10000);
          return () => clearInterval(timer);
        }, [status?.config.mode]);

        const run = async (name, fn) => {
          if (locked.current) return;
          locked.current = true;
          setBusy(name);
          setError("");
          try {
            await fn();
          } catch (e) {
            setError(e && e.message ? e.message : "操作失败，请稍后重试");
          } finally {
            locked.current = false;
            setBusy("");
          }
        };

        const saved = status?.config;
        const currentModel = models.find(m => m.id === form.model);
        function supportedBy(id, catalog) {
          const discovered = catalog.find(m => m.id === id);
          if (discovered) return discovered.protocols;
          if (saved && saved.baseUrl === form.baseUrl && saved.model === id && saved.protocols.length) return saved.protocols;
          return ["chat", "responses", "decisions"];
        }
        const supported = supportedBy(form.model, models);
        const chooseModel = (id, catalog = models) => {
          const available = supportedBy(id, catalog);
          setForm(old => ({
            ...old,
            model: id,
            protocol: available.includes(old.protocol) ? old.protocol : available[0]
          }));
        };
        const visibleModels = models.filter(m =>
          `${m.name} ${m.id} ${m.protocols.join(" ")}`.toLowerCase().includes(search.trim().toLowerCase())
        );
        const tasks = status?.tasks || [];
        const task = tasks.find(t => `${t.sessionId}:${t.turn}` === selected);
        const dirty = !!form.key || form.clearKey ||
          ["mode", "baseUrl", "model", "protocol"].some(k => form[k] !== status?.config[k]);
        const protocols = { decisions: "Decisions", responses: "Responses", chat: "Chat Completions" };
        const labels = {
          completed: "任务已完成", tool_error: "工具异常", repeated: "重复操作",
          loop: "陷入死循环", tests_passed: "测试已通过"
        };
        const valueText = v => Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : "未知";
        const price = currentModel?.pricing;
        const free = price && [price.prompt, price.completion, price.request ?? 0].every(p => p === 0 || /^0(?:\.0+)?$/.test(p));
        const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: 12 };
        const field = { display: "block", width: "100%", minWidth: 0, boxSizing: "border-box", padding: "8px 10px", borderRadius: 7, border: "1px solid var(--border-color, #8886)", background: "var(--input-bg, transparent)", color: "inherit", font: "inherit" };
        const btn = { padding: "7px 11px", borderRadius: 7, border: "1px solid var(--border-color, #8886)", background: "var(--button-bg, transparent)", color: "inherit", cursor: "pointer", font: "inherit" };
        const muted = { opacity: 0.72, fontSize: 13 };
        const label = (text, child) => h("label", { style: { display: "grid", minWidth: 0, gap: 5 } }, h("span", null, text), child);

        return h("fieldset", {
          disabled: !!busy,
          style: {
            maxWidth: 760, minWidth: 0, margin: "0 auto", padding: 18, borderRadius: 12,
            color: "var(--text-color, inherit)", background: "var(--panel-bg, transparent)",
            border: "1px solid var(--border-color, #8884)", font: "inherit"
          }
        },
          h("h2", { style: { margin: "0 0 6px", fontSize: 19 } }, "任务评估"),
          h("p", { style: { ...muted, margin: "0 0 16px" } }, "评估会向所选服务发送脱敏后的任务、答复和工具记录，费用以服务商为准。"),
          error && h("div", { role: "alert", style: { color: "var(--error-color, #c33)", marginBottom: 12 } }, error),
          h("div", { style: grid },
            label("服务地址", h("input", {
              style: field, value: form.baseUrl, placeholder: "https://…",
              onChange: e => {
                setModels([]);
                setLoaded(false);
                setWarnings([]);
                setSearch("");
                setForm({ ...form, baseUrl: e.target.value, key: "", model: "" });
              }
            })),
            label("API 密钥", h("input", {
              style: field, type: "password", autoComplete: "new-password",
              value: form.key, placeholder: form.clearKey ? "保存时将清除密钥" : status?.config?.hasKey && form.baseUrl === status.config.baseUrl ? "留空沿用已保存密钥" : "输入密钥",
              onChange: e => setForm({ ...form, key: e.target.value, clearKey: false })
            }))
          ),
          h("div", { style: { display: "flex", gap: 10, alignItems: "center", marginTop: 8, flexWrap: "wrap" } },
            status?.config.hasKey && h("label", { style: { ...muted, display: "flex", gap: 6, alignItems: "center" } },
              h("input", { type: "checkbox", checked: form.clearKey,
                onChange: e => setForm({ ...form, clearKey: e.target.checked, key: "", mode: e.target.checked ? "off" : form.mode }) }),
              "清除已保存密钥"
            ),
            h("button", { style: btn, disabled: !!busy || !status, onClick: () => run("discover", async () => {
              const r = await api("discover", { baseUrl: form.baseUrl, key: form.key, clearKey: form.clearKey });
              setModels(r.models);
              setLoaded(true);
              chooseModel(form.model, r.models);
              setWarnings(r.warnings || []);
            }) }, busy === "discover" ? "加载中…" : "加载模型")
          ),
          warnings.length > 0 && h("ul", { style: { ...muted, margin: "8px 0", paddingLeft: 20 } }, warnings.map((w, i) => h("li", { key: i }, w))),
          h("div", { style: { ...grid, marginTop: 12 } },
            label("搜索模型", h("input", { style: field, value: search, placeholder: "按名称或 ID 搜索", onChange: e => setSearch(e.target.value) })),
            label("选择模型", h("select", {
              style: field, value: visibleModels.some(m => m.id === form.model) ? form.model : "",
              onChange: e => chooseModel(e.target.value)
            }, h("option", { value: "" }, loaded ? `找到 ${visibleModels.length} 个模型` : "请先加载模型"),
            visibleModels.map(m => h("option", { key: m.id, value: m.id },
              `${m.name === m.id ? m.id : m.name + " (" + m.id + ")"}${m.protocols.includes("decisions") ? " · Decisions" : ""}`
            )))),
            label("模型 ID（可手填）", h("input", {
              style: field, value: form.model, placeholder: "model-id",
              onChange: e => chooseModel(e.target.value)
            })),
            label("协议", h("select", {
              style: field, value: form.protocol,
              onChange: e => setForm({ ...form, protocol: e.target.value })
            }, ["decisions", "responses", "chat"].filter(p => supported.includes(p)).map(p =>
              h("option", { key: p, value: p }, protocols[p])
            )))
          ),
          loaded && !visibleModels.length && h("p", { style: muted }, "没有匹配项，可手动填写模型 ID 并选择协议。"),
          currentModel && h("p", { style: muted }, [
            currentModel.contextLength && `上下文 ${Number(currentModel.contextLength).toLocaleString()} tokens`,
            free && "免费", currentModel.protocols.map(p => protocols[p]).join(" / ")
          ].filter(Boolean).join(" · ")),
          h("div", { style: { display: "flex", gap: 14, flexWrap: "wrap", marginTop: 14 } },
            h("span", null, "运行模式"),
            [["off", "关闭"], ["manual", "手动"], ["auto", "结束后自动"]].map(([v, text]) =>
              h("label", { key: v, style: { display: "flex", alignItems: "center", gap: 5 } },
                h("input", { type: "radio", name: "evaluation-mode", value: v, checked: form.mode === v, onChange: () => setForm({ ...form, mode: v }) }),
                text
              )
            )
          ),
          h("button", {
            style: { ...btn, marginTop: 12, background: "var(--accent-bg, #4778d0)", color: "var(--accent-text, white)" },
            disabled: !!busy || !status || !dirty,
            onClick: () => run("save", async () => {
              const s = await api("save", {
                mode: form.mode, baseUrl: form.baseUrl, key: form.key,
                model: form.model, protocol: form.protocol, clearKey: form.clearKey
              });
              request.current++;
              applyStatus(s, true);
            })
          }, busy === "save" ? "保存中…" : status && !dirty && status.config.model ? "设置已保存" : "保存设置"),
          h("hr", { style: { border: 0, borderTop: "1px solid var(--border-color, #8884)", margin: "18px 0" } }),
          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 } },
            h("h3", { style: { fontSize: 16, margin: 0 } }, "评估结果"),
            h("button", { style: btn, onClick: () => run("refresh", refresh) }, "刷新任务")
          ),
          tasks.length ? h("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } },
            h("select", {
              style: { ...field, width: "auto", flex: "1 1 220px" },
              "aria-label": "选择任务", value: selected, onChange: e => setSelected(e.target.value)
            }, tasks.map((t, i) => h("option", { key: `${t.sessionId}:${t.turn}:${i}`, value: `${t.sessionId}:${t.turn}` },
              `会话 ${t.sessionId.slice(-8)} · 第 ${t.turn} 轮 · ${t.endedAt ? new Date(t.endedAt).toLocaleString() : t.reason}${t.running ? " · 评估中" : ""}`
            ))),
            h("button", {
              style: btn, disabled: !!busy || !task || task.running || dirty || form.mode === "off",
              onClick: () => run("evaluate", async () => {
                await api("evaluate", { sessionId: task.sessionId, turn: task.turn });
                await refresh();
              })
            }, busy === "evaluate" ? "评估中…" : "开始评估"),
            task?.error && h("span", { role: "alert", style: { color: "var(--error-color, #c33)" } }, task.error)
          ) : h("p", { style: muted }, !status ? "正在读取任务…" : status.config.mode === "off" ? "评估已关闭。" : "当前会话中还没有已结束的任务。"),
          task?.result && h("div", { style: { marginTop: 12, padding: 12, borderRadius: 8, border: "1px solid var(--border-color, #8884)" } },
            h("div", { style: muted }, `判断为“是”的概率 · ${task.result.model} · ${protocols[task.result.protocol]} · ${new Date(task.result.at).toLocaleString()}`),
            h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 10, marginTop: 12 } },
              Object.keys(labels).map(k => h("div", { key: k },
                h("div", { style: muted }, labels[k]),
                h("strong", { style: { fontSize: 19, fontVariantNumeric: "tabular-nums" } }, valueText(task.result.answers?.[k])))
            ))
          )
        );
      }

      function ModelFooter() {
        const [open, setOpen] = React.useState(false);
        return h("div", { style: { marginTop: 16 } },
          h("button", {
            type: "button", "aria-expanded": open, onClick: () => setOpen(!open),
            style: { color: "inherit", font: "inherit", cursor: "pointer", padding: "8px 0" }
          }, open ? "收起评估模型设置" : "配置评估模型与 Decisions"),
          open && h(EvaluationPanel)
        );
      }

      function apply(ctx) {
        ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
          name: "settings.section", id: "dsh-evaluator", order: 11,
          label: () => "任务评估", inject: () => ({})
        }, EvaluationPanel)), "dsh-evaluator: settings");
        ctx.effect(() => ctx.slots.inject("settings.models.footer", () => ctx.slots.register({
          name: "settings.models.footer", id: "dsh-evaluator-models",
          order: 90, inject: () => ({})
        }, ModelFooter)), "dsh-evaluator: models");
      }

      return { name: "dsh-evaluator", inject: ["slots"], apply };
    }
  });
})();
