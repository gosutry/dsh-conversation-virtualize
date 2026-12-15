// dsh-conversation-virtualize 客户端半 0.1.2
//
// 0.1.1 的问题（发送消息后回到底部，整页狂闪）：折叠远景行时把 border-box 高度
// （getBoundingClientRect().height，含 padding/border）当成占位写了进去，而
// contain-intrinsic-size 替换的是**内容盒**，浏览器写完还要再加回 padding 与 border。
// 于是每折叠一行，总高度就多出该行的 padding+border（实测消息行 +17px/行），
// 长会话能凭空多出上千 px。宿主“贴底/回到底部”的逻辑一旦重新贴底，行就会被
// 重新判界 → 折叠/放行来回翻 → 每帧重绘，就是用户看到的狂闪。
//
// 0.1.2 的修法：
//   1. 占位一律写内容盒高度（减掉 padding 与 border），折叠在几何上必须是无损的；
//      runCollapse 之后再量一次 scrollHeight 对账，变了就整批撤回，绝不把滚动位置顶来顶去。
//   2. 迟滞双带：一屏内立刻放行，**两屏外**才允许折叠，中间一屏是死区，边界行不会来回翻。
//   3. 折叠合批到下一帧，落笔前再按几何核一遍“还在不在两屏外”。宿主刚追加、
//      还没滚过去的新行会被这一核剔掉，所以不需要任何计时器/延时。
//   4. 只在折叠那一刻现量高度，不缓存旧高度；折叠行被放行时清掉占位。
window.__ModuleLoader__.load({
  id: 'dsh-conversation-virtualize',
  factory: function conversationVirtualizeFactory() {
    const VERSION = '0.1.3';
    const FLOW = '[data-slot="conversation.chat.flow"]';
    const STYLE_ID = 'dsh-conversation-virtualize-style';
    const ON_KEY = 'dsh-conversation-virtualize';
    const SIZE_KEY = 'dsh-conversation-virtualize-size';
    const FAR = 'civ-far';
    const DEFAULT_SIZE = 260;
    const MIN_SIZE = 80;
    const MAX_SIZE = 900;
    /** 视口上下各一屏内：一定放行。 */
    const NEAR_RATIO = 1;
    /** 视口上下各两屏外：才允许折叠。中间一屏是迟滞死区，杜绝边界来回翻。 */
    const FAR_RATIO = 2;
    let styleEl = null;
    let docObserver = null;
    let flowObserver = null;
    let ioNear = null;
    let ioFar = null;
    let ioRoot = null;
    let armed = false;
    let watchedFlow = null;
    let collapseQueued = false;
    let resizeQueued = false;

    const pendingCollapse = new Set();
    /** 折叠后总高度对不上账的行：记次数，两次对不上就彻底放过它。 */
    const failed = new WeakMap();

    // 0.1.3 诊断：折叠链路每一步都计数，status() 里一眼看出断在哪一环。
    const diag = { nearCb: 0, farCb: 0, farIn: 0, farOut: 0, queued: 0, runCalls: 0, kept: 0, reverted: 0, failedRows: 0 };
    const observed = new Set();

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
        // 只写高度这一轴：宽度交给正常的块级布局，不去碰行的横向尺寸。
        + 'contain-intrinsic-height:auto ' + px + 'px;'
        + '}'
        // 折叠保护：宿主折叠是 [hidden="until-found"]（UA 给 content-visibility:hidden、高度 0）。
        + FLOW + ' > [hidden]{content-visibility:hidden !important;contain-intrinsic-height:none !important}';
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

    /**
     * 真正的滚动容器。
     * 0.1.2 只按「scrollHeight > clientHeight」往上找，命中的是外层列
     * （DIV.V4vHZW_column，overflow 可见），于是 IntersectionObserver 以它作根，
     * 所有行都算「与它相交」，一个远景行都选不出来。0.1.3 起同时要求
     * overflow-y 真的可滚，并优先认宿主自带的 [data-conversation-scroll]。
     */
    function scroller() {
      const explicit = document.querySelector('[data-conversation-scroll]');
      if (explicit && explicit.scrollHeight > explicit.clientHeight + 1) return explicit;
      const f = flow();
      let el = f && f.parentElement;
      while (el && el !== document.body && el !== document.documentElement) {
        let cs = null;
        try { cs = getComputedStyle(el); } catch { /* ignore */ }
        const oy = cs ? String(cs.overflowY || '') : '';
        if (/(auto|scroll|overlay)/.test(oy) && el.scrollHeight > el.clientHeight + 1) return el;
        el = el.parentElement;
      }
      return document.scrollingElement || document.body;
    }

    /**
     * 折叠前再按几何核一遍：这一行是不是还在两屏外的死区。
     * 不用计时器，也不信上一次观察结果——宿主刚追加消息时行还停在下面，
     * 等它滚过去就未必该折了。
     */
    function stillFar(row, box) {
      const band = (box ? box.clientHeight : (window.innerHeight || 800)) * FAR_RATIO;
      const r = row.getBoundingClientRect();
      if (box) {
        const b = box.getBoundingClientRect();
        return r.bottom < b.top - band || r.top > b.bottom + band;
      }
      return r.bottom < -band || r.top > (window.innerHeight || 800) + band;
    }

    /** 内容盒高度：contain-intrinsic-* 替换的是内容盒，padding/border 由浏览器另外加回。 */
    function contentHeight(row) {
      const rect = row.getBoundingClientRect().height;
      const cs = getComputedStyle(row);
      const pt = parseFloat(cs.paddingTop) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0;
      return Math.max(0, Math.round(rect - pt - pb - bt - bb));
    }

    /** 放行：这一行必须真实渲染。只写样式，不读布局。 */
    function releaseNow(row) {
      if (row.classList.contains(FAR)) row.classList.remove(FAR);
      if (row.style.containIntrinsicHeight !== '') row.style.containIntrinsicHeight = '';
      // 兼容 0.1.1 留下过的那种简写占位
      if (row.style.containIntrinsicSize !== '') row.style.containIntrinsicSize = '';
    }

    function releaseAll() {
      for (const row of rows()) if (row instanceof HTMLElement) releaseNow(row);
      pendingCollapse.clear();
    }

    /**
     * 折叠一批远景行：先集中读（量高度），再集中写，写完对账总高度。
     * 总高度只要变了就整批撤回——宁可少省一点，也绝不把滚动位置顶来顶去。
     */
    function runCollapse() {
      diag.runCalls++;
      if (!isOn()) return;
      const ob = ioFar;
      if (!ob) return;

      const list = [];
      for (const row of pendingCollapse) {
        if (!(row instanceof HTMLElement) || !row.isConnected) continue;
        if (row.hasAttribute('hidden') || row.classList.contains(FAR)) continue;
        if ((failed.get(row) || 0) >= 2) continue;
        list.push(row);
      }
      pendingCollapse.clear();
      if (list.length === 0) return;

      const box = scroller();
      const before = box ? box.scrollHeight : 0;

      // 读阶段：一次布局读，量完不写。顺手把已经不在死区的行剔掉。
      const keep = [];
      const hs = [];
      for (const row of list) {
        if (!stillFar(row, box)) continue;
        keep.push(row);
        hs.push(contentHeight(row));
      }
      if (keep.length === 0) return;
      diag.kept += keep.length;

      // 写阶段。
      for (let i = 0; i < keep.length; i++) {
        const row = keep[i];
        row.style.containIntrinsicHeight = 'auto ' + hs[i] + 'px';
        row.classList.add(FAR);
      }

      // 对账：折叠必须是无损的。
      if (box) {
        const after = box.scrollHeight;
        if (Math.abs(after - before) > 1) {
          diag.reverted++;
          for (const row of keep) {
            releaseNow(row);
            const n = (failed.get(row) || 0) + 1;
            failed.set(row, n);
            if (n >= 2) diag.failedRows++;
          }
        }
      }
    }

    /** 不用计时器：折叠合批到下一帧，边界行越过迟滞带才进来，进来就处理。 */
    function scheduleCollapse() {
      if (collapseQueued) return;
      collapseQueued = true;
      requestAnimationFrame(function () {
        collapseQueued = false;
        runCollapse();
      });
    }

    /** 一屏内：立即放行。放行是无损的（占位本来就等于真实高度），不怕在滚动中做。 */
    function onNear(entries) {
      diag.nearCb += entries.length;
      const on = isOn();
      for (const entry of entries) {
        const row = entry.target;
        if (!(row instanceof HTMLElement)) continue;
        if (!on || entry.isIntersecting || row.hasAttribute('hidden')) {
          pendingCollapse.delete(row);
          releaseNow(row);
        }
      }
    }

    /** 两屏外：只是候选，真正折叠要等滚动停下来。 */
    function onFar(entries) {
      diag.farCb += entries.length;
      if (!isOn()) return;
      let queued = false;
      for (const entry of entries) {
        const row = entry.target;
        if (!(row instanceof HTMLElement)) continue;
        if (entry.isIntersecting) {
          diag.farIn++;
          pendingCollapse.delete(row);
          continue;
        }
        diag.farOut++;
        if (row.hasAttribute('hidden') || row.classList.contains(FAR)) continue;
        if ((failed.get(row) || 0) >= 2) continue;
        pendingCollapse.add(row);
        diag.queued++;
        queued = true;
      }
      if (queued) scheduleCollapse();
    }

    function ensureIos() {
      const f = flow();
      if (!f || typeof IntersectionObserver !== 'function') return;
      const sc = scroller();
      const root = sc && sc !== document.body && sc !== document.documentElement ? sc : null;
      const h = (sc && sc.clientHeight) || 800;
      const nearMargin = Math.round(h * NEAR_RATIO) + 'px 0px';
      const farMargin = Math.round(h * FAR_RATIO) + 'px 0px';

      if (ioRoot !== root) {
        if (ioNear) ioNear.disconnect();
        if (ioFar) ioFar.disconnect();
        ioNear = new IntersectionObserver(onNear, { root: root, rootMargin: nearMargin });
        ioFar = new IntersectionObserver(onFar, { root: root, rootMargin: farMargin });
        ioRoot = root;
      } else {
        try { ioNear.rootMargin = nearMargin; ioFar.rootMargin = farMargin; } catch { /* 旧内核忽略 */ }
      }
    }

    function observe(row) {
      if (!(row instanceof HTMLElement)) return;
      observed.add(row);
      if (ioNear) ioNear.observe(row);
      if (ioFar) ioFar.observe(row);
    }

    function unobserve(row) {
      if (!(row instanceof HTMLElement)) return;
      observed.delete(row);
      if (ioNear) ioNear.unobserve(row);
      if (ioFar) ioFar.unobserve(row);
      pendingCollapse.delete(row);
    }

    function syncObserved() {
      ensureIos();
      const f = flow();
      if (!f) return;
      for (const row of f.children) observe(row);
    }

    /**
     * 0.1.2 的观察器只在「流元素换了」时重建。切换会话时宿主常常复用同一个
     * 消息流节点、只换里面的行 —— 观察器就再也不回调了（实测 near/far 计数冻结，
     * 换会话后一行都不折）。这里在子节点增删后合批重挂一次，保证观察面跟着走。
     */
    let syncQueued = false;
    function scheduleSync() {
      if (syncQueued) return;
      syncQueued = true;
      requestAnimationFrame(function () {
        syncQueued = false;
        syncObserved();
        scheduleCollapse();
      });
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
          // 0.1.2 只在「消息流换了」时补观察器：首屏若是先渲染壳、后挂流，
          // 观察器就永远建不起来（实测 ioFar 一直为 null）。这里补一条兜底。
          else if (!ioFar) syncObserved();
          else ensureIos();
        });
      });
      docObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    /** 只盯消息流自己的增减与折叠状态；不再在这里做任何布局查询（0.1.1 会每帧强制重排）。 */
    function watchFlow() {
      const f = flow();
      if (!f || typeof MutationObserver !== 'function') return;
      if (flowObserver) flowObserver.disconnect();
      flowObserver = new MutationObserver(function (records) {
        for (const rec of records) {
          if (rec.type === 'childList') {
            for (const node of rec.addedNodes) observe(node);
            for (const node of rec.removedNodes) unobserve(node);
            scheduleSync();
          } else if (rec.type === 'attributes' && rec.attributeName === 'hidden') {
            const row = rec.target;
            if (row instanceof HTMLElement) {
              // 折叠/展开是宿主说了算：立即放行，让它按宿主给的尺寸走。
              pendingCollapse.delete(row);
              releaseNow(row);
            }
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
        collapseQueued = false;
        if (ioNear) { ioNear.disconnect(); ioNear = null; }
        if (ioFar) { ioFar.disconnect(); ioFar = null; }
        ioRoot = null;
        releaseAll();
      } else {
        // 0.1.3：关掉会把观察器整个拆掉（ioNear/ioFar=null）。只 syncObserved 不够，
        // 走完整 resync（清候选 + 重建观察器 + 重挂行 + 排一次折叠）。
        resync();
      }
      return on ? 'on' : 'off';
    }

    function setSize(px) {
      const v = Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(Number(px) || DEFAULT_SIZE)));
      try { window.localStorage.setItem(SIZE_KEY, String(v)); } catch { /* ignore */ }
      apply();
      return v;
    }

    /**
     * 0.1.3：按几何直接补一次「两屏外」候选，不依赖 IntersectionObserver 的首轮回调。
     * 关掉再打开（off→on）时观察器是新建的，首轮通知未必会来；只靠 onFar 填候选，
     * 折叠就再也起不来（实测 off→on 后 skipped 一直为 0）。这里按 stillFar 兜底。
     */
    function queueFarByGeometry() {
      if (!isOn()) return;
      const box = scroller();
      if (!box) return;
      for (const row of rows()) {
        if (!(row instanceof HTMLElement)) continue;
        if (row.hasAttribute('hidden') || row.classList.contains(FAR)) continue;
        if ((failed.get(row) || 0) >= 2) continue;
        if (stillFar(row, box)) pendingCollapse.add(row);
      }
    }

    /** 全量对账：窗口尺寸变了、滚动尺度变了。 */
    function resync() {
      pendingCollapse.clear();
      syncObserved();
      queueFarByGeometry();
      scheduleCollapse();
      return rows().length;
    }

    function boot() {
      apply();
      watchDocument();
      if (flow()) { watchedFlow = flow(); watchFlow(); }
      syncObserved();
      window.addEventListener('resize', function () {
        if (resizeQueued) return;
        resizeQueued = true;
        requestAnimationFrame(function () { resizeQueued = false; resync(); });
      }, { passive: true });
      armed = true;
      const n = rows().length;
      if (n > 0) {
        console.info('[dsh-conversation-virtualize] 已启用：消息行 ' + n + ' 条，仅折叠 ' + FAR_RATIO + ' 屏以外且滚动停下的行');
      }
    }

    window.__dshConversationVirtualize = {
      on: function () { return setOn(true); },
      off: function () { return setOn(false); },
      setSize: setSize,
      resync: resync,
      status: function () {
        const list = rows();
        return {
          version: VERSION,
          supported: supported(),
          on: isOn(),
          size: size(),
          armed: armed,
          rows: list.length,
          skipped: list.filter((r) => r.classList.contains(FAR)).length,
          folded: list.filter((r) => r.hasAttribute('hidden')).length,
          pending: pendingCollapse.size,
          style: !!document.getElementById(STYLE_ID),
          diag: {
            observed: observed.size,
            ioNear: !!ioNear,
            ioFar: !!ioFar,
            root: ioRoot ? (ioRoot.tagName + '.' + String(ioRoot.className || '').split(' ')[0]).slice(0, 28) : 'null',
            ...diag,
          },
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
