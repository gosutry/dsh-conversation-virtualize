// dsh-conversation-virtualize 客户端半：给长会话的消息流做「内容可见性虚拟化」。
// 只注入一条 CSS —— 不接管 React、不改 DOM 结构、不删节点、不碰会话数据。
// 原理：content-visibility:auto 让浏览器跳过屏幕外消息行的布局与绘制（Chromium 内部的
// 惰性渲染），contain-intrinsic-size:auto 用上一次真实高度占位，滚动条不会乱跳。
window.__ModuleLoader__.load({
  id: 'dsh-conversation-virtualize',
  factory: function conversationVirtualizeFactory() {
    // 消息流容器：宿主自带的稳定锚点（实测它就是消息行的直接父节点）。
    const FLOW = '[data-slot="conversation.chat.flow"]';
    const STYLE_ID = 'dsh-conversation-virtualize-style';
    const ON_KEY = 'dsh-conversation-virtualize';            // 'off' = 关闭；其它 = 开启
    const SIZE_KEY = 'dsh-conversation-virtualize-size';     // 每条消息的占位高度（px）
    const DEFAULT_SIZE = 260;
    const MIN_SIZE = 80;
    const MAX_SIZE = 900;

    let styleEl = null;
    let observer = null;

    function supported() {
      return typeof CSS !== 'undefined'
        && typeof CSS.supports === 'function'
        && CSS.supports('content-visibility', 'auto');
    }

    function isOn() {
      try { return window.localStorage.getItem(ON_KEY) !== 'off'; } catch { return true; }
    }

    function size() {
      let v = DEFAULT_SIZE;
      try { v = Number(window.localStorage.getItem(SIZE_KEY)) || DEFAULT_SIZE; } catch { /* 读不到就用默认 */ }
      return Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(v)));
    }

    function cssFor(on, px) {
      if (!on) return '';
      return FLOW + ' > *{'
        + 'content-visibility:auto;'
        + 'contain-intrinsic-size:auto ' + px + 'px;'
        + '}';
    }

    /** 装上 / 换掉那条样式。任何情况下都不动别人的节点。 */
    function apply() {
      if (!supported()) {
        console.info('[dsh-conversation-virtualize] 当前内核不支持 content-visibility，插件不生效');
        return;
      }
      const on = isOn();
      if (!styleEl || !styleEl.isConnected) {
        styleEl = document.getElementById(STYLE_ID);
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = STYLE_ID;
          styleEl.setAttribute('data-dsh-conversation-virtualize', '1');
          (document.head || document.documentElement).appendChild(styleEl);
        }
      }
      const css = cssFor(on, size());
      if (styleEl.textContent !== css) styleEl.textContent = css;
      try {
        document.documentElement.setAttribute('data-dsh-conversation-virtualize', on ? 'on' : 'off');
      } catch { /* ignore */ }
    }

    /** 宿主偶尔会重建 head（主题切换等）：样式节点丢了就补回去。 */
    function watchStyle() {
      if (observer || typeof MutationObserver !== 'function') return;
      observer = new MutationObserver(function () {
        if (!document.getElementById(STYLE_ID)) apply();
      });
      observer.observe(document.documentElement, { childList: true, subtree: false });
    }

    function rows() {
      const flow = document.querySelector(FLOW);
      return flow ? flow.children.length : 0;
    }

    /** 量一段真实 rAF 帧率（给主人自证用，不常驻）。 */
    function measureFps(ms) {
      return new Promise(function (resolve) {
        let n = 0;
        const t0 = performance.now();
        const win = Math.max(200, Number(ms) || 1200);
        function tick() {
          n += 1;
          if (performance.now() - t0 < win) requestAnimationFrame(tick);
          else resolve(Math.round((n * 1000) / (performance.now() - t0)));
        }
        requestAnimationFrame(tick);
      });
    }

    function setOn(on) {
      try { window.localStorage.setItem(ON_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
      apply();
      return on ? 'on' : 'off';
    }

    function setSize(px) {
      const v = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(Number(px) || DEFAULT_SIZE)));
      try { window.localStorage.setItem(SIZE_KEY, String(v)); } catch { /* ignore */ }
      apply();
      return v;
    }

    function boot() {
      apply();
      watchStyle();
      const n = rows();
      if (n > 0) {
        console.info('[dsh-conversation-virtualize] 已启用：消息行 ' + n + ' 条，占位高度 ' + size() + 'px');
      }
    }

    // 控制面：出问题时可从控制台一键关掉，不必卸载插件。
    window.__dshConversationVirtualize = {
      on: function () { return setOn(true); },
      off: function () { return setOn(false); },
      setSize: setSize,
      status: function () {
        return { supported: supported(), on: isOn(), size: size(), rows: rows(), style: !!document.getElementById(STYLE_ID) };
      },
      fps: measureFps,
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }
  },
});
