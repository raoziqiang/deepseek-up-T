# 任务评估

这是一个独立的 Harness 插件。主模型继续执行任务，评估插件只读取已结束的主会话回合，
将脱敏记录发给单独选定的模型，并在设置页显示概率。评估结果仅供查看。

## 使用

1. 挂载插件后打开「设置 → 任务评估」，或者展开「设置 → 模型」页底部的评估入口。
2. 填写服务地址。OpenRouter 使用 `https://openrouter.ai` 或 `https://openrouter.ai/api/v1`。
   也支持指定兼容服务的版本路径。远端服务使用 HTTPS，本机回环地址可用 HTTP。
3. 点击「加载模型」，按名称、ID 或协议搜索。公开目录允许匿名读取。若服务商要求认证，先填写密钥。
   例如搜索 `raven-1`，选择 `langchain/raven-1:free`，界面会依据目录能力匹配 Decisions。
   目录缺少自建模型时可手填 ID 并指定协议。
4. 填写评估专用的 API 密钥，选择运行模式并保存。密钥保存在宿主凭据服务的
   `dsh-evaluator/settings` 记录中。界面只收到是否已配置的标志。同地址留空沿用，换地址需重新填写。

| 模式 | 行为 |
| --- | --- |
| 关闭（默认） | 停止评估并取消正在执行的评估请求 |
| 手动 | 从每个活跃主会话最近 8 个已结束的回合中选择，点击「开始评估」 |
| 结束后自动 | 收到新的 `turn/end` 事件后异步评估，也可手动触发。打开设置页只查看历史结果 |

评估范围是一轮任务。结果保留在插件内存中，保存设置或关闭插件会清除结果。
超时、限流、拒答、格式错误仅显示在评估面板。缺少有效判断的单项显示「未知」。

## 协议与隐私

目录来自 `GET /models` 和 `GET /models?output_modalities=decisions`，按 ID 合并。
结合 `architecture.output_modalities`、`endpoints` 与列表来源识别能力。
两路独立返回，单路失败时可继续使用另一路。上下文和免费标记来自目录元数据。

| 协议 | 相对版本根的请求路径 | 结果来源 |
| --- | --- | --- |
| Decisions | `POST /decisions`，提交 `model`、`state`、`questions` | `answers.<问题名>.noul` |
| Chat Completions | `POST /chat/completions`，提交 `messages` | `choices[0].message.content` 中的 JSON |
| Responses | `POST /responses`，提交 `input` | `output_text` 或 `output[].content[]` 中的 JSON |

五项数值均表示判断为“是”的概率。完成度和测试通过概率越高，支持完成的证据越强。
工具异常、重复操作、死循环的概率越高，越需要复查。模型判断不能替代真实测试。
接口示例见 [OpenRouter Decisions 指南](https://openrouter.ai/docs/guides/features/decisions)。

发送内容限于用户任务、答复、工具名、命令摘要、结果文本和结束原因。
排除系统提示、内部推理、附件、工具私有元数据与继承事件。先遮盖已配置的评估密钥、常见凭据、
请求头、邮箱和用户目录，再按每项 4,000、整轮 48,000 个字符限制长度。
长记录优先保留原任务、最后答复和测试摘要。脱敏基于规则，业务专有信息仍可能出现在文本里。

## 验证与挂载

在项目根目录运行 `node test/run.mjs evaluator` 进行离线测试。运行 `npm run test:isolated`
检查临时 profile 是否挂载插件并执行全套回归。演练数据和密钥都在测试环境内。

仅预演挂载可运行 `node vendor/profile/link-plugins.mjs --only dsh-evaluator`。
正式挂载需要先做 profile 快照，再给该命令加 `--yes` 并重启 Harness。
撤销时恢复挂载前的 profile 快照，并移除该插件的目录链接。需要清除凭据时，在撤销前选择关闭、
勾选「清除已保存密钥」并保存。
