# dsh-conversation-virtualize

优化长会话的界面显示帧数。

## 它解决什么

DSH 会把会话里的每一条消息都渲染进 DOM 并参与布局与绘制。会话一长，主线程每帧都在画屏幕外的内容。

## 它怎么做

只对**离视口两屏以外**的消息行生效（一屏内立刻放行，一屏到两屏之间留作死区）：

```css
/* 样式表里只有这条规则，占位高度不写死：由脚本逐行量出内容盒高度后写进行内 */
[data-slot="conversation.chat.flow"] > .civ-far:not([hidden]) {
  content-visibility: auto;
  contain-intrinsic-height: auto 260px;
}
/* 宿主折叠的行保持折叠：作者样式压得过 UA 样式，不写这条折叠会失效 */
[data-slot="conversation.chat.flow"] > [hidden] {
  content-visibility: hidden !important;
  contain-intrinsic-height: none !important;
}
```

- 视口上下各一屏以内的行：不参与，照常渲染
- 越过两屏的行：先量出内容盒高度（不含 padding 与 border）写进占位，再加 `.civ-far` 跳过布局与绘制；一屏到两屏之间是死区，边界行不会来回翻
- 滚回来的行立刻恢复渲染；折叠的行始终 0 高、内容不渲染
- 范围由插件自己用 `IntersectionObserver` 判断；落笔前再按几何复核一次，折叠写完对账总高度，变了就撤回

## 实测

同一个长会话（84 条消息）：

| 检查项 | 结果 |
|---|---|
| 视口内被跳过的行 | 0 |
| 滚动时总高度 | 稳定，与关闭插件时一致 |
| 实际被跳过的行 | 57～68 / 84（只有远端） |
| 折叠的行 | 15 行，高度合计 0 |

## 不做什么

- 不删节点、不改 DOM 结构、不接管 React
- 不读也不写会话数据
- 不注册任何服务端路由（宿主半是空壳，只为让 cordis 能解析到插件入口）

## 用法

- 默认开启。
- 控制台：`__dshConversationVirtualize.status()` 看状态，`.off()` / `.on()` 切换，`.setSize(320)` 调默认占位高度，`.resync()` 重新判定范围，`.fps()` 量一段真实帧率。
- 设置持久化在 localStorage：`dsh-conversation-virtualize`（`off` 关闭）、`dsh-conversation-virtualize-size`。

## 已知边界

- 依赖 Chromium 的 `content-visibility`（Electron 都有）；不支持时不生效，并在控制台说明。
- 远处的行如果内容变了，占位要等它再次进入范围才会重新量取，所以滚动条可能有小幅修正。
- 它只保证“看不出差别”，不改变任何可感知的交互。

---

# English

Raises the frame rate of long DSH conversations.

## What it does

DSH renders every message of a conversation into the DOM, so every frame pays for layout and paint of messages you cannot see. On a long session this drags the UI down.

## How

It only touches message rows **more than two screens away** from the viewport (inside one screen is released at once; the band between one and two screens is left alone):

```css
/* Only this rule lives in the stylesheet; the placeholder is never hard-coded.
   The script measures each row's content-box height and writes it inline. */
[data-slot="conversation.chat.flow"] > .civ-far:not([hidden]) {
  content-visibility: auto;
  contain-intrinsic-height: auto 260px;
}
/* Host-folded rows stay folded: author styles beat the UA rule that folds them */
[data-slot="conversation.chat.flow"] > [hidden] {
  content-visibility: hidden !important;
  contain-intrinsic-height: none !important;
}
```

- Rows within one screen above or below the viewport are left alone
- Rows beyond two screens get their content-box height (padding and border excluded) written into the placeholder first, then `.civ-far` skips their layout and paint; the band between one and two screens is a dead zone, so a row on the edge cannot flip back and forth
- Rows scrolling back in render again immediately; folded rows stay at zero height with no content
- The band is decided by the plugin with `IntersectionObserver`; it is re-checked geometrically right before writing, and the collapsed height is reconciled against the scroll height and rolled back if it moved

## Measured

Same long session (84 messages):

| Check | Result |
|---|---|
| Rows skipped while in the viewport | 0 |
| Total height while scrolling | stable, same as with the plugin off |
| Rows actually skipped | 57–68 of 84 (far ones only) |
| Folded rows | 15, total height 0 |

## What it does not do

- Does not remove nodes, restructure the DOM, or take over React
- Does not read or write session data
- Does not register any server route (the host half is an empty shell so cordis can resolve the entry)

## Usage

- Enabled by default.
- In the console: `__dshConversationVirtualize.status()` for state, `.off()` / `.on()` to toggle, `.setSize(320)` for the default placeholder, `.resync()` to re-evaluate the band, `.fps()` to measure a real frame rate.
- Settings persist in localStorage: `dsh-conversation-virtualize` (`off` disables) and `dsh-conversation-virtualize-size`.

## Known limits

- Requires Chromium's `content-visibility` (every Electron build has it); otherwise nothing happens and the console says so.
- A far row whose content changed keeps its old placeholder until it re-enters the band, so the scrollbar may correct itself slightly.
- It only makes the page invisible-faster; it changes nothing you can perceive.
