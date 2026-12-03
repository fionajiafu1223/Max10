// summary-reminder.js — 会员到期前 7 天的「释放旅程总结」提醒
// 适用：已退订的 iOS 用户（RevenueCat CANCELLATION）、支付宝一次性付款用户（Stripe mode=payment）
// 以后 Stripe 卡订阅用户退订（customer.subscription.updated + cancel_at_period_end）也会被识别
// App 内：到期前 7 天排一条本地通知（id 1003），点开进 summary.html
// App 和网站：到期前 7 天内打开页面，弹一张总结卡片（每个到期日只弹一次）
(function () {
  var SUPA_URL = 'https://ryoaxziysgdkjcjiuqti.supabase.co';
  var SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ5b2F4eml5c2dka2pjaml1cXRpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM1MDg2MDAsImV4cCI6MjA4OTA4NDYwMH0.ORG_8Ue8LjYfReMvKo1iQOFNGN7fcTz1_fMs8Gq1Kds';
  var NOTIF_ID = 1003;
  var DAY = 86400000;

  var lang = (window.I18N && window.I18N.lang) || 'zh';
  var TXT = {
    zh: { push: '你的释放旅程总结已经生成，来看看这段时间的收获吧 🌿',
          card: '你的释放旅程总结', sub: '看看这段时间你释放了多少、收获了什么', open: '查看总结', later: '稍后' },
    'zh-TW': { push: '你的釋放旅程總結已經生成，來看看這段時間的收穫吧 🌿',
          card: '你的釋放旅程總結', sub: '看看這段時間你釋放了多少、收穫了什麼', open: '查看總結', later: '稍後' },
    en: { push: 'Your release journey summary is ready — take a look at everything you\'ve gained 🌿',
          card: 'Your release journey summary', sub: 'See how far you\'ve come and everything you\'ve gained', open: 'View summary', later: 'Later' }
  }[lang] || null;
  if (!TXT) return;

  var isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  var LN = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications;

  // 点通知 → 总结页
  if (LN) {
    try {
      LN.addListener('localNotificationActionPerformed', function (ev) {
        if (ev && ev.notification && ev.notification.id === NOTIF_ID) location.href = 'summary.html';
      });
    } catch (_) {}
  }

  function readSession() {
    try {
      var o = JSON.parse(localStorage.getItem('sb-ryoaxziysgdkjcjiuqti-auth-token') || 'null');
      var t = o && o.access_token;
      if (!t) return null;
      var p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (!p.sub || (p.exp && p.exp * 1000 < Date.now())) return null;
      return { id: p.sub, token: t };
    } catch (_) { return null; }
  }

  function get(path, token) {
    return (window.freedFetch || fetch)(SUPA_URL + path, {
      headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + token }
    }).then(function (r) { return r.ok ? r.json() : null; });
  }

  // 会员是否“会在到期时结束”
  function isEnding(ev) {
    if (!ev) return false;
    if (ev.event_type === 'CANCELLATION') return true;
    if (ev.event_type === 'checkout.session.completed' && ev.mode === 'payment') return true;       // 支付宝一次性
    if (ev.event_type === 'customer.subscription.updated' && ev.cape === 'true') return true;         // Stripe 卡订阅已退订（以后）
    return false;
  }

  function showCard(key) {
    if (document.getElementById('freed-summary-card')) return;
    var wrap = document.createElement('div');
    wrap.id = 'freed-summary-card';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:99998;background:rgba(10,40,80,0.28);display:flex;align-items:center;justify-content:center;padding:24px;';
    wrap.innerHTML =
      '<div style="max-width:340px;width:100%;background:rgba(255,255,255,0.95);border-radius:20px;padding:24px 20px;text-align:center;box-shadow:0 10px 36px rgba(0,60,120,0.18);">' +
        '<div style="font-size:1.6rem;">🌿</div>' +
        '<div style="margin-top:8px;font-size:1rem;color:#03508c;letter-spacing:0.06em;">' + TXT.card + '</div>' +
        '<div style="margin-top:8px;font-size:0.8rem;color:#5a7aa0;line-height:1.6;">' + TXT.sub + '</div>' +
        '<button id="fsc-open" style="margin-top:18px;padding:10px 26px;border:none;border-radius:999px;background:linear-gradient(135deg,#4a9fd4,#2a7abf);color:#fff;font-size:0.86rem;cursor:pointer;">' + TXT.open + '</button>' +
        '<div><button id="fsc-later" style="margin-top:10px;background:none;border:none;color:#7a9ab0;font-size:0.76rem;cursor:pointer;">' + TXT.later + '</button></div>' +
      '</div>';
    document.body.appendChild(wrap);
    function done() { try { localStorage.setItem(key, '1'); } catch (_) {} wrap.remove(); }
    document.getElementById('fsc-open').onclick = function () { done(); location.href = 'summary.html'; };
    document.getElementById('fsc-later').onclick = done;
  }

  async function run() {
    var u = readSession();
    if (!u) return;
    var prof = await get('/rest/v1/user_profiles?id=eq.' + u.id + '&select=expires_at', u.token);
    var exp = prof && prof[0] && prof[0].expires_at ? new Date(prof[0].expires_at).getTime() : 0;
    var evs = await get('/rest/v1/subscription_events?user_id=eq.' + u.id +
      '&event_type=in.(INITIAL_PURCHASE,RENEWAL,CANCELLATION,UNCANCELLATION,PRODUCT_CHANGE,checkout.session.completed,invoice.payment_succeeded,customer.subscription.updated)' +
      '&select=event_type,created_at,mode:raw_payload->data->object->>mode,cape:raw_payload->data->object->>cancel_at_period_end' +
      '&order=created_at.desc&limit=1', u.token);
    var ending = exp > Date.now() && isEnding(evs && evs[0]);
    // 测试：网址加 ?summarytest=1 → 当作 7 天后到期的退订用户（通知 1 分钟后到，卡片立刻弹）
    var TEST = /[?&]summarytest=1/.test(location.search);
    if (TEST) { ending = true; exp = Date.now() + 7 * DAY + 60000; }

    // 本地通知：退订状态才排，恢复订阅就取消
    if (LN) {
      try {
        await LN.cancel({ notifications: [{ id: NOTIF_ID }] });
        var at = exp - 7 * DAY;
        if (ending && at > Date.now() + 60000) {
          var perm = await LN.checkPermissions();
          if (perm.display === 'granted') {
            await LN.schedule({ notifications: [{
              id: NOTIF_ID, title: 'Freed', body: TXT.push,
              schedule: { at: new Date(at), allowWhileIdle: true },
              sound: null, smallIcon: 'ic_stat_icon_config_sample', iconColor: '#6BB5E8',
              extra: { type: 'journey-summary' }
            }] });
          }
        }
      } catch (_) {}
    }

    // 到期前 7 天内：弹卡片（每个到期日只弹一次）
    if (ending && (exp - Date.now() <= 7 * DAY || TEST)) {
      var key = 'freed_summary_shown_' + u.id + '_' + exp;
      var shown = null;
      try { shown = localStorage.getItem(key); } catch (_) {}
      if (!shown || TEST) showCard(key);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(run, 1500); });
  else setTimeout(run, 1500);
})();
