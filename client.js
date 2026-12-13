// dsh-conversation-virtualize 客户端半：只跳过远离视口的消息行。
// 0.1.0~0.1.1 是给会话页每一行都套 content-visibility:auto，谁该跳过交给浏览器判断；
// 这里由插件自己划界：IntersectionObserver 盯住每一行，视口上下各一屏内的行永远真实渲染，
// 只有离开这个范围的行才加 .civ-far 去跳过。折叠行（[hidden]）始终 0 高。
window.__ModuleLoader__.load({
  id: 'dsh-conversation-virtualize',
  factory: function conversationVirtualizeFactory() {
    const FLOW = '[data-slot="conversation.chat.flow"]';
    const STYLE_ID = 'dsh-conversation-virtualize-style';
    const ON_KEY = 'dsh-conversation-virtualize';
    const SIZE_KEY = 'dsh-conversation-virtualize-size';
    const FAR = 'civ-far';
    const DEFAULT_SIZE = 260;
    const MIN_SIZE = 80;
    const MAX_SIZE = 900;
    /** 视口上下各留几屏给真实渲染。范围内的行一律不跳过。 */
    const NEAR_RATIO = 1;

    let styleEl = null;
    let docObserver = null;
    let flowObserver = null;
    let io = null;
    let armed = false;
    let watchedFlow = null;
    let resizeTimer = null;

    // 合批：一轮观察结果先在读阶段量完，再在写阶段统一改 DOM，避免读写交替触发整页重排。
    let pendingRelease = new Set();
    let pendingSkip = new Set();
    let flushQueued = false;
    const heights = new WeakMap();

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
      return FLOW + ' > .' + FAR + ':not([hidden]){'
        + 'content-visibility:auto;'
        + 'contain-intrinsic-size:auto ' + px + 'px;'
        + '}'
        // 折叠保护：宿主折叠是 [hidden="until-found"]（UA 给 content-visibility:hidden、高度 0）。
        // 作者样式压得过 UA 样式，这条 !important 顶住任何残留的行内占位。
        + FLOW + ' > [hidden]{content-visibility:hidden !important;contain-intrinsic-size:none !important}';
    }

    function apply() {
      if (!supported()) {
        console.info('[dsh-conversation-virtualize] 当前内核不支持 content-visibility，插件不生效');
        return;
      }
      if (!styleEl || !styleEl.isConnected) {
        styleEl = document.getElementById(STYLE_ID);
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = STYLE_ID;
          styleEl.setAttribute('data-dsh-conversation-virtualize', '1');
          (document.head || document.documentElement).appendChild(styleEl);
        }
      }
      const on = isOn();
      const css = cssFor(on, size());
      if (styleEl.textContent !== css) styleEl.textContent = css;
      try {
        document.documentElement.setAttribute('data-dsh-conversation-virtualize', on ? 'on' : 'off');
      } catch { /* ignore */ }
    }

    function flow() { return document.querySelector(FLOW); }

    function rows() {
      const f = flow();
      return f ? [...f.children] : [];
    }

    function scroller() {
      const f = flow();
      let el = f && f.parentElement;
      while (el && el !== document.body && el.scrollHeight <= el.clientHeight) el = el.parentElement;
      return el;
    }

    /** 放行：这一行必须真实渲染。只写样式，不读布局。 */
    function releaseNow(row) {
      if (row.classList.contains(FAR)) row.classList.remove(FAR);
      if (row.style.containIntrinsicSize !== '') row.style.containIntrinsicSize = '';
    }

    /**
     * 一轮观察结果合批处理：先集中量高度（一次布局读），再集中改样式（一次布局写）。
     * 这样即使一次进入几十行，也只付出一次布局代价。
     */
    function flush() {
      flushQueued = false;
      const release = [...pendingRelease];
      const skip = [...pendingSkip];
      pendingRelease = new Set();
      pendingSkip = new Set();

      for (const row of release) releaseNow(row);

      // 读阶段：真实高度只在“即将离开视口”这一刻量一次，量完缓存。
      const measure = [];
      for (const row of skip) {
        if (!(row instanceof HTMLElement)) continue;
        if (row.hasAttribute('hidden') || row.classList.contains(FAR)) continue;
        const cached = heights.get(row);
        if (cached === void 0) measure.push(row); else row.__cvH = cached;
      }
      if (measure.length > 0) {
        const box = scroller();
        void (box && box.clientHeight); // 先冲掉待处理的布局变更
        for (const row of measure) {
          const h = Math.round(row.getBoundingClientRect().height);
          heights.set(row, h);
          row.__cvH = h;
        }
      }

      // 写阶段：一次性写占位与 class。
      for (const row of skip) {
        if (!(row instanceof HTMLElement)) continue;
        if (row.hasAttribute('hidden') || row.classList.contains(FAR)) continue;
        const h = row.__cvH;
        if (typeof h === 'number') row.style.containIntrinsicSize = 'auto ' + h + 'px';
        row.classList.add(FAR);
        delete row.__cvH;
      }
    }

    function scheduleFlush() {
      if (flushQueued) return;
      flushQueued = true;
      requestAnimationFrame(flush);
    }

    function onIntersect(entries) {
      const on = isOn();
      for (const entry of entries) {
        const row = entry.target;
        if (!(row instanceof HTMLElement)) continue;
        if (!on) { releaseNow(row); continue; }
        if (entry.isIntersecting) pendingRelease.add(row);
        else pendingSkip.add(row);
      }
      scheduleFlush();
    }

    function ensureIo() {
      const f = flow();
      if (!f || typeof IntersectionObserver !== 'function') return null;
      const sc = scroller();
      const margin = Math.round(((sc && sc.clientHeight) || 800) * NEAR_RATIO);
      if (io) {
        // 视口尺寸变化时只更新 rootMargin，不重建观察列表。
        try { io.rootMargin = margin + 'px 0px'; } catch { /* 旧内核不支持改 margin，重建 */ }
      }
      if (!io) {
        io = new IntersectionObserver(onIntersect, {
          root: sc && sc !== document.body ? sc : null,
          rootMargin: margin + 'px 0px',
        });
      }
      return io;
    }

    /** 只观察缺的、取消观察没了的；绝不整表重建。 */
    function syncObserved() {
      const ob = ensureIo();
      if (!ob) return;
      const f = flow();
      if (!f) return;
      for (const row of f.children) if (row instanceof HTMLElement) ob.observe(row);
    }

    /** 文档级观察者：补样式、等消息流出现、流被整体换掉时重挂。合批到下一帧。 */
    function watchDocument() {
      if (docObserver || typeof MutationObserver !== 'function') return;
      let queued = false;
      docObserver = new MutationObserver(function () {
        if (queued) return;
        queued = true;
        requestAnimationFrame(function () {
          queued = false;
          if (!document.getElementById(STYLE_ID)) apply();
          const f = flow();
          if (!f) return;
          if (f !== watchedFlow) { watchedFlow = f; watchFlow(); syncObserved(); }
          else if (!io) syncObserved();
        });
      });
      docObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    /** 只盯消息流自己的增减与折叠状态；新行单独 observe，不惊动其它行。 */
    function watchFlow() {
      const f = flow();
      if (!f || typeof MutationObserver !== 'function') return;
      if (flowObserver) flowObserver.disconnect();
      flowObserver = new MutationObserver(function (records) {
        const ob = ensureIo();
        for (const rec of records) {
          if (rec.type === 'childList') {
            for (const node of rec.addedNodes) if (node instanceof HTMLElement && ob) ob.observe(node);
            for (const node of rec.removedNodes) if (node instanceof HTMLElement && ob) ob.unobserve(node);
          } else if (rec.type === 'attributes' && rec.attributeName === 'hidden') {
            const row = rec.target;
            if (row instanceof HTMLElement) { pendingSkip.delete(row); pendingRelease.add(row); scheduleFlush(); }
          }
        }
      });
      flowObserver.observe(f, { childList: true, attributes: true, attributeFilter: ['hidden'] });
    }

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
      if (!on) {
        for (const row of rows()) if (row instanceof HTMLElement) releaseNow(row);
        if (io) { io.disconnect(); io = null; }
      } else {
        syncObserved();
      }
      return on ? 'on' : 'off';
    }

    function setSize(px) {
      const v = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(Number(px) || DEFAULT_SIZE)));
      try { window.localStorage.setItem(SIZE_KEY, String(v)); } catch { /* ignore */ }
      apply();
      return v;
    }

    /** 全量对账：重新判定一遍范围（窗口尺寸变了、滚动尺度变了）。 */
    function resync() {
      pendingRelease.clear();
      pendingSkip.clear();
      syncObserved();
      return rows().length;
    }

    function boot() {
      apply();
      watchDocument();
      if (flow()) { watchedFlow = flow(); watchFlow(); }
      syncObserved();
      armed = true;
      const n = rows().length;
      if (n > 0) {
        console.info('[dsh-conversation-virtualize] 已启用：消息行 ' + n + ' 条，仅跳过视口外 ' + NEAR_RATIO + ' 屏以外的行');
      }
      window.addEventListener('resize', function () {
        if (resizeTimer !== null) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () { resizeTimer = null; resync(); }, 200);
      }, { passive: true });
    }

    window.__dshConversationVirtualize = {
      on: function () { return setOn(true); },
      off: function () { return setOn(false); },
      setSize: setSize,
      resync: resync,
      status: function () {
        const list = rows();
        return {
          supported: supported(),
          on: isOn(),
          size: size(),
          armed: armed,
          rows: list.length,
          skipped: list.filter((r) => r.classList.contains(FAR)).length,
          folded: list.filter((r) => r.hasAttribute('hidden')).length,
          style: !!document.getElementById(STYLE_ID),
        };
      },
      fps: measureFps,
    };

    return {
      inject: [],
      apply: function () {
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', boot, { once: true });
        } else {
          boot();
        }
      },
    };
  },
});
