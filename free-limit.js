// free-limit.js — 非会员每天免费一次（情绪释放 / 欲望释放 各算各的）
// 引入方式：先引入 paywall.js，再 <script src="free-limit.js" data-tool="emotions"></script>
// 规则：当天第一次打开起 60 分钟内可以随便进出；超过 60 分钟还在页面里可以继续用，
//       离开后当天就不能再打开。按本地时间零点重置。会员不受影响。
// 会员查询失败（未知状态）时按 paywall.js 的策略放行，不误拦付费用户。
(function () {
  'use strict';

  var KEY = 'freed_free_use';          // { emotions: { d:'2026-11-23', t: 首次打开毫秒 }, desire: {...} }
  var WINDOW_MS = 60 * 60 * 1000;

  function tr(key, zh) {
    if (window.I18N) { var s = window.I18N.t(key); if (s && s !== key) return s; }
    return zh;
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function readAll() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function writeAll(o) {
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (_) {}
  }

  // 在付费墙标题下加一行说明
  function addNote(text) {
    var sheet = document.getElementById('pw-sheet');
    if (!sheet || !text || document.getElementById('pw-free-note')) return;
    var p = document.createElement('p');
    p.id = 'pw-free-note';
    p.textContent = text;
    p.style.cssText = 'text-align:center;font-size:0.78rem;color:#ffd98a;margin:-6px 0 12px;line-height:1.5;white-space:pre-line;letter-spacing:0.03em;';
    var sub = sheet.querySelector('.pw-sub');
    if (sub && sub.parentNode) sub.parentNode.insertBefore(p, sub.nextSibling);
    else sheet.insertBefore(p, sheet.firstChild);
  }

  function showPaywallWithNote(note, onGranted) {
    if (!window.FreedPaywall) return;
    // 网页版付费墙是异步显示的，等它出来再加提示
    return Promise.resolve(FreedPaywall.showPaywall(onGranted)).then(function () { addNote(note); });
  }

  // 次数用完：盖住页面 + 付费墙；F 球 / 返回按钮留在最上层，可以离开
  function block() {
    var cover = document.getElementById('free-limit-cover');
    if (!cover) {
      cover = document.createElement('div');
      cover.id = 'free-limit-cover';
      cover.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:linear-gradient(180deg,#AFDCF3 0%,#7FBEE3 50%,#5CA6D6 100%);';
      cover.addEventListener('click', open);
      document.body.appendChild(cover);
    }
    var orb = document.getElementById('nav-orb-btn');
    if (orb) orb.style.zIndex = '2147483002';
    function unlock() { var c = document.getElementById('free-limit-cover'); if (c) c.remove(); }
    function open() {
      // 付费墙出来以后再把它提到遮罩上面（网页版付费墙是异步显示的）
      Promise.resolve(showPaywallWithNote(tr('free.limitReached', '今天的免费次数已用完\n明天再来，或升级会员不限次数'), unlock)).then(function () {
        var ov = document.getElementById('pw-overlay');
        if (ov) ov.style.zIndex = '2147483001';
      });
    }
    open();
  }

  async function check(tool) {
    if (!tool || !window.FreedPaywall) return;
    var isPremium = await FreedPaywall.checkPremium();
    if (isPremium) return;

    var all = readAll();
    var rec = all[tool];
    var now = Date.now();
    var d = today();
    if (!rec || rec.d !== d) {
      all[tool] = { d: d, t: now };       // 今天第一次打开
      writeAll(all);
      return;
    }
    if (now - rec.t < WINDOW_MS) return;  // 60 分钟内随便进出
    block();
  }

  window.FreedFreeLimit = { check: check, showPaywallWithNote: showPaywallWithNote };

  var me = document.currentScript;
  var tool = me && me.getAttribute('data-tool');
  if (tool) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { check(tool); });
    else check(tool);
  }
})();
