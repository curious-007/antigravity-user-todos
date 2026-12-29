# Antigravity User Todos（反重力侧边栏待办插件）

一个专为 **Google Antigravity 2.0** 打造的轻量、零运行时依赖、跨对话 **「用户待办」** 官方规范插件（基于 **MCP Apps SEP-1865** + **Plugin Rules/Skills**）。

当智能体帮你执行长任务、留下需要你亲自操作的后续事项（例如**“等会重启电脑并复查显卡驱动”**、**“把某文件夹备份到 D 盘”**、**“手动完成某个网站授权”**）时，它会自动把待办记到侧边栏中，并附带**来源对话与原文上下文定位**；当你完成后，智能体会自动核销，你也可以随时手动勾选或忽略。

---

## 核心特性 / Features

- **原生侧边栏 + 左侧全局栏双入口**：
  - 右侧边栏（`aux_pane`）：紧挨当前对话展示，智能体记入重要待办时可自动弹出刷新。
  - 左侧导航栏（`global`）：跨所有对话全局汇总视图，重启客户端或开启新对话后一眼看到所有未完成待办。
- **更新客户端不丢失、零侵入、零冲突**：
  - 严格遵循 Antigravity 官方插件与 MCP App 隔离沙箱规范，数据存储在官方 `${PLUGIN_DATA}/todos.json`，客户端升级绝不覆盖；自动跟随浅色/深色主题变量。
- **来源对话追踪 & 真实原文上下文定位**：
  - 每条待办自动记录来源对话标题、对话 ID、创建时间、原文摘录与相关文件。
  - 点开待办详情时，自动只读检索本地 `transcript.jsonl`，将命中待办的那一轮前后对话上下文高亮展示，并支持一键生成 `conversation://` 直达跳转链接、一键通知智能体核验或一键侧边打开相关文件。
- **智能体全自动接入 + 用户零 Token 手动控制**：
  - 插件内置常驻规则 `rules/AGENTS.md` 与 `skills/user-todos/SKILL.md`，启用后每一个新对话的智能体都会自动知晓何时记录、更新、去重与核销待办。
  - 用户在面板里勾选完成、忽略、恢复、编辑、删除或手动新建待办全部通过 `app-only` 工具直接本地落盘，**零模型 Token 消耗**。
- **零外部依赖，开箱即用**：
  - 服务端使用纯 Node.js 标准库（直接复用 Antigravity 内置 `node`，跨 Windows / macOS / Linux 免 `npm install`）。
  - 前端内联官方 `@modelcontextprotocol/ext-apps` 单文件打包，离线运行、严格满足默认 CSP。

---

## 安装方法 / Installation

先克隆仓库（或在 GitHub 页面右上角点击 **Code → Download ZIP** 解压）：

```bash
git clone https://github.com/curious-007/antigravity-user-todos.git
cd antigravity-user-todos
```

再将整个插件目录安装到 Antigravity 的全局插件目录 `~/.gemini/config/plugins/user-todos/` 即可被自动发现：

### Windows (PowerShell)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

### macOS / Linux
```bash
bash ./scripts/install.sh
```

> 如在右侧「插件」菜单或左侧全局栏中尚未立即显示，刷新界面或重启一次 Antigravity 桌面端即可看到 **「待办」** 入口。

---

## 项目结构 / Repository Structure

```text
antigravity-user-todos/
├── plugin.json                # Antigravity 官方插件清单
├── mcp_config.json            # MCP Server 配置（启用核心工具 eager 加载）
├── assets/logo.svg            # 高对比度矢量图标
├── server/index.mjs           # 零依赖纯 Node.js ESM MCP 后端与 transcript 定位引擎
├── ui/
│   ├── src/template.html      # 前端 HTML/CSS 源码（自适应 Antigravity 主题）
│   ├── src/app.js             # 前端交互逻辑（基于官方 @modelcontextprotocol/ext-apps）
│   └── app.html               # 预编译离线单文件 HTML（严格 CSP 合规）
├── vendor/                    # 官方 @modelcontextprotocol/ext-apps 预打包 SDK
├── rules/AGENTS.md            # 全局常驻规则：教所有对话智能体自动写入与核销待办
├── skills/user-todos/SKILL.md # 智能体操作规范与去重/核销最佳实践
└── scripts/
    ├── build_ui.py            # 零依赖单文件 UI 重新打包脚本
    ├── test_mcp.py            # 端到端 MCP JSON-RPC 2.0 自动化测试套件
    ├── install.ps1            # Windows 一键安装脚本
    └── install.sh             # macOS/Linux 一键安装脚本
```

---

## 二次开发与重新打包 / Development

修改 `ui/src/template.html` 或 `ui/src/app.js` 后，运行：

```bash
python scripts/build_ui.py
```

运行端到端自动化测试（验证 MCP 握手、工具调用、去重、原文定位、归档删除与 HTML 校验）：

```bash
python scripts/test_mcp.py
```

---

## MCP 工具清单 / Tool Reference

| 工具名 | 可见性 | 说明 |
| :--- | :--- | :--- |
| `open_user_todos` | Model + App (Entrypoint) | 打开/刷新右侧边栏与左侧全局栏「待办」界面 |
| `add_user_todo` | Model + App | 新增（或按 `dedupe_key`/同对话标题去重合并）用户待办 |
| `list_user_todos` | Model + App | 按状态或对话 ID 查询跨对话待办列表 |
| `update_user_todo` | Model + App | 更新待办内容、优先级、状态或相关文件 |
| `complete_user_todo` | Model + App | 核销已完成待办（可附核验说明） |
| `dismiss_user_todo` | Model + App | 忽略/取消无需再做的待办 |
| `app_*` (6 个) | App-Only | 仅供侧边栏/全局 UI 调用，支持零 Token 手动增删改查与原文上下文读取 |

---

## License

MIT License. See [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
