# dsh-whale-splash

桌面端使用 `assets/splash.js` 加载启动动画。开场结束后，主窗口不会创建鲸鱼娘挂件，左下角菜单和账户入口可直接操作。

## 离线星空预览

旧版星空动画独立保存在 `assets/stars-preview.js`。仅预览页主动播放，避免与桌面开场叠加。
鲸鱼游过星空并在尾声短暂变身，13 秒后整张画布撤下。点击或按键可跳到尾声。
系统启用「减少动态效果」时不播放。没有 WebGL2 时使用 2D 绘制。

## 文件

| 文件 | 作用 |
| --- | --- |
| `lib/index.js` | 宿主侧：注册内联注入行 + `/dsh-whale-splash/{splash.js,whale.png,whale-girl.png}` 三条同源路由（按 mtime 重读，改素材硬刷新即生效） |
| `assets/splash.js` | 桌面端开场脚本 |
| `assets/stars-preview.js` | 旧版星空动画，供离线预览和定帧截图使用 |
| `assets/whale-girl.png` | 鲸鱼娘，由 `vendor/whale/key-whale-girl.py` 从 `vendor/whale/materials/whale-girl-raw.jpg` 抠图生成 |
| `preview.html` | 离线预览（假 DSH 界面） |

## 预览与验证

```powershell
cd D:\Z1848\harness-ds\deepseek-up-T
node vendor\visual\serve-dir.mjs plugins\dsh-whale-splash 8131     # 浏览器打开 http://127.0.0.1:8131/preview.html
node vendor\visual\capture-frames.mjs "http://127.0.0.1:8131/preview.html?whale-paused" state\whale-splash-plugin --size 1280x800 --api renderAt
node test\whale-splash-plugin.test.mjs                               # 验证注入、资源路由和星空预览
```

预览页里 `DshWhaleSplash.replay()` 重播，`DshWhaleSplash.renderAt(t)` 停在时间线某一点。

## 安装（与 dsh-up-t 相同）

```powershell
cd D:\Z1848\harness-ds\deepseek-up-T
node src\cli.mjs snapshot create -m "装 dsh-whale-splash 前"
New-Item -ItemType Junction `
  -Path "$env:DSH_HOME\profiles\desktop\node_modules\dsh-whale-splash" `
  -Target "D:\Z1848\harness-ds\deepseek-up-T\plugins\dsh-whale-splash"
# 生成候选 package.json（dsh.profile.bundles 末尾加 "dsh-whale-splash"），先预检：
node src\cli.mjs precheck --profile-json state\candidate\package.json
# 通过后再改真实 profile 的 package.json，重启 Harness。
```

卸载：从 `dsh.profile.bundles` 去掉 `dsh-whale-splash`，删掉 junction，重启。

## 与启动窗口动画的关系

欢迎窗口保持原样。主窗口的深空开场由插件加载，`patches/T1-whale-splash.yml` 仅用于旧动画手动回放与桌面挂件接口。离线星空预览独立于桌面启动流程。
