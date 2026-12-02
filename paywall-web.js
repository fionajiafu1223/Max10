// paywall-web.js — 网页版付费墙弹窗模块（Stripe 版）
// 引入方式：<script src="paywall-web.js"></script>
// 使用方式：requirePremium(callbackFn) — 若已付费直接执行回调，否则弹出付费墙
//           checkPremium() — 返回 Promise<boolean>
// 说明：UI 和 checkPremium() 逻辑与 App 端 paywall.js 保持一致，
//      仅将购买流程从 RevenueCat 原生插件改为 Stripe Checkout（网页跳转）
// 版本：2026-08-18（新增：checkPremium 查询失败时自动上报诊断信息到后台，
//                    方便远程排查"付了款但显示不是会员"这类问题，不影响界面）
// 2026-12-02：多语言（文字来自语言包 pw.* / pw.web.*）；加入 guardPage、加载转圈、
//             免费功能列表与 App 一致；Stripe 购买 / 会员查询逻辑未改动

(function() {
  'use strict';

  // 取语言包文字；页面没加载 i18n.js 或找不到编号时，用简体原文
  function tr(key, zh, vars) {
    let s = null;
    if (window.I18N) { s = window.I18N.t(key, vars); if (s === key) s = null; }
    if (s == null) {
      s = zh;
      if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
    }
    return s;
  }
  function L(pair) { return tr(pair[0], pair[1]); }

  const WORKER_URL = 'https://api.freedreleasing.com';

  // 默认价格（人民币），在拿到 /pricing 接口结果之前先用这个兜底显示
  const PLANS = [
    { id:'monthly',   label:['pw.plan.monthly','月度会员'],   sublabel:['pw.plan.monthlySub','Monthly'],     price:'¥8',  period:['pw.period.month','/ 月'],   badge:null,                               highlight:false },
    { id:'yearly',    label:['pw.plan.yearly','年度会员'],    sublabel:['pw.plan.yearlySub','Annual'],       price:'¥68', period:['pw.period.year','/ 年'],    badge:['pw.badge.yearly','最划算 省29%'], highlight:true  },
    { id:'quarterly', label:['pw.plan.quarterly','季度会员'], sublabel:['pw.plan.quarterlySub','Quarterly'], price:'¥18', period:['pw.period.quarter','/ 季'], badge:['pw.badge.quarterly','省25%'],    highlight:false },
  ];

  let _pricingFetched = false;
  let _userCountry = null;

  // ─── 根据访问者所在地区，向 Worker 请求对应货币价格，更新 PLANS 里显示的数字 ───
  async function fetchRegionalPricing() {
    if (_pricingFetched) return; // 一个页面只需要请求一次
    try {
      const res = await fetch(`${WORKER_URL}/pricing`);
      if (!res.ok) return;
      const data = await res.json();
      _userCountry = data.country || null;
      const symbol = data.symbol || '¥';
      const monthlyPlan = PLANS.find(p => p.id === 'monthly');
      const quarterlyPlan = PLANS.find(p => p.id === 'quarterly');
      const yearlyPlan = PLANS.find(p => p.id === 'yearly');
      if (monthlyPlan && data.monthly != null) monthlyPlan.price = symbol + formatAmount(data.monthly);
      if (quarterlyPlan && data.quarterly != null) quarterlyPlan.price = symbol + formatAmount(data.quarterly);
      if (yearlyPlan && data.yearly != null) yearlyPlan.price = symbol + formatAmount(data.yearly);
      _pricingFetched = true;
    } catch (_) {
      // 请求失败就保留默认的人民币价格显示，不影响弹窗正常打开
    }
  }

  // 格式化金额：整数不带小数点，非整数保留原样（比如 14.9、19.99）
  function formatAmount(n) {
    return Number.isInteger(n) ? String(n) : String(n);
  }

  // 2026-12-02：和 App 一致——情绪/欲望释放每天各1次，非会员 1 个目标名额
  const FEATURES_FREE = [['pw.feat.emotion','情绪释放（每天1次）'], ['pw.feat.desire','欲望释放（每天1次）'], ['pw.feat.goal1','目标表（1个目标）']];
  const FEATURES_PAID_LEFT = [
    { label: ['pw.group.tools','释放工具'], items: [['pw.feat.identify','识别即释放'], ['pw.feat.emotionDesire','情绪欲望释放'], ['pw.feat.doublesides','好处坏处释放'], ['pw.feat.wealth','财富释放'], ['pw.feat.relationship','人际关系释放'], ['pw.feat.body','身体健康释放']] },
  ];
  const FEATURES_PAID_RIGHT = [
    { label: ['pw.group.assistant','释放助手'], items: [] },
    { label: ['pw.group.goals','目标表'], items: [] },
    { label: ['pw.group.gains','收获本'], items: [] },
  ];

  // ─── 缓存说明（本次修复的核心） ───────────────────────────
  // _premiumCache 记录"上一次成功查询"到的结果；null 表示还没有任何成功查询过。
  // _cacheTime 只在成功查询时更新，用来判断缓存是否在 5 分钟有效期内。
  // 关键改动：网络请求失败/超时/接口报错时，不再把结果强制写成 false 并计入缓存有效期，
  // 而是"保留上一次已知的结果"（如果有），并让下一次调用立刻重新尝试查询，
  // 不需要用户手动刷新页面等 5 分钟窗口过去。
  let _premiumCache = null;
  let _paymentIssueCache = false;
  let _cacheTime = 0;
  const CACHE_TTL = 5 * 60 * 1000;
  let _selectedPlan = PLANS[0];
  let _onGrantedCallback = null;

  // ─── 新增：悄悄上报诊断信息，不影响用户看到的任何界面 ───────
  // 用一个不会阻塞、不会抛错的 GET 请求，把 checkPremium 失败的真实原因
  // 发给后台记录下来。即使这个上报请求本身也失败了，也完全静默忽略，
  // 绝不能因为诊断上报本身出问题而影响正常的付费墙逻辑。
  function reportCheckFailure(reason, detail) {
    try {
      const params = new URLSearchParams();
      params.set('reason', reason);
      if (detail && detail.status) params.set('status', String(detail.status));
      if (detail && detail.msg) params.set('msg', String(detail.msg).slice(0, 200));
      const uid = getTokenUserIdForDiagnostics();
      if (uid) params.set('uid', uid);
      fetch(`${WORKER_URL}/log-error?${params.toString()}`, { method: 'GET' }).catch(function(){});
    } catch (_) {
      // 诊断上报本身出错也完全忽略，不影响任何正常流程
    }
  }

  // 尝试从本地 token 里解析出 user id，仅用于诊断记录，解析失败就不带这个字段
  function getTokenUserIdForDiagnostics() {
    try {
      const token = getToken();
      if (!token) return null;
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      return (payload && payload.sub) || null;
    } catch (_) {
      return null;
    }
  }

  // ─── 与 App 端完全一致：从 localStorage 读 Supabase token ───
  function getToken() {
    try {
      const direct = localStorage.getItem('sb-ryoaxziysgdkjcjiuqti-auth-token');
      if (direct) {
        const val = JSON.parse(direct);
        const token = val?.access_token || val?.session?.access_token;
        if (token) return token;
      }
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.includes('supabase') || key.includes('sb-')) && key.includes('auth')) {
          const val = JSON.parse(localStorage.getItem(key));
          const token = val?.access_token || val?.session?.access_token;
          if (token) return token;
        }
      }
    } catch(_) {}
    return null;
  }

  // 单次查询 /subscription/status；非 2xx 抛错并带上 HTTP 状态码
  async function fetchStatusOnce(token) {
    const res = await fetch(`${WORKER_URL}/subscription/status`, {
      method: 'GET', headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!res.ok) {
      const e = new Error('HTTP ' + res.status);
      e._httpStatus = res.status;
      throw e;
    }
    return res.json();
  }

  // 等 token 就绪：刚登录时 session 写入 localStorage 可能有延迟
  async function getTokenWithWait(maxWaitMs) {
    let token = getToken();
    const deadline = Date.now() + (maxWaitMs || 0);
    while (!token && Date.now() < deadline) {
      await new Promise(function(r){ setTimeout(r, 300); });
      token = getToken();
    }
    return token;
  }

  // token 过期（401）时，用页面上的 Supabase 客户端续期，拿新 token
  // 页面没有客户端或续期失败（比如连不上 supabase.co）就返回 null
  async function refreshToken() {
    try {
      const client = window.freedSupa;
      if (!client || !client.auth) return null;
      const { data, error } = await client.auth.refreshSession();
      if (error) return null;
      return (data && data.session && data.session.access_token) || getToken();
    } catch (_) {
      return null;
    }
  }

  // 未知状态（查询彻底失败、又没有历史结果）时放行：
  // 宁可漏放，也不把付费用户误锁在付费墙外（与 App 端一致）
  const FAIL_OPEN_WHEN_UNKNOWN = true;

  // ─── 查询会员状态（与 App 端加固版一致，另加 token 过期自动续期）───
  // 只有成功确认过的结果才写缓存；查询失败＝未知状态，绝不缓存“非会员”
  async function checkPremium(forceRefresh) {
    const now = Date.now();
    if (!forceRefresh && _premiumCache !== null && (now - _cacheTime) < CACHE_TTL) return _premiumCache;

    let token = await getTokenWithWait(1500);
    if (!token) {
      // 确实没有 token＝未登录
      reportCheckFailure('no_token');
      _premiumCache = false; _paymentIssueCache = false; _cacheTime = now;
      return false;
    }

    let lastErr = null;
    let refreshed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const data = await fetchStatusOnce(token);
        _premiumCache = data.is_premium === true;
        _paymentIssueCache = data.payment_issue === true;
        _cacheTime = now;
        return _premiumCache;
      } catch (err) {
        lastErr = err;
        if (err._httpStatus === 401 || err._httpStatus === 403) {
          // token 过期：只续期一次，续期成功立刻用新 token 重查
          if (refreshed) break;
          refreshed = true;
          const newToken = await refreshToken();
          if (!newToken) break;
          token = newToken;
          continue;
        }
        if (attempt < 2) await new Promise(function(r){ setTimeout(r, 500 * (attempt + 1)); });
      }
    }

    if (lastErr) {
      reportCheckFailure(lastErr._httpStatus ? 'http_error' : 'network_error',
        { status: lastErr._httpStatus, msg: lastErr.message });
    }
    // 查询彻底失败：不写缓存，下次会重新查
    if (_premiumCache !== null) return _premiumCache;
    return FAIL_OPEN_WHEN_UNKNOWN;
  }

  // 是否存在扣款问题（需先调用过 checkPremium，缓存共享）
  function hasPaymentIssue() {
    return _paymentIssueCache;
  }

  // ─── 跳转到 Stripe Customer Portal，管理/取消订阅 ───────
  async function openManageSubscription() {
    const token = getToken();
    if (!token) {
      const redirect = encodeURIComponent(window.location.href);
      window.location.href = 'web.html?login=1&redirect=' + redirect;
      return;
    }
    try {
      const res = await fetch(`${WORKER_URL}/stripe/create-portal-session`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        throw new Error(data.error || tr('pw.web.manageFailed','无法打开订阅管理页面'));
      }
      window.location.href = data.url;
    } catch (err) {
      alert(tr('pw.web.manageAlert','打开订阅管理失败：') + (err && err.message ? err.message : tr('pw.web.retryLater','请稍后再试')));
    }
  }

  // ─── 需要付费权限的入口 ───────────────────────────────
  // ─── 加载转圈（和 App 端 paywall.js 同一个样子）────────────
  function spinOn() {
    let el = document.getElementById('freed-pw-spinner');
    if (!el) {
      if (!document.getElementById('freed-pw-spinner-css')) {
        const st = document.createElement('style');
        st.id = 'freed-pw-spinner-css';
        st.textContent = '#freed-pw-spinner{position:fixed;left:50%;top:50%;' +
          'width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;box-sizing:border-box;' +
          'border:3.5px solid rgba(255,255,255,0.6);border-top-color:#4a9fd4;' +
          'background:rgba(255,255,255,0.18);' +
          'z-index:2147483600;pointer-events:none;opacity:0;transition:opacity .2s;' +
          'animation:freedPwSpin .8s linear infinite;' +
          'box-shadow:0 0 0 9px rgba(255,255,255,0.32),0 4px 18px rgba(0,40,90,0.18);}' +
          '#freed-pw-spinner.on{opacity:1;}@keyframes freedPwSpin{to{transform:rotate(360deg)}}';
        document.head.appendChild(st);
      }
      el = document.createElement('div');
      el.id = 'freed-pw-spinner';
      document.body.appendChild(el);
    }
    void el.offsetWidth;
    el.classList.add('on');
  }
  function spinOff() {
    const el = document.getElementById('freed-pw-spinner');
    if (el) el.classList.remove('on');
  }
  window.addEventListener('pageshow', function () { spinOff(); });

  // opts.navigating = true：通过后要跳到另一个页面，点下去马上转圈，一直转到新页面出来
  async function requirePremium(onGranted, opts) {
    const navigating = !!(opts && opts.navigating);
    let t = null;
    if (navigating) spinOn(); else t = setTimeout(spinOn, 300);
    let isPremium;
    try { isPremium = await checkPremium(); }
    finally { clearTimeout(t); }
    if (isPremium) {
      if (!navigating) spinOff();
      if (typeof onGranted === 'function') onGranted();
      return;
    }
    spinOff();
    showPaywall(onGranted);
  }

  function injectStyles() {
    if (document.getElementById('pw-styles')) return;
    const style = document.createElement('style');
    style.id = 'pw-styles';
    style.textContent = `
      #pw-overlay {
        position: fixed; inset: 0; z-index: 9999;
        background: rgba(0,10,30,0.45);
        display: flex; align-items: center; justify-content: center;
        padding: 20px;
        animation: pwFadeIn 0.22s ease;
      }
      @keyframes pwFadeIn { from{opacity:0} to{opacity:1} }
      #pw-sheet {
        width: 100%; max-width: 420px;
        background: rgba(8,28,70,0.92);
        backdrop-filter: blur(24px);
        -webkit-backdrop-filter: blur(24px);
        border-radius: 24px;
        padding: 22px 16px 20px;
        max-height: 88vh; overflow-y: auto;
        animation: pwPopIn 0.28s cubic-bezier(0.34,1.56,0.64,1);
        font-family: 'Noto Serif SC', serif;
        border: 1px solid rgba(120,180,255,0.25);
        box-shadow: 0 8px 48px rgba(0,20,60,0.45), inset 0 1px 0 rgba(255,255,255,0.12);
        position: relative;
      }
      @keyframes pwPopIn { from{opacity:0;transform:scale(0.92)} to{opacity:1;transform:scale(1)} }
      #pw-close {
        position: absolute; top: 14px; right: 14px;
        width: 26px; height: 26px; border-radius: 50%;
        background: rgba(255,255,255,0.30); border: none;
        color: rgba(10,50,90,0.75); font-size: 0.85rem;
        cursor: pointer; display: flex; align-items: center; justify-content: center;
        transition: background 0.15s;
      }
      #pw-close:hover { background: rgba(255,255,255,0.50); }
      #pw-sheet h2 {
        text-align: center; font-size: 1.05rem; letter-spacing: 0.14em;
        color: rgba(235,245,255,0.97); margin-bottom: 3px;
      }
      #pw-sheet .pw-sub {
        text-align: center; font-size: 0.74rem; color: rgba(220,235,250,0.75);
        font-family: 'Noto Sans SC', sans-serif; margin-bottom: 14px; letter-spacing: 0.04em;
      }

      .pw-features { display: flex; gap: 8px; margin-bottom: 14px; align-items: stretch; }
      .pw-feat-col { border-radius: 14px; padding: 11px 10px; }
      .pw-feat-col.free {
        flex: 0 0 32%;
        background: #ffffff;
        border: 1px solid rgba(160,200,235,0.45);
      }
      .pw-feat-col.paid {
        flex: 1;
        background: #ffffff;
        border: 1px solid rgba(74,159,212,0.30);
      }
      .pw-feat-title {
        font-size: 0.68rem; letter-spacing: 0.06em; margin-bottom: 7px;
        text-align: center; font-family: 'Noto Sans SC', sans-serif;
      }
      .pw-feat-col.free .pw-feat-title { color: #5a7aa0; }
      .pw-feat-col.paid .pw-feat-title { color: #5a7aa0; }
      .pw-feat-item {
        font-size: 0.67rem; font-family: 'Noto Sans SC', sans-serif;
        line-height: 1.95; padding-left: 2px; color: #2a4a6a;
        white-space: nowrap;
      }

      .pw-paid-groups { display: flex; gap: 8px; }
      .pw-paid-col { flex: 1; display: flex; flex-direction: column; gap: 6px; }
      .pw-paid-group { display: flex; flex-direction: column; }
      .pw-paid-group-label {
        font-size: 0.63rem; color: #4a9fd4; font-family: 'Noto Sans SC', sans-serif;
        letter-spacing: 0.05em; margin-bottom: 2px; white-space: nowrap;
      }
      .pw-paid-group-item {
        font-size: 0.66rem; color: #2a4a6a; font-family: 'Noto Sans SC', sans-serif;
        line-height: 1.85; white-space: nowrap;
      }

      .pw-plans { display: flex; flex-direction: column; gap: 8px; margin-bottom: 14px; }
      .pw-plan {
        border-radius: 12px; padding: 10px 14px;
        border: 2px solid rgba(160,200,235,0.40);
        background: #ffffff;
        cursor: pointer; transition: all 0.18s;
        display: flex; align-items: center; justify-content: space-between;
        position: relative;
      }
      .pw-plan:hover { border-color: rgba(74,159,212,0.6); }
      .pw-plan.selected { border: 2px solid #4a9fd4 !important; background: #b8dff5 !important; }
      .pw-plan.highlight { background: #ffffff; }
      .pw-plan.highlight.selected { border: 2px solid #4a9fd4 !important; background: #b8dff5 !important; }

      .pw-plan-badge {
        position: absolute; top: -8px; right: 10px;
        background: linear-gradient(135deg, #4a9fd4, #3ab8a0);
        color: #fff; font-size: 0.60rem; padding: 2px 9px;
        border-radius: 99px; letter-spacing: 0.06em; font-family: 'Noto Sans SC', sans-serif;
        box-shadow: 0 2px 8px rgba(58,184,160,0.40);
      }
      .pw-plan-left { display: flex; flex-direction: column; gap: 2px; }
      .pw-plan-name { font-size: 0.86rem; color: #2a4a6a; letter-spacing: 0.06em; }
      .pw-plan-sub { font-size: 0.65rem; color: #5a7aa0; font-family:'Noto Sans SC',sans-serif; }
      .pw-plan-right { display: flex; align-items: baseline; gap: 2px; }
      .pw-plan-price { font-size: 1.22rem; color: #4a9fd4; }
      .pw-plan-period { font-size: 0.65rem; color: #5a7aa0; font-family:'Noto Sans SC',sans-serif; }

      .pw-trial-note {
        text-align: center; font-size: 0.62rem; color: rgba(220,235,250,0.65);
        font-family: 'Noto Sans SC', sans-serif; margin-bottom: 10px;
      }
      .pw-btn {
        width: 100%; padding: 12px; border: none; border-radius: 12px;
        background: linear-gradient(135deg, #4a9fd4, #3ab8a0);
        color: #fff; font-size: 0.92rem; letter-spacing: 0.08em;
        font-family: 'Noto Sans SC', sans-serif; cursor: pointer;
        box-shadow: 0 4px 16px rgba(58,140,184,0.35);
        transition: opacity 0.15s;
      }
      .pw-btn:disabled { opacity: 0.6; cursor: not-allowed; }
      .pw-msg {
        text-align: center; font-size: 0.7rem; margin-top: 8px;
        font-family: 'Noto Sans SC', sans-serif; min-height: 16px;
      }
      .pw-msg.error { color: #ff8a8a; }
      .pw-msg.success { color: #7be0c0; }

      /* 繁体版换成 TC 字体 */
      html[lang="zh-TW"] #pw-sheet, html[lang="zh-TW"] .pw-btn { font-family: 'Noto Serif TC', serif; }
      html[lang="zh-TW"] #pw-sheet .pw-sub, html[lang="zh-TW"] .pw-feat-title, html[lang="zh-TW"] .pw-feat-item,
      html[lang="zh-TW"] .pw-paid-group-label, html[lang="zh-TW"] .pw-paid-group-item, html[lang="zh-TW"] .pw-plan-badge,
      html[lang="zh-TW"] .pw-plan-sub, html[lang="zh-TW"] .pw-plan-period, html[lang="zh-TW"] .pw-trial-note,
      html[lang="zh-TW"] .pw-msg { font-family: 'Noto Sans TC', sans-serif; }
      /* 英文字长，功能列表允许换行 */
      html[lang="en"] .pw-feat-item, html[lang="en"] .pw-paid-group-item, html[lang="en"] .pw-paid-group-label { white-space: normal; }
      html[lang="en"] #pw-sheet h2 { letter-spacing: 0.04em; }
    `;
    document.head.appendChild(style);
  }

  async function showPaywall(onGranted) {
    injectStyles();
    if (document.getElementById('pw-overlay')) return;
    _onGrantedCallback = onGranted;
    await fetchRegionalPricing(); // 先拿到访问者所在地区的价格，再渲染弹窗内容
    _selectedPlan = PLANS[0];

    const overlay = document.createElement('div');
    overlay.id = 'pw-overlay';
    overlay.innerHTML = `
      <div id="pw-sheet">
        <button id="pw-close">✕</button>
        <h2>${tr('pw.title','解锁全部功能')}</h2>
        <div class="pw-sub">${tr('pw.sub','订阅会员，开启完整释放之旅')}</div>

        <div class="pw-features">
          <div class="pw-feat-col free">
            <div class="pw-feat-title">${tr('pw.freeTitle','免费')}</div>
            ${FEATURES_FREE.map(f => `<div class="pw-feat-item">· ${L(f)}</div>`).join('')}
          </div>
          <div class="pw-feat-col paid">
            <div class="pw-feat-title">${tr('pw.paidTitle','会员专享')}</div>
            <div class="pw-paid-groups">
              <div class="pw-paid-col">
                ${FEATURES_PAID_LEFT.map(g => `
                  <div class="pw-paid-group">
                    <div class="pw-paid-group-label">${L(g.label)}</div>
                    ${g.items.map(i => `<div class="pw-paid-group-item">${L(i)}</div>`).join('')}
                  </div>`).join('')}
              </div>
              <div class="pw-paid-col">
                ${FEATURES_PAID_RIGHT.map(g => `
                  <div class="pw-paid-group">
                    <div class="pw-paid-group-label">${L(g.label)}</div>
                    ${g.items.map(i => `<div class="pw-paid-group-item">${L(i)}</div>`).join('')}
                  </div>`).join('')}
              </div>
            </div>
          </div>
        </div>

        <div class="pw-plans" id="pw-plans">
          ${PLANS.map(p => `
            <div class="pw-plan ${p.highlight ? 'highlight' : ''} ${p.id === _selectedPlan.id ? 'selected' : ''}" data-plan="${p.id}">
              ${p.badge ? `<div class="pw-plan-badge">${L(p.badge)}</div>` : ''}
              <div class="pw-plan-left">
                <div class="pw-plan-name">${L(p.label)}</div>
                <div class="pw-plan-sub">${L(p.sublabel)}</div>
              </div>
              <div class="pw-plan-right">
                <div class="pw-plan-price">${p.price}</div>
                <div class="pw-plan-period">${L(p.period)}</div>
              </div>
            </div>`).join('')}
        </div>
        <div class="pw-trial-note">${_userCountry === 'CN' ? tr('pw.web.trialCN','信用卡支付享7天免费试用；支付宝/微信支付即时生效，到期后需重新购买') : tr('pw.web.trialPre','7天免费试用，到期后自动续费，') + '<span id="pw-manage-link" style="text-decoration:underline;cursor:pointer;">' + tr('pw.web.cancelAnytime','可随时取消') + '</span>'}</div>
        <button class="pw-btn" id="pw-buy-btn">${tr('pw.buy','立即订阅')}</button>
        <div class="pw-msg" id="pw-msg"></div>
      </div>
    `;
    document.body.appendChild(overlay);
    document.getElementById('pw-close').addEventListener('click', closePaywall);
    overlay.addEventListener('click', function(e) { if (e.target === overlay) closePaywall(); });
    document.getElementById('pw-plans').addEventListener('click', function(e) {
      const card = e.target.closest('.pw-plan');
      if (!card) return;
      _selectedPlan = PLANS.find(p => p.id === card.dataset.plan);
      document.querySelectorAll('.pw-plan').forEach(el => el.classList.remove('selected'));
      card.classList.add('selected');
    });
    document.getElementById('pw-buy-btn').addEventListener('click', handlePurchase);
    const manageLink = document.getElementById('pw-manage-link');
    if (manageLink) manageLink.addEventListener('click', openManageSubscription);

    // 处理 Stripe 跳转回来后的 URL 参数（支付成功/取消提示）
    handleStripeReturnParams();
  }

  function closePaywall() {
    const overlay = document.getElementById('pw-overlay');
    if (overlay) overlay.remove();
  }

  function setMsg(text, type) {
    const el = document.getElementById('pw-msg');
    if (!el) return;
    el.textContent = text;
    el.className = 'pw-msg ' + (type || '');
  }

  function setBtnLoading(loading) {
    const btn = document.getElementById('pw-buy-btn');
    if (!btn) return;
    btn.disabled = loading;
    btn.textContent = loading ? tr('pw.web.redirecting','跳转中...') : tr('pw.buy','立即订阅');
  }

  // ─── 核心变化：购买改为调用 Worker 创建 Stripe Checkout Session，再跳转 ───
  async function handlePurchase() {
    setBtnLoading(true); setMsg('');
    try {
      const token = getToken();
      if (!token) {
        // 未登录，跳回网页版主页登录（与 App 端 requireLogin 逻辑一致）
        const redirect = encodeURIComponent(window.location.href);
        window.location.href = 'web.html?login=1&redirect=' + redirect;
        return;
      }

      const res = await fetch(`${WORKER_URL}/stripe/create-checkout-session`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ plan: _selectedPlan.id }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        throw new Error(data.error || tr('pw.web.orderFailed','创建订单失败'));
      }
      // 跳转到 Stripe 官方付款页面（离开本站，付款完成后会跳回来）
      window.location.href = data.url;
    } catch (err) {
      setMsg('❌ ' + (err && err.message ? err.message : tr('pw.web.unknownError','发生未知错误')), 'error');
      setBtnLoading(false);
    }
  }

  // ─── 处理从 Stripe 跳转回来后的状态（URL 带 ?stripe_success=1 或 ?stripe_cancel=1）───
  function handleStripeReturnParams() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('stripe_success') === '1') {
      setMsg(tr('pw.web.paidConfirming','✓ 支付成功，正在确认订阅状态...'), 'success');
      // Webhook 写入 Supabase 可能有几秒延迟，轮询确认
      pollPremiumStatus();
    } else if (params.get('stripe_cancel') === '1') {
      setMsg(tr('pw.web.payCancelled','已取消支付'), '');
    }
  }

  // 支付成功后轮询确认 is_premium 状态（最多等10秒，每2秒查一次）
  async function pollPremiumStatus(attempt) {
    attempt = attempt || 0;
    // 只认服务器确认过的结果，不认“查询失败时放行”
    const isPremium = (await checkPremium(true)) && _premiumCache === true;
    if (isPremium) {
      setMsg(tr('pw.success','✓ 订阅成功，感谢支持！'), 'success');
      setTimeout(() => {
        closePaywall();
        if (typeof _onGrantedCallback === 'function') _onGrantedCallback();
        // 清除 URL 参数，避免刷新页面重复触发
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      }, 1200);
      return;
    }
    if (attempt < 5) {
      setTimeout(() => pollPremiumStatus(attempt + 1), 2000);
    } else {
      setMsg(tr('pw.web.payProcessing','支付已收到，正在处理中，请稍后刷新页面查看'), '');
    }
  }

  // ─── 登录检查：未登录跳回网页版主页弹登录框 ───────────────────
  async function requireLogin() {
    const token = getToken();
    if (token) return true;
    const redirect = encodeURIComponent(window.location.href);
    window.location.href = 'web.html?login=1&redirect=' + redirect;
    return false;
  }

  // ─── 登录+付费双重检查 ────────────────────────────────
  async function requireLoginAndPremium(onGranted) {
    const loggedIn = await requireLogin();
    if (!loggedIn) return;
    await requirePremium(onGranted);
  }

  // ─── 会员页面守卫：非会员打开付费页面时盖住页面并弹出付费墙 ───
  async function guardPage() {
    const isPremium = await checkPremium();
    if (isPremium) return;
    let cover = document.getElementById('pw-guard-cover');
    if (!cover) {
      cover = document.createElement('div');
      cover.id = 'pw-guard-cover';
      cover.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:linear-gradient(180deg,#AFDCF3 0%,#7FBEE3 50%,#5CA6D6 100%);';
      cover.addEventListener('click', openGuardPaywall);
      document.body.appendChild(cover);
    }
    // F 球留在最上层，用户可以离开这个页面
    const orb = document.getElementById('nav-orb-btn');
    if (orb) orb.style.zIndex = '2147483002';
    function unlock() { const c = document.getElementById('pw-guard-cover'); if (c) c.remove(); }
    async function openGuardPaywall() {
      await showPaywall(unlock);
      const ov = document.getElementById('pw-overlay');
      if (ov) ov.style.zIndex = '2147483001';
    }
    openGuardPaywall();
  }

  // ─── 扣款失败提示横幅 ───────────────────────────────
  // 在需要的页面调用 showPaymentIssueBannerIfNeeded()，会自动查一次状态，
  // 如果存在扣款问题就在页面顶部插入一条可点击的提示条
  function injectBannerStyles() {
    if (document.getElementById('pw-banner-styles')) return;
    const style = document.createElement('style');
    style.id = 'pw-banner-styles';
    style.textContent = `
      #pw-payment-banner {
        position: fixed; top: 0; left: 0; right: 0; z-index: 9998;
        background: linear-gradient(90deg, #e0654a, #d4493a);
        color: #fff; text-align: center;
        padding: 10px 16px;
        font-family: 'Noto Sans SC', sans-serif; font-size: 0.78rem;
        cursor: pointer;
        box-shadow: 0 2px 10px rgba(0,0,0,0.18);
      }
      #pw-payment-banner span { text-decoration: underline; }
    `;
    document.head.appendChild(style);
  }

  async function showPaymentIssueBannerIfNeeded() {
    await checkPremium();
    if (!hasPaymentIssue()) return;
    if (document.getElementById('pw-payment-banner')) return;
    injectBannerStyles();
    const banner = document.createElement('div');
    banner.id = 'pw-payment-banner';
    banner.innerHTML = '⚠️ ' + tr('pw.web.bannerText','您的扣款遇到问题，订阅可能即将失效') + ' — <span>' + tr('pw.web.bannerLink','点击更新支付方式') + '</span>';
    banner.addEventListener('click', openManageSubscription);
    document.body.prepend(banner);
  }

  window.FreedPaywall = {
    checkPremium, requirePremium, showPaywall, closePaywall,
    requireLogin, requireLoginAndPremium,
    hasPaymentIssue, openManageSubscription, showPaymentIssueBannerIfNeeded,
    guardPage, spinOn, spinOff,
  };
  window.checkPremium = checkPremium;
  window.requirePremium = requirePremium;
  window.requireLogin = requireLogin;
  window.requireLoginAndPremium = requireLoginAndPremium;
  window.openManageSubscription = openManageSubscription;

  // 页面加载时，如果 URL 带 Stripe 回跳参数，自动弹出付费墙显示结果
  document.addEventListener('DOMContentLoaded', function() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('stripe_success') === '1' || params.get('stripe_cancel') === '1') {
      showPaywall(null);
    }
  });

})();
