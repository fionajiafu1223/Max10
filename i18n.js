/* Freed i18n loader
 * 页面用法：<h2 data-i18n="emotion.title">此刻你在哪种情绪里？</h2>
 * JS 用法：I18N.t('emotion.title')  或带变量 I18N.t('goal.days', {n: 3})
 */
(function () {
  // 对用户开放的语言。繁体翻完后改成 ['zh', 'zh-TW']，英文翻完后再加 'en'
  var ENABLED = ['zh', 'zh-TW', 'en'];
  var DEFAULT = 'zh';
  var STORE_KEY = 'freed_lang';

  var packs = window.I18N_PACKS || {};

  function detect() {
    // 测试用：网址加 ?lang=en 可强制预览，不受 ENABLED 限制
    var q = new URLSearchParams(location.search).get('lang');
    if (q && packs[q]) { sessionStorage.setItem('freed_lang_preview', q); return q; }
    var preview = sessionStorage.getItem('freed_lang_preview');
    if (preview && packs[preview]) return preview;

    var saved = localStorage.getItem(STORE_KEY);
    if (saved && ENABLED.indexOf(saved) > -1) return saved;

    var sys = (navigator.language || '').toLowerCase();
    var guess;
    if (/^zh-(tw|hk|mo)|^zh-hant/.test(sys)) guess = 'zh-TW';
    else if (sys.indexOf('zh') === 0) guess = 'zh';
    else guess = 'en';
    return ENABLED.indexOf(guess) > -1 ? guess : DEFAULT;
  }

  var lang = detect();

  function t(key, vars) {
    var s = (packs[lang] && packs[lang][key]);
    if (s == null) s = packs[DEFAULT] && packs[DEFAULT][key];
    if (s == null) return key;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
    return s;
  }

  function apply(root) {
    root = root || document;
    // 中文是 HTML 里的原文，不需要替换
    if (lang === DEFAULT) return;
    var attrs = [
      ['data-i18n', function (el, v) { el.textContent = v; }],
      ['data-i18n-html', function (el, v) { el.innerHTML = v; }],
      ['data-i18n-placeholder', function (el, v) { el.setAttribute('placeholder', v); }],
      ['data-i18n-title', function (el, v) { el.setAttribute('title', v); }],
      ['data-i18n-aria', function (el, v) { el.setAttribute('aria-label', v); }]
    ];
    attrs.forEach(function (a) {
      root.querySelectorAll('[' + a[0] + ']').forEach(function (el) {
        a[1](el, t(el.getAttribute(a[0])));
      });
    });
  }

  function setLang(l) {
    if (ENABLED.indexOf(l) === -1) return;
    localStorage.setItem(STORE_KEY, l);
    sessionStorage.removeItem('freed_lang_preview');
    location.reload();
  }

  // 2026-12-02：三个专项释放所有语言都开放（回到释放工具）
  var HIDDEN_PAGES = [];

  // ZCOOL XiaoWei 的「回」字字形是坏的（渲染成实心黑块），这里只替换这一个字
  (function () {
    var st = document.createElement('style');
    st.id = 'i18n-hui-fix';
    st.textContent = "@font-face{font-family:'ZCOOL Hui Fix';src:url(data:font/woff;base64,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) format('woff');unicode-range:U+56DE;}";
    (document.head || document.documentElement).appendChild(st);
  })();

  window.I18N = { lang: lang, t: t, apply: apply, setLang: setLang, enabled: ENABLED.slice(), hiddenPages: HIDDEN_PAGES };
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;

  // ── 英文排版：只对 lang="en" 生效 ──
  // 字间距收到接近正常；行高超过 1.5 的压到 1.5（只压不加，单行按钮不受影响）
  var EN_LH = 1.5;
  function enStyle() {
    var st = document.createElement('style');
    st.id = 'i18n-en-style';
    st.textContent = 'html[lang="en"] *, html[lang="en"] *::before, html[lang="en"] *::after { letter-spacing: 0.02em !important; }'
      + ' html[lang="en"] .app-title h1, html[lang="en"] .header h1 { font-size: 15px !important; }'
      + ' html[lang="en"] .app-title p, html[lang="en"] .header p { font-size: 9px !important; }';
    (document.head || document.documentElement).appendChild(st);
  }
  function clampLH(el) {
    if (el.nodeType !== 1 || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
    var cs = getComputedStyle(el);
    var lh = parseFloat(cs.lineHeight), fs = parseFloat(cs.fontSize);
    if (lh && fs && lh / fs > EN_LH + 0.05) el.style.setProperty('line-height', String(EN_LH), 'important');
  }
  function clampAll(root) {
    clampLH(root);
    if (root.querySelectorAll) root.querySelectorAll('*').forEach(clampLH);
  }
  function enLayout() {
    clampAll(document.body);
    var queue = [], pending = false;
    new MutationObserver(function (muts) {
      muts.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) queue.push(n); }); });
      if (!pending && queue.length) {
        pending = true;
        requestAnimationFrame(function () {
          pending = false;
          var q = queue; queue = [];
          q.forEach(function (n) { if (n.isConnected) clampAll(n); });
        });
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (lang === 'en') enStyle();

  function ready() {
    apply();
    if (lang === 'en') enLayout();
    document.dispatchEvent(new Event('i18n:ready'));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready);
  else ready();
})();
