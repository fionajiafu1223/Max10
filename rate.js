// rate.js — App 内评分弹窗（系统自带的 iOS 评分窗口）
// 引入方式：<script src="rate.js"></script>
// 什么时候问：用户用过 App 满 3 天（不同日期）以后，
//   ① 目标掉落时，或 ② 一次释放里放下了第 3 个情绪 / 欲望时。
// 同一台设备 120 天内最多问一次；苹果自己也限制一年最多弹 3 次。
// 网页 / 没装插件时什么都不做。
(function () {
  'use strict';

  var DAYS_KEY = 'freed_use_days';      // 用过 App 的日期（最多记 10 个）
  var ASKED_KEY = 'freed_rate_asked';   // 上次问的时间（毫秒）
  var MIN_DAYS = 3;
  var GAP_MS = 120 * 24 * 60 * 60 * 1000;

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // 记录今天用过
  try {
    var days = JSON.parse(localStorage.getItem(DAYS_KEY) || '[]');
    var t = today();
    if (days.indexOf(t) === -1) {
      days.push(t);
      if (days.length > 10) days = days.slice(-10);
      localStorage.setItem(DAYS_KEY, JSON.stringify(days));
    }
  } catch (_) {}

  function plugin() {
    return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.InAppReview;
  }

  function maybeAsk(delayMs) {
    try {
      var p = plugin();
      if (!p) return;
      var days = JSON.parse(localStorage.getItem(DAYS_KEY) || '[]');
      if (days.length < MIN_DAYS) return;
      var last = parseInt(localStorage.getItem(ASKED_KEY) || '0', 10);
      if (last && Date.now() - last < GAP_MS) return;
      localStorage.setItem(ASKED_KEY, String(Date.now()));
      setTimeout(function () {
        try { p.requestReview(); } catch (_) {}
      }, delayMs == null ? 1500 : delayMs);
    } catch (_) {}
  }

  window.FreedRate = { maybeAsk: maybeAsk };
})();
