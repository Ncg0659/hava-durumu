/* PWA katmanı: servis çalışanı kaydı, "Yeni sürüm hazır" bildirimi, kurulum önerisi (Android) ve
   "Paylaş > Ana Ekrana Ekle" yardımı (iPhone). Hava durumu mantığına dokunmaz. */
'use strict';
(function () {
  var BUILD = '9737e9b8', VERSION = '0.9.2';
  var INSTALL_KEY = 'hd2:pwa-install-no';   // kapatılırsa bir daha sorulmaz
  var IOS_KEY = 'hd2:pwa-ios-no';
  var SHOW_DELAY = 6000;                    // uygulama açıldıktan sonra rahatsız etmemek için bekle

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function put(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sorun değil */ } }
  function $(id) { return document.getElementById(id); }

  var ver = $('ver');
  if (ver) ver.textContent = 'Sürüm ' + (BUILD.indexOf('__') === 0 ? 'geliştirme' : VERSION + ' · ' + BUILD);

  var bar = document.createElement('div');
  bar.id = 'pwaBar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Uygulama bildirimleri');
  document.body.appendChild(bar);

  function pill(id, icon, text, actLabel, onAct, onClose) {
    var old = $(id); if (old) old.parentNode.removeChild(old);
    var d = document.createElement('div');
    d.className = 'pwa-pill'; d.id = id;
    d.innerHTML = (icon ? window.uiIcon(icon, 20) : '') + '<span class="t">' + text + '</span>' +
      (actLabel ? '<button type="button" class="btn" data-act>' + actLabel + '</button>' : '') +
      (onClose ? '<button type="button" class="pwa-x" data-x aria-label="Kapat">' + window.uiIcon('close', 16) + '</button>' : '');
    d.addEventListener('click', function (e) {
      if (e.target.closest('[data-act]')) onAct(d, e.target.closest('[data-act]'));
      else if (e.target.closest('[data-x]')) { remove(d); onClose(); }
    });
    bar.appendChild(d);
    return d;
  }
  function remove(d) { if (d && d.parentNode) d.parentNode.removeChild(d); }

  function standalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }

  // ---------- Servis çalışanı + güncelleme ----------
  var wantReload = false, reloading = false, swReg = null;
  // Yedek yol: yeni sürüm bekleme durumundan çıkamazsa yalnızca uygulama kabuğu önbelleği temizlenir ve sayfa ağdan yenilenir.
  // Kullanıcı verisi (favoriler, ayarlar, kayıtlar) localStorage'da durur; buna dokunulmaz.
  function hardRefresh() {
    if (navigator.onLine === false) { location.reload(); return; }   // çevrimdışıyken önbellek silinmez
    var done = function () { location.reload(); };
    var jobs = [];
    try { if (navigator.serviceWorker.getRegistrations) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); })); } catch (e) { /* önemli değil */ }
    try { if (window.caches) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k.indexOf('hd2-shell-') === 0; }).map(function (k) { return caches.delete(k); })); })); } catch (e) { /* önemli değil */ }
    Promise.all(jobs).then(done, done);
  }
  function showUpdate(worker) {
    if ($('pwaUpdate')) return;
    pill('pwaUpdate', 'refresh', 'Yeni sürüm hazır', 'Güncelle', function (d, b) {
      wantReload = true; b.disabled = true; b.textContent = 'Güncelleniyor…';
      var w = (swReg && swReg.waiting) || worker;   // en güncel bekleyen sürüm
      try { w.postMessage('SKIP_WAITING'); } catch (e) { /* yedek yol devreye girer */ }
      setTimeout(function () { if (!reloading) { reloading = true; hardRefresh(); } }, 3500);   // olay gelmezse: kabuk önbelleğini temizleyip ağdan yenile
    }, function () {});
  }
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!wantReload || reloading) return;      // kullanıcı onaylamadan sayfa yenilenmez
      reloading = true; location.reload();
    });
    // Kayıt, açılış (splash → ana ekran) bittikten sonra yapılır: ilk açılışta ön-önbellek indirmesi veri/çizimle yarışmasın
    var startSw = function () {
      // updateViaCache:'none' → sw.js her zaman sunucudan doğrulanır (HTTP önbelleği yeni sürümü geciktirmez)
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        swReg = reg;
        var watch = function (nw) {
          if (!nw || nw._hdw) return; nw._hdw = true;
          var chk = function () { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate(nw); };
          nw.addEventListener('statechange', chk); chk();
        };
        if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
        watch(reg.installing);   // kayıt döndüğünde kurulum zaten başlamış olabilir ('updatefound' kaçırılmasın)
        reg.addEventListener('updatefound', function () { watch(reg.installing); });
        // Uygulama uzun süre açık kalırsa (ana ekran uygulaması, masaüstü sekmesi) yeni sürüm için ara sıra bak
        var last = Date.now();
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden && navigator.onLine !== false && Date.now() - last > 10 * 60 * 1000) { last = Date.now(); reg.update().catch(function () {}); }
        });
      }).catch(function () { /* çevrimdışı önbellek olmadan da çalışır */ });
    };
    // 0.9.1: çevrimdışıyken kayıt/güncelleme denemesi (sw.js isteği) yapılmaz; bağlantı gelince kaydolur
    var swDone = false;
    var go = function () { if (swDone) return; if (navigator.onLine === false) return; swDone = true; startSw(); };
    var later = function () { setTimeout(go, 1200); };
    window.addEventListener('online', later);
    if (document.readyState === 'complete') later(); else window.addEventListener('load', later, { once: true });
  }

  // ---------- Android / Chrome kurulum önerisi ----------
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    if (get(INSTALL_KEY) || standalone()) return;
    setTimeout(function () {
      if (!deferred || get(INSTALL_KEY) || $('pwaInstall')) return;
      pill('pwaInstall', 'download', 'Uygulamayı yükle', 'Yükle', function (d) {
        remove(d);
        var p = deferred; deferred = null; if (!p) return;
        p.prompt();
        if (p.userChoice) p.userChoice.then(function (c) { if (c && c.outcome !== 'accepted') put(INSTALL_KEY, '1'); });
      }, function () { put(INSTALL_KEY, '1'); });
    }, SHOW_DELAY);
  });
  window.addEventListener('appinstalled', function () { put(INSTALL_KEY, '1'); deferred = null; remove($('pwaInstall')); });

  // ---------- iPhone / iPad Safari: otomatik kurulum istemi yok, kısa yardım ----------
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA/.test(ua);
  if (ios && safari && !standalone() && !get(IOS_KEY)) {
    setTimeout(function () {
      if (get(IOS_KEY) || standalone() || $('pwaIos')) return;
      pill('pwaIos', 'share', 'Ana ekrana ekle: <b>Paylaş</b> › <b>Ana Ekrana Ekle</b>', '', null, function () { put(IOS_KEY, '1'); });
    }, SHOW_DELAY + 2000);
  }
})();
