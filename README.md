# dsh-conversation-virtualize

优化长会话的界面显示帧数。

## 它解决什么

DSH 会把会话里的每一条消息都渲染进 DOM 并参与布局与绘制。会话一长（实测 76 条消息、约 4700 个节点），主线程每帧都在画屏幕外的内容。

本插件只做一件事：给消息行加

```css
[data-slot="conversation.chat.flow"] > * {
  content-visibility: auto;
  contain-intrinsic-size: auto 260px;
}
```

屏幕外的消息由浏览器跳过布局与绘制，滚动条用上一次的真实高度占位。

## 实测

同一台机器、同一个长会话（76 条消息），CPU 降速 4 倍下：

| 条件 | 不装 | 装本插件 |
|---|---|---|
| CPU 降速 4 倍 | 54 | 89 |

不打降速时本机跑满刷新率 144，看不出差别。

## 不做什么

- 不删节点、不改 DOM 结构、不接管 React
- 不读也不写会话数据
- 不注册任何服务端路由（宿主半是空壳，只为让 cordis 能解析到插件入口）

## 用法

- 默认开启。
- 控制台 `__dshConversationVirtualize.status()` 看状态，`.off()` / `.on()` 切换，`.setSize(320)` 调占位高度，`.fps()` 量一段真实帧率。
- 设置持久化在 localStorage：`dsh-conversation-virtualize`（`off` 关闭）、`dsh-conversation-virtualize-size`。

## 已知边界

- 依赖 Chromium 的 `content-visibility`（Electron 都有）；不支持时不生效并在控制台说明。
- 极少数情况下滚动锚点会有 1 帧的跳动，用 `setSize()` 调成更接近平均消息高度可缓解。

---

# English

Raises the frame rate of long DSH conversations.

## What it does

DSH renders every message of a conversation into the DOM, so every frame pays for layout and paint of messages you cannot see. On a long session (76 messages, ~4700 nodes measured) this drags the UI down.

This plugin adds one CSS rule to the message rows:

```css
[data-slot="conversation.chat.flow"] > * {
  content-visibility: auto;
  contain-intrinsic-size: auto 260px;
}
```

Off-screen messages are skipped by the browser's layout and paint; the scrollbar keeps the last real height of each row.

## Measured

Same machine, same long session (76 messages), with the CPU throttled 4x:

| Condition | Without | With |
|---|---|---|
| CPU throttled 4x | 54 | 89 |

Without throttling the machine already runs at the 144 Hz refresh cap, so there is nothing to show.

## What it does not do

- Does not remove nodes, restructure the DOM, or take over React
- Does not read or write session data
- Does not register any server route (the host half is an empty shell so cordis can resolve the entry)

## Usage

- Enabled by default.
- In the console: `__dshConversationVirtualize.status()` for state, `.off()` / `.on()` to toggle, `.setSize(320)` for the placeholder height, `.fps()` to measure a real frame rate.
- Settings persist in localStorage: `dsh-conversation-virtualize` (`off` disables) and `dsh-conversation-virtualize-size`.

## Known limits

- Requires Chromium's `content-visibility` (every Electron build has it); otherwise nothing happens and the console says so.
- Rarely the scroll anchor may jump by one frame; tune `setSize()` closer to your average message height.
