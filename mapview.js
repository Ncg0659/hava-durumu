/* Map v2 — harita + radar + tam ekran katmanlı hava haritası. MapLibre GL JS (BSD-3-Clause, vendor/maplibre/) yüklendikten sonra,
   kullanıcı "Haritayı aç" deyince tembel yüklenir. Kendi kodumuzdur; üçüncü taraf harita kodu kopyalanmadı.
   Altlık: OpenFreeMap (ücretsiz, API anahtarsız vektör karolar; © OpenMapTiles, veri © OpenStreetMap katkıcıları). tile.openstreetmap.org KULLANILMAZ.
   Radar: RainViewer (ücretsiz, 512 px karo, yalnızca GEÇMİŞ 2 saat, Universal Blue; yeniden boyanmaz). Oynat/döngü YOK: zamanı kullanıcı seçer.
   Sıcaklık/Yağış tahmini/Rüzgâr/Bulut/Basınç: Open-Meteo (CC BY 4.0). Görünüm için seyrek bir ızgara TEK toplu istekle alınır ve yumuşak ara
   değerlemeyle sürekli alan olarak çizilir (maplayers.js). Ölçüm ya da yüksek çözünürlüklü model çıktısı değildir; izobar çizilmez. */
'use strict';
(function (global) {
  var ML = global.MapLayers;
  var STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'; // açık, sade; radarın üstünde okunur kalır
  var BASE_ATTR = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
    '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> ' +
    'Veri: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> katkıcıları';
  var RV_ATTR = ' · Radar: <a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>';
  var OM_ATTR = ' · Hava verisi: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0)';
  var RV_JSON = 'https://api.rainviewer.com/public/weather-maps.json';
  var RV_TTL = 5 * 60 * 1000;                 // radar üst verisi: gereğinden sık sorgulanmaz
  var MAP_ZOOM = 9, RADAR_ZOOM = 6, RADAR_MAXZ = 8;
  var TAP_DELAY = 280, MOVE_DEBOUNCE = 450, DRAG_THROTTLE = 140;
  var rvCache = { t: 0, data: null }, rvZoom = null;
  var C = ML ? ML.cacheNew() : null;          // Open-Meteo kayıtları (açıp kapatınca korunur; TTL ile tazelenir)
  var S = null;

  // Karşılaştırma için (yalnızca adres satırı parametresi; arayüzde görünmez): ?rvs=0|1 (RainViewer smooth), ?rvo=40..95 (radar opaklığı %)
  var QS = (function () { try { return new URLSearchParams(location.search); } catch (e) { return { get: function () { return null; } }; } })();
  function rvSmooth() { var v = QS.get('rvs'); return v === '1' ? 1 : v === '0' ? 0 : ML.CFG.radarSmooth; }
  function rvOpacity() { var v = parseFloat(QS.get('rvo')); return isFinite(v) && v >= 30 && v <= 100 ? v / 100 : ML.CFG.radarOpacity; }

  function $(root, sel) { return root.querySelector(sel); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dg(n) { var x = Math.round(n); if (x === 0) x = 0; return (x < 0 ? '−' + (-x) : x) + '°'; }
  function offline() { return typeof navigator !== 'undefined' && navigator.onLine === false; }
  function isField(id) { return !!id && ML.isField(id); }

  function registerSW() {
    try {
      if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
    } catch (e) { /* önbellek olmadan da çalışır */ }
  }

  // =====================================================================
  // ZAMAN ÇİZGİSİ (elle; Play/döngü yok)
  // =====================================================================
  function Timeline(onChange) {
    var el = document.createElement('div');
    el.className = 'tl2';
    el.innerHTML = '<div class="tl2-head"><span class="tl2-badge"></span><span class="tl2-val"><b class="tl2-lbl"></b><i class="tl2-sub"></i></span></div>' +
      '<div class="tl2-track" role="slider" tabindex="0" aria-valuemin="0"><div class="tl2-rail"></div><div class="tl2-fill"></div><div class="tl2-ticks"></div>' +
      '<div class="tl2-thumb"><span class="tl2-bub"></span></div></div><div class="tl2-labels"></div>';
    var track = $(el, '.tl2-track'), ticks = $(el, '.tl2-ticks'), thumb = $(el, '.tl2-thumb'), fill = $(el, '.tl2-fill'), labels = $(el, '.tl2-labels');
    var st = { items: [], idx: 0, drag: false, pid: null };
    function pct(i) { return (ML.xFromIdx(i, st.items.length) * 100).toFixed(2) + '%'; }
    function paint() {
      var it = st.items[st.idx]; if (!it) return;
      thumb.style.left = pct(st.idx); fill.style.width = pct(st.idx);
      var xf = ML.xFromIdx(st.idx, st.items.length); thumb.setAttribute('data-edge', xf < 0.15 ? 'l' : xf > 0.85 ? 'r' : '');
      $(el, '.tl2-lbl').textContent = it.label; $(el, '.tl2-sub').textContent = it.sub || ''; $(el, '.tl2-bub').textContent = it.label;
      track.setAttribute('aria-valuenow', st.idx); track.setAttribute('aria-valuetext', it.label + (it.sub ? ', ' + it.sub : ''));
      var bs = labels.children, i; for (i = 0; i < bs.length; i++) bs[i].classList.toggle('on', +bs[i].dataset.i === st.idx);
    }
    function set(items, idx, badge, kind) {
      st.items = items || []; st.idx = Math.max(0, Math.min(idx || 0, Math.max(0, st.items.length - 1)));
      el.setAttribute('data-kind', kind || '');
      $(el, '.tl2-badge').textContent = badge || ''; track.setAttribute('aria-valuemax', Math.max(0, st.items.length - 1));
      track.setAttribute('aria-label', kind === 'past' ? 'Geçmiş radar zamanı' : 'Tahmin saati');
      var th = '', lb = '', i;
      st.items.forEach(function (it, k) {
        th += '<i class="tk' + (it.major ? ' major' : '') + '" style="left:' + pct(k) + '"></i>';
        if (it.major) lb += '<button type="button" class="tl2-l" data-i="' + k + '" style="left:' + pct(k) + '" tabindex="-1" aria-label="' + esc(it.label + (it.sub ? ', ' + it.sub : '')) + '">' + esc(it.label) + '</button>';
      });
      ticks.innerHTML = th; labels.innerHTML = lb; paint();
    }
    function setIdx(i, final, silent) {
      i = Math.max(0, Math.min(i, st.items.length - 1)); var ch = i !== st.idx; st.idx = i; paint();
      if (!silent && (ch || final)) onChange(i, !!final, ch);
    }
    function xIdx(ev) { var r = track.getBoundingClientRect(); return ML.idxFromX(ev.clientX - r.left, r.width, st.items.length); }
    track.addEventListener('pointerdown', function (ev) {
      if (!st.items.length) return;
      st.drag = true; st.pid = ev.pointerId; el.classList.add('drag');
      try { track.setPointerCapture(ev.pointerId); } catch (e) { /* eski tarayıcı */ }
      ev.preventDefault(); track.focus({ preventScroll: true }); setIdx(xIdx(ev), false);
    });
    track.addEventListener('pointermove', function (ev) { if (st.drag && ev.pointerId === st.pid) setIdx(xIdx(ev), false); });
    function end(ev) {
      if (!st.drag || ev.pointerId !== st.pid) return;
      st.drag = false; el.classList.remove('drag'); try { track.releasePointerCapture(ev.pointerId); } catch (e) { /* bitti */ }
      setIdx(ev.type === 'pointercancel' ? st.idx : xIdx(ev), true);
    }
    track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
    track.addEventListener('keydown', function (ev) {
      var k = ev.key, d = k === 'ArrowLeft' || k === 'ArrowDown' ? -1 : k === 'ArrowRight' || k === 'ArrowUp' ? 1 : k === 'PageDown' ? -3 : k === 'PageUp' ? 3 : 0;
      if (k === 'Home') setIdx(0, true); else if (k === 'End') setIdx(st.items.length - 1, true); else if (d) setIdx(st.idx + d, true); else return;
      ev.preventDefault(); ev.stopPropagation();
    });
    labels.addEventListener('click', function (ev) { var b = ev.target.closest && ev.target.closest('.tl2-l'); if (b) setIdx(+b.dataset.i, true); });
    return { el: el, set: set, setIdx: setIdx, idx: function () { return st.idx; }, items: function () { return st.items; } };
  }

  // =====================================================================
  // RADAR VERİSİ
  // =====================================================================
  function fetchFrames() {
    if (rvCache.data && (Date.now() - rvCache.t < RV_TTL || offline())) return Promise.resolve(rvCache.data);   // çevrimdışı: eldeki kareler
    if (offline()) return Promise.reject(new Error('çevrimdışı'));
    return fetch(RV_JSON).then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); }).then(function (j) {
      var past = j && j.radar && j.radar.past, host = j && j.host;
      if (typeof host !== 'string' || host.indexOf('https://') !== 0) throw new Error('radar verisi yok');
      var frames = ML.radarFrames(past);
      if (!frames.length) throw new Error('radar verisi yok');
      rvCache = { t: Date.now(), data: { host: host, frames: frames } };
      return rvCache.data;
    }).catch(function (e) { if (rvCache.data) return rvCache.data; throw e; });
  }
  // 512 px karolarda 7. seviye çalışıyor mu? Bir kez yoklanır (başarısızsa kesin bilinen 6 kullanılır). Aşırı büyütme (overzoom) bulanıklığın ana nedenidir.
  function probeZoom(data, ctx) {
    if (rvZoom) return Promise.resolve(rvZoom);
    if (offline()) return Promise.resolve(ML.CFG.radarMaxZoomFallback);
    var z = ML.CFG.radarMaxZoomWanted, n = Math.pow(2, z), x = Math.floor((ctx.city.lon + 180) / 360 * n);
    var lr = ctx.city.lat * Math.PI / 180, y = Math.floor((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n);
    var url = data.host + data.frames[data.frames.length - 1].path + '/512/' + z + '/' + x + '/' + y + '/2/' + rvSmooth() + '_1.png';
    var ctl = new AbortController(), to = setTimeout(function () { ctl.abort(); }, 3500);
    return fetch(url, { signal: ctl.signal }).then(function (r) {
      clearTimeout(to);
      rvZoom = r.ok && /image/.test(r.headers.get('content-type') || '') ? z : ML.CFG.radarMaxZoomFallback; return rvZoom;
    }).catch(function () { clearTimeout(to); return ML.CFG.radarMaxZoomFallback; });   // ağ hatası: kalıcı karar verilmez, bu oturumda 6
  }

  // =====================================================================
  // KURULUM
  // =====================================================================
  var FS_LAYER_BTNS = function () {
    return ML.LAYERS.map(function (l) {
      return '<button type="button" class="fs-chip" data-ly="' + l.id + '" aria-pressed="false" aria-label="' + esc(l.aria) + '">' + esc(l.label) + '</button>';
    }).join('');
  };
  var ICON_PLUS = '<svg class="ui" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  var ICON_MINUS = '<svg class="ui" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
  function fsHtml() {
    return '<div class="fs-top fso" id="fsTop"><div class="fs-row">' +
        '<button type="button" class="fs-btn" id="fsClose" aria-label="Tam ekran haritayı kapat">' + global.uiIcon('close', 20) + '</button>' +
        '<div class="fs-ttl"><b id="fsTitle"></b><span id="fsSub"></span></div>' +
        '<span class="fs-off" id="fsOff" role="status" hidden>Çevrimdışı</span></div>' +
      '<p class="fs-note" id="fsNote" role="status"></p></div>' +
      '<div class="fs-side fso" id="fsSide">' +
        '<button type="button" class="fs-btn sm" id="fsZin" aria-label="Yakınlaştır">' + ICON_PLUS + '</button>' +
        '<button type="button" class="fs-btn sm" id="fsZout" aria-label="Uzaklaştır">' + ICON_MINUS + '</button>' +
        '<button type="button" class="fs-btn sm" id="fsCity" aria-label="Seçili şehre dön">' + global.uiIcon('pin', 18) + '</button>' +
        '<button type="button" class="fs-btn sm" id="fsLoc" aria-label="Mevcut konuma dön">' + global.uiIcon('locate', 18) + '</button></div>' +
      '<div class="fs-bottom fso" id="fsBottom">' +
        '<div class="fs-card" id="fsCard" role="region" aria-label="Seçilen nokta hava bilgisi" aria-live="polite" hidden></div>' +
        '<div class="fs-legend" id="fsLegend" hidden></div>' +
        '<div class="fs-time" id="fsTime" hidden></div>' +
        '<div class="fs-layers" id="fsLayers" role="group" aria-label="Harita katmanları">' + FS_LAYER_BTNS() + '</div></div>';
  }

  function open(box, ctx, onClose) {
    destroy();
    box.innerHTML =
      '<div class="seg" role="tablist" aria-label="Harita türü"><button type="button" role="tab" id="tabMap" aria-selected="true" data-m="map">Harita</button>' +
      '<button type="button" role="tab" id="tabRadar" aria-selected="false" data-m="radar">Yağış Radarı</button></div>' +
      '<div class="mapwrap"><div class="mapcanvas" id="glmap"></div><div class="mapattr" id="mAttr"></div>' +
      '<button type="button" class="mx-expand" id="mExpand" aria-label="Haritayı tam ekran aç" title="Tam ekran">' + global.uiIcon('expand', 18) + '</button></div>' +
      '<div class="map-bar"><div><div class="map-title" id="mTitle"></div><div class="map-sub" id="mSub"></div></div>' +
      '<button type="button" class="map-x" id="mClose">Haritayı kapat</button></div>' +
      '<div id="radarUI" hidden><div id="tlHome"></div><div class="rv-legend" id="rvLegend"><span>Hafif</span><i></i><span>Yoğun</span></div></div>' +
      '<p class="map-msg" id="mMsg" role="status" hidden></p>' +
      '<p class="map-tip">Büyütmek için haritaya dokun. Haritayı iki parmakla kaydır ve yakınlaştır; sayfa kaydırması bozulmasın diye tek parmak sayfayı kaydırır.</p>' +
      fsHtml();

    var map;
    try {
      map = new maplibregl.Map({
        container: $(box, '#glmap'), style: STYLE_URL, center: [ctx.city.lon, ctx.city.lat], zoom: MAP_ZOOM, minZoom: 2, maxZoom: 17,
        attributionControl: false, cooperativeGestures: true, dragRotate: false, pitchWithRotate: false, fadeDuration: 150,
        locale: {
          'CooperativeGesturesHandler.WindowsHelpText': 'Haritayı yakınlaştırmak için Ctrl + kaydırma kullan',
          'CooperativeGesturesHandler.MacHelpText': 'Haritayı yakınlaştırmak için ⌘ + kaydırma kullan',
          'CooperativeGesturesHandler.MobileHelpText': 'Haritayı iki parmakla kaydır'
        }
      });
    } catch (e) { box.textContent = ''; throw e; }   // WebGL yoksa: app.js hata mesajı gösterir
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');

    var el = document.createElement('div');
    el.className = 'wm';
    el.innerHTML = pinHtml(ctx);
    var marker = new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -6] }).setLngLat([ctx.city.lon, ctx.city.lat]).addTo(map);

    S = { box: box, map: map, marker: marker, ctx: ctx, onClose: onClose,
          layer: null, fs: false, loaded: false, dead: false, styleErr: false, favSig: JSON.stringify((ctx.favs || []).map(function (f) { return [f.id, f.lat, f.lon]; })),
          // radar
          rv: null, ri: -1, rvCur: -1, rvWant: -1, rvTimer: 0, rvPoll: 0, rvZ: 0, rvErrs: 0, rvTok: 0, rvBusy: false, rvFail: false,
          // alan katmanları
          hi: 0, T0: ML.hourStart(Date.now()), lat: null, fetch: null, moveTimer: 0, drawRaf: 0, drawTimer: 0, fErr: '', fldKey: '', fldStale: false,
          // işaretler / nokta kartı / konum
          user: null, pm: {}, sel: null, tapTimer: 0, tapCtl: null, tapTok: 0, tapMarker: null, opener: null, hist: false, ro: null, lay: 0, hasWinResize: false,
          msgTimer: 0, tl: null, onMapClick: null };
    S.tl = Timeline(onTime);
    map.on('load', function () { if (S && S.map === map) { S.loaded = true; if (S.styleErr) { S.styleErr = false; if (!S.layer) say(''); } } });
    map.on('error', function (e) {
      if (!S || S.map !== map) return;
      var id = e && e.sourceId;
      if (id && /^rv\d+$/.test(id)) { rvTileError(); return; }          // tek bir radar karosunun hatası haritayı bozmaz
      if (!S.loaded) { S.styleErr = true; say(offline() ? 'Çevrimdışı: harita karoları alınamıyor.' : 'Harita yüklenemedi. İnternet bağlantını kontrol et.'); }
    });
    map.on('sourcedata', function (e) { if (S && S.map === map && e && e.sourceId && /^rv\d+$/.test(e.sourceId) && e.isSourceLoaded) S.rvErrs = 0; });
    S.onMapClick = function (e) { if (!S || S.map !== map) return; if (!S.fs) enterFS(null); else onMapTap(e.lngLat); };
    map.on('click', S.onMapClick);
    map.on('dblclick', cancelTap); map.on('movestart', onMoveStart); map.on('zoomstart', cancelTap); map.on('moveend', onMoveEnd);
    box.addEventListener('click', onClick);
    box.addEventListener('keydown', onKey);
    setTitle(); setAttr();
    registerSW();
    setTimeout(function () { if (S && !S.dead) map.resize(); }, 60);
  }

  function pinHtml(ctx) {
    return '<div class="wm-pin" role="img" aria-label="' + esc(ctx.city.name + ', ' + dg(ctx.temp) + ', ' + ctx.text) + '">' +
      global.weatherIcon(ctx.kind, ctx.isDay, 26, false) + (ctx.city.dist ? '<span class="wm-n">' + esc(ctx.city.name) + '</span>' : '') + '<span>' + dg(ctx.temp) + '</span></div>';
  }

  function setTitle() {
    var t = $(S.box, '#mTitle'), s = $(S.box, '#mSub');
    if (S.layer === 'radar') { t.textContent = 'Geçmiş 2 Saat Yağış Radarı'; s.textContent = 'Geçmiş gözlem; gelecek tahmini değildir · 10 dakikalık kareler'; }
    else { t.textContent = S.ctx.city.name; s.textContent = 'Şu an ' + dg(S.ctx.temp) + ' · ' + S.ctx.text; }
    if (S.fs) setFsTitle();
  }
  function setAttr() {
    var l = S.layer && ML.layer(S.layer);
    $(S.box, '#mAttr').innerHTML = BASE_ATTR + (S.layer === 'radar' ? RV_ATTR : '') + (l && l.kind === 'field' && S.fs ? OM_ATTR : '');
  }
  function say(text) { var m = $(S.box, '#mMsg'); m.textContent = text || ''; m.hidden = !text || S.fs; if (S.fs) { if (text) note(text); else renderNote(); } }
  function whenStyle(fn) { if (S.loaded) fn(); else S.map.once('load', function () { if (S) fn(); }); }   // 'load' bir kez gelir; sonrasında kaynak eklemek güvenli

  function onClick(e) {
    if (!S) return;
    var t = e.target;
    var tab = t.closest('[data-m]');
    if (tab) { setLayer(tab.dataset.m === 'radar' ? 'radar' : null); return; }
    if (t.closest('#mClose')) { var cb = S && S.onClose; destroy(); if (cb) cb(); return; }
    if (t.closest('#mExpand')) { enterFS(t.closest('#mExpand')); return; }
    if (t.closest('[data-act="rvretry"]')) { S.rvFail = false; activateRadar(true); return; }
    if (!S.fs) return;
    var ly = t.closest('[data-ly]'); if (ly) { setLayer(S.layer === ly.dataset.ly ? null : ly.dataset.ly); return; }
    if (t.closest('#fsClose')) { closeFS(); return; }
    if (t.closest('#fsZin')) { S.map.zoomIn({ duration: 200 }); return; }
    if (t.closest('#fsZout')) { S.map.zoomOut({ duration: 200 }); return; }
    if (t.closest('#fsCity')) { S.map.easeTo({ center: [S.ctx.city.lon, S.ctx.city.lat], duration: 350 }); return; }
    if (t.closest('#fsLoc')) { locate(); return; }
    if (t.closest('.fc-x')) { closeCard(); return; }
    if (t.closest('[data-act="retry"]')) { S.fErr = ''; ensureField(true); return; }
    if (t.closest('[data-act="cretry"]')) { if (S.sel) showPoint(S.sel, true); return; }
  }

  // =====================================================================
  // KATMAN YÖNETİMİ
  // =====================================================================
  // Tek seferde yalnızca bir ana hava katmanı (null = yalnızca altlık harita). Önceki katmanın kaynak/katmanları temizlenir.
  function setLayer(id) {
    if (!S) return;
    if (id && !S.fs && id !== 'radar') return;                 // küçük haritada yalnızca radar
    if (id === S.layer) return;
    var prev = S.layer;
    leaveLayer(prev);
    S.layer = id; S.fErr = '';
    var tabs = S.box.querySelectorAll('[data-m]'), i;
    for (i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', (tabs[i].dataset.m === 'radar') === (id === 'radar') ? 'true' : 'false');
    say(''); setTitle(); setAttr(); syncLayerUI();
    if (id === 'radar') activateRadar(); else if (isField(id)) activateField();
    else { S.map.setMaxZoom(17); mountTimeline(); renderLegend(); paintPins(); }
    if (S.sel) renderCard();
  }
  function leaveLayer(prev) {
    if (!prev) return;
    cancelTimers();
    if (prev === 'radar') { rvClear(); S.map.setMaxZoom(17); S.rvTok++; S.rvBusy = false; }
    if (isField(prev)) { abortField(); removeField(); }
  }
  function cancelTimers() { clearTimeout(S.rvTimer); clearTimeout(S.rvPoll); clearTimeout(S.moveTimer); clearTimeout(S.drawTimer); if (S.drawRaf) { cancelAnimationFrame(S.drawRaf); S.drawRaf = 0; } S.rvTimer = S.rvPoll = S.moveTimer = S.drawTimer = 0; }

  function syncLayerUI() {
    var box = S.box, chips = box.querySelectorAll('.fs-chip'), i;
    for (i = 0; i < chips.length; i++) chips[i].setAttribute('aria-pressed', chips[i].dataset.ly === S.layer ? 'true' : 'false');
    box.setAttribute('data-pl', isField(S.layer) ? '1' : '0'); box.setAttribute('data-layer', S.layer || '');
    var ru = $(box, '#radarUI'); ru.hidden = !(S.layer === 'radar' && !S.fs);
    mountTimeline(); renderLegend(); renderNote(); setFsTitle();
  }
  // Zaman çizgisi tek örnek: tam ekranda alt yığına, küçük haritada radar paneline taşınır
  function mountTimeline() {
    var host = S.fs ? $(S.box, '#fsTime') : $(S.box, '#tlHome'), has = S.layer === 'radar' || isField(S.layer);
    if (S.tl.el.parentNode !== host) host.appendChild(S.tl.el);
    var slot = $(S.box, '#fsTime'); slot.hidden = !(S.fs && has);
  }
  function setTimeline() {
    if (S.layer === 'radar') {
      if (!S.rv) return;
      S.tl.set(ML.radarItems(S.rv.frames, S.ctx.offset), S.ri, 'Geçmiş radar', 'past');
    } else if (isField(S.layer)) {
      S.tl.set(ML.forecastItems(S.T0, S.ctx.offset, ML.CFG.hours), S.hi, 'Tahmin · Open-Meteo', 'future');
    }
  }
  function onTime(idx, final) {
    if (!S) return;
    if (S.layer === 'radar') { S.ri = idx; scheduleRadar(final); }
    else if (isField(S.layer)) { S.hi = idx; scheduleDraw(final); }
    setFsTitle(); if (S.sel) renderCard();
  }

  // ---------- Radar ----------
  function activateRadar(force) {
    var my = S, tok = ++S.rvTok;
    S.map.setMaxZoom(RADAR_MAXZ);
    if (S.map.getZoom() > RADAR_MAXZ) S.map.jumpTo({ zoom: RADAR_MAXZ });
    if (!S.fs && !force) S.map.jumpTo({ center: [S.ctx.city.lon, S.ctx.city.lat], zoom: RADAR_ZOOM });
    say('Radar kareleri alınıyor…'); S.rvFail = false;
    fetchFrames().then(function (data) {
      if (S !== my || S.layer !== 'radar' || tok !== S.rvTok) return;
      if (S.rv !== data) { rvClear(); data.frames.forEach(function (f) { f.added = false; f.hid = false; }); }   // yeni kare listesi / yeni harita: eski bayraklar ve kaynaklar çakışmasın
      S.rv = data;
      var n = data.frames.length; if (S.ri < 0 || S.ri >= n) S.ri = n - 1;
      setTimeline(); mountTimeline(); renderLegend();
      return probeZoom(data, S.ctx).then(function (z) {
        if (S !== my || S.layer !== 'radar' || tok !== S.rvTok) return;
        S.rvZ = z; say('');
        whenStyle(function () {
          if (S !== my || S.layer !== 'radar' || tok !== S.rvTok) return;
          rvShow(S.ri);
          var age = Math.round((Date.now() / 1000 - data.frames[n - 1].time) / 60);
          say(offline() ? 'Çevrimdışı: son alınan radar kareleri; görüntü güncel olmayabilir.' : age > 30 ? 'Son radar karesi yaklaşık ' + age + ' dakika önce; güncelleme gecikmiş olabilir.' : '');
        });
      });
    }).catch(function () {
      if (S !== my || S.layer !== 'radar' || tok !== S.rvTok) return;
      S.rvFail = true; renderNote();
      var mm = $(S.box, '#mMsg');
      if (!S.fs) { mm.hidden = false; mm.innerHTML = offline() ? 'Çevrimdışı: radar kareleri alınamıyor.' : 'Radar verisi şu anda alınamıyor. <button type="button" class="map-x" data-act="rvretry">Tekrar dene</button>'; }
    });
  }
  function rvTileError() {
    if (!S || S.layer !== 'radar') return;
    S.rvErrs++;
    if (S.rvErrs >= 4 && !S.rvFail) { S.rvFail = true; renderNote(); if (!S.fs) say(offline() ? 'Çevrimdışı: radar görüntüleri alınamıyor.' : 'Radar görüntüleri şu anda alınamıyor.'); }
  }
  // Harita stili (OpenFreeMap) henüz yüklenmediyse ya da hiç yüklenemediyse (çevrimdışı/engel) katman ekleme hata fırlatmasın; stil gelince yeniden denenir.
  function styleOk(map) { try { return !!map.getStyle() && map.isStyleLoaded(); } catch (e) { return false; } }
  function afterStyle(map, fn) { if (S.styleWait) return; S.styleWait = 1; map.once('load', function () { if (S) S.styleWait = 0; try { fn(); } catch (e) { /* sessiz */ } }); }
  function rvAdd(i) {
    var f = S.rv.frames[i], map = S.map;
    if (!styleOk(map)) { afterStyle(map, function () { if (S && S.map === map && S.rv) rvAdd(i); }); return; }
    if (f.added) { if (f.hid && map.getLayer(f.id)) { map.setLayoutProperty(f.id, 'visibility', 'visible'); f.hid = false; } return; }
    if (map.getSource(f.id)) { f.added = true; return; }
    var before;
    ((map.getStyle() || {}).layers || []).some(function (l) { if (l.type === 'symbol') { before = l.id; return true; } });   // etiketler radarın üstünde kalsın
    // 512 px karo (4× az istek), yeniden örnekleme 'linear': piksel bloklaşması yok; smooth=0: sunucu tarafı ek bulanıklaştırma yok
    map.addSource(f.id, { type: 'raster', tiles: [S.rv.host + f.path + '/512/{z}/{x}/{y}/2/' + rvSmooth() + '_1.png'], tileSize: 512, maxzoom: S.rvZ || ML.CFG.radarMaxZoomFallback });
    map.addLayer({ id: f.id, type: 'raster', source: f.id, paint: { 'raster-opacity': 0, 'raster-fade-duration': 0, 'raster-resampling': 'linear', 'raster-contrast': 0.12, 'raster-saturation': 0.18 } }, before);
    f.added = true;
  }
  function rvHide(i) {
    var f = S.rv && S.rv.frames[i]; if (!f || !f.added || !S.map.getLayer(f.id)) return;
    try { S.map.setPaintProperty(f.id, 'raster-opacity', 0); S.map.setLayoutProperty(f.id, 'visibility', 'none'); f.hid = true; } catch (e) { /* stil yenilenmiş olabilir */ }
  }
  function rvClear() {
    if (!S.rv) return;
    S.rv.frames.forEach(function (f) {
      if (f.added) { try { if (S.map.getLayer(f.id)) S.map.removeLayer(f.id); if (S.map.getSource(f.id)) S.map.removeSource(f.id); } catch (e) { /* stil yeniden yüklenmiş olabilir */ } f.added = false; f.hid = false; }
    });
    S.rvCur = -1; S.rvWant = -1; S.rvErrs = 0;
  }
  // Sürüklerken harita en çok ~7 kare/sn güncellenir (ücretsiz katman: dakikada 100 istek); bırakınca/dokunmada hemen
  function scheduleRadar(final) {
    clearTimeout(S.rvTimer);
    if (final) { rvShow(S.ri); return; }
    var my = S; S.rvTimer = setTimeout(function () { if (S === my && S.layer === 'radar') rvShow(S.ri); }, DRAG_THROTTLE);
  }
  function rvShow(i) {
    if (!S.rv || i < 0 || i >= S.rv.frames.length) return;
    if (!S.loaded) { whenStyle(function () { if (S && S.layer === 'radar') rvShow(S.ri); }); return; }
    S.rvWant = i; rvAdd(i); rvSwap(i, 0);
  }
  // Yeni karenin karoları gelene kadar eski kare görünür kalır (titreme/boş harita yok); en çok ~2,5 sn beklenir
  function rvSwap(i, n) {
    clearTimeout(S.rvPoll);
    if (!S || S.rvWant !== i || S.layer !== 'radar' || !S.rv) return;
    if (S.rvCur === i) return;
    var f = S.rv.frames[i], ready = offline() || n >= 25 || (S.map.getSource(f.id) && S.map.isSourceLoaded(f.id));
    if (!ready) { var my = S; S.rvPoll = setTimeout(function () { if (S === my) rvSwap(i, n + 1); }, 100); return; }
    if (S.rvCur >= 0 && S.rvCur !== i) rvHide(S.rvCur);
    if (S.map.getLayer(f.id)) S.map.setPaintProperty(f.id, 'raster-opacity', rvOpacity());
    S.rvCur = i;
  }

  // ---------- Alan katmanları (sıcaklık / yağış tahmini / rüzgâr / bulut / basınç) ----------
  function activateField() {
    S.T0 = ML.hourStart(Date.now());
    S.map.setMaxZoom(17); S.fldKey = '';
    setTimeline(); mountTimeline(); renderLegend();
    ensureField(false);
  }
  function viewBounds() { var b = S.map.getBounds(); return { south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() }; }
  function pinPoints() {
    var out = [], seen = {};
    function add(role, name, lat, lon) { if (typeof lat !== 'number' || typeof lon !== 'number') return; var k = ML.keyOf(lat, lon); if (seen[k]) { if (role === 'fav') seen[k].fav = true; return; } seen[k] = { key: k, role: role, name: name || '', lat: lat, lon: lon, fav: role === 'fav' }; out.push(seen[k]); }
    add('city', S.ctx.city.name, S.ctx.city.lat, S.ctx.city.lon);
    (S.ctx.favs || []).forEach(function (f) { if (f) add('fav', f.name, f.lat, f.lon); });
    if (S.user) add('user', 'Konumum', S.user.lat, S.user.lon);
    return out;
  }
  function wantPoints() {
    var seen = {}, out = [];
    S.lat.nodes.forEach(function (n) { seen[n.key] = 1; out.push({ key: n.key, lat: n.lat, lon: n.lon }); });
    pinPoints().forEach(function (p) { if (!seen[p.key] && out.length < ML.CFG.maxPoints) { seen[p.key] = 1; out.push({ key: p.key, lat: p.lat, lon: p.lon }); } });
    return out;
  }
  function abortField() { if (S.fetch) { try { S.fetch.ctl.abort(); } catch (e) { /* bitti */ } S.fetch = null; } }
  // Eksik düğümler için TEK toplu istek. Zaten yolda olan aynı düğümler için yenisi atılmaz; farklıysa öncekini iptal edip birleşiğini ister.
  function ensureField(force) {
    if (!S || !isField(S.layer)) return;
    S.lat = ML.latticeFor(viewBounds(), ML.CFG.maxNodes);
    if (!S.lat) return;
    var want = wantPoints(), miss = ML.missing(C, want, Date.now());
    S.fldStale = offline() && miss.length > 0;
    if (!miss.length || offline()) { renderNote(); drawField(); return; }
    var fl = S.fetch;
    if (fl && miss.every(function (p) { return fl.keys[p.key]; })) return;
    if (fl) { try { fl.ctl.abort(); } catch (e) { /* bitti */ } }
    var ctl = new AbortController(), keys = {};
    miss.forEach(function (p) { keys[p.key] = 1; });
    var my = S, layerAt = S.layer, job = S.fetch = { ctl: ctl, keys: keys };
    S.fErr = '';
    fetch(ML.wxUrl(miss), { signal: ctl.signal })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        if (S !== my || my.dead || my.fetch !== job) return;
        my.fetch = null;
        var got = ML.parseBundle(j, miss, Date.now()), any = false, k;
        for (k in got) { ML.cachePut(C, k, got[k]); any = true; }
        if (!any) my.fErr = ML.layer(layerAt).label + ' verisi şu anda alınamıyor.';
        renderNote(); if (isField(my.layer)) { ensureViewFresh(); drawField(); } paintPins(); if (my.sel) renderCard();
      })
      .catch(function (e) {
        if (S !== my || my.dead || my.fetch !== job) return;
        my.fetch = null;
        if (e && e.name === 'AbortError') return;
        my.fErr = offline() ? '' : ML.layer(layerAt).label + ' verisi şu anda alınamıyor.';
        renderNote(); paintPins();
      });
    renderNote(); paintPins();
  }
  // İstek sürerken kullanıcı başka yere kaydırdıysa yeni görünümün eksikleri için yeniden dene (sonsuz döngü yok: yalnızca eksik varsa)
  function ensureViewFresh() {
    var l2 = ML.latticeFor(viewBounds(), ML.CFG.maxNodes);
    if (l2 && S.lat && (l2.step !== S.lat.step || l2.nodes[0].key !== S.lat.nodes[0].key || l2.nodes.length !== S.lat.nodes.length)) { clearTimeout(S.moveTimer); var my = S; S.moveTimer = setTimeout(function () { if (S === my) ensureField(); }, 80); }
  }
  function onMoveStart() { cancelTap(); if (S) clearTimeout(S.moveTimer); }
  function onMoveEnd() {
    if (!S || !S.fs || !isField(S.layer)) return;
    clearTimeout(S.moveTimer); var my = S;
    S.moveTimer = setTimeout(function () { if (S === my) ensureField(); }, MOVE_DEBOUNCE);   // bırakıldıktan sonra yükle; sürüklerken API yok
  }
  function scheduleDraw(final) {
    if (final) { if (S.drawRaf) { cancelAnimationFrame(S.drawRaf); S.drawRaf = 0; } drawField(); return; }
    if (S.drawRaf) return;
    var my = S; S.drawRaf = requestAnimationFrame(function () { if (S === my) { S.drawRaf = 0; drawField(); } });
  }
  var cv = null;
  function drawField() {
    if (!S || !S.fs || !isField(S.layer) || !S.lat) return;
    if (!styleOk(S.map)) { var mp = S.map; afterStyle(mp, function () { if (S && S.map === mp) drawField(); }); return; }
    var l = ML.layer(S.layer), T = S.T0 + S.hi * 3600000, G = ML.gridValues(S.lat, C, l.field, T);
    if (!G) { removeFieldVisual(); renderNote(); renderLegend(); paintPins(); return; }
    var im = ML.render(S.layer, S.lat, G, 192);
    if (!cv) cv = document.createElement('canvas');
    cv.width = im.w; cv.height = im.h;
    var ctx2 = cv.getContext('2d'); ctx2.putImageData(new ImageData(im.data, im.w, im.h), 0, 0);
    var url = cv.toDataURL('image/png'), map = S.map, src = map.getSource('fld');
    S.fldStale = offline() && ML.missing(C, wantPoints(), Date.now()).length > 0;
    if (src) { src.updateImage({ url: url, coordinates: im.coordinates }); }
    else {
      var before; ((map.getStyle() || {}).layers || []).some(function (x) { if (x.type === 'symbol') { before = x.id; return true; } });
      map.addSource('fld', { type: 'image', url: url, coordinates: im.coordinates });
      map.addLayer({ id: 'fld-l', type: 'raster', source: 'fld', paint: { 'raster-opacity': 1, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, before);
    }
    map.setPaintProperty('fld-l', 'raster-opacity', S.fldStale ? 0.55 : 1);
    if (S.layer === 'wind') drawArrows(T); else removeArrows();
    paintPins(); renderNote(); renderLegend(); setFsTitle();
  }
  function arrowImage() {
    var c = document.createElement('canvas'); c.width = c.height = 64; var x = c.getContext('2d');
    x.lineJoin = 'round'; x.lineCap = 'round';
    x.beginPath(); x.moveTo(32, 6); x.lineTo(46, 30); x.lineTo(36, 30); x.lineTo(36, 58); x.lineTo(28, 58); x.lineTo(28, 30); x.lineTo(18, 30); x.closePath();
    x.fillStyle = '#0b1a2e'; x.strokeStyle = 'rgba(255,255,255,.95)'; x.lineWidth = 4; x.stroke(); x.fill();
    return x.getImageData(0, 0, 64, 64);
  }
  function drawArrows(T) {
    if (!styleOk(S.map)) { var mq = S.map; afterStyle(mq, function () { if (S && S.map === mq && isField(S.layer)) drawArrows(T); }); return; }
    var map = S.map, cv = map.getCanvas(), w = cv.clientWidth, h = cv.clientHeight, gap = w < 420 ? 62 : 78, pts = [], r = 0, x, y;
    for (y = gap * 0.5; y < h; y += gap * 0.9, r++) for (x = gap * 0.5 + (r % 2 ? gap * 0.5 : 0); x < w; x += gap) { var ll = map.unproject([x, y]); pts.push({ lat: ll.lat, lon: ll.lng }); }
    if (pts.length > 90) pts.length = 90;
    var arr = ML.windArrowsAt(S.lat, C, T, pts);
    var fc = { type: 'FeatureCollection', features: arr.map(function (a) { return { type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] }, properties: { rot: a.rot, speed: a.speed } }; }) };
    if (!map.hasImage('wind-arrow')) map.addImage('wind-arrow', arrowImage(), { pixelRatio: 2 });
    var src = map.getSource('wnd');
    if (src) { src.setData(fc); return; }
    var before; ((map.getStyle() || {}).layers || []).some(function (x) { if (x.type === 'symbol' && x.id !== 'wnd-l') { before = x.id; return true; } });
    map.addSource('wnd', { type: 'geojson', data: fc });
    map.addLayer({ id: 'wnd-l', type: 'symbol', source: 'wnd', layout: {
      'icon-image': 'wind-arrow', 'icon-rotate': ['get', 'rot'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['get', 'speed'], 0, 0.42, 20, 0.58, 50, 0.8, 90, 1.05] }, paint: { 'icon-opacity': 0.92 } }, before);
  }
  function removeArrows() { var m = S.map; try { if (m.getLayer('wnd-l')) m.removeLayer('wnd-l'); if (m.getSource('wnd')) m.removeSource('wnd'); } catch (e) { /* stil yenilenmiş olabilir */ } }
  function removeFieldVisual() { var m = S.map; try { if (m.getLayer('fld-l')) m.removeLayer('fld-l'); if (m.getSource('fld')) m.removeSource('fld'); } catch (e) { /* stil yenilenmiş olabilir */ } removeArrows(); }
  function removeField() { removeFieldVisual(); S.lat = null; S.fldStale = false; }

  // ---------- Not / lejant / başlık ----------
  function note(text) { var n = $(S.box, '#fsNote'); if (n) { n.innerHTML = text ? esc(text) : ''; } }
  function renderNote() {
    if (!S) return;
    var n = $(S.box, '#fsNote'); if (!n) return;
    var html = '', l = S.layer && ML.layer(S.layer);
    if (S.layer === null) html = 'Bir katman seç. Radar gerçek (geçmiş) yağış görüntüsüdür; diğerleri Open-Meteo model tahminidir.';
    else html = esc(l.note);
    if (S.layer === 'radar') {
      if (S.rvFail) html = '<b>' + (offline() ? 'Çevrimdışı: radar görüntüleri alınamıyor.' : 'Radar verisi şu anda alınamıyor.') + '</b> <button type="button" class="fs-link" data-act="rvretry">Tekrar dene</button>';
      else if (offline() && S.rv) html += ' <b>Çevrimdışı: son alınan kareler.</b>';
    } else if (isField(S.layer)) {
      if (S.fErr) html = '<b>' + esc(S.fErr) + '</b> <button type="button" class="fs-link" data-act="retry">Tekrar dene</button>';
      else if (offline()) {
        var t = ML.newest(C, S.lat ? S.lat.nodes : []);
        html += ' <b>Çevrimdışı' + (t ? ': son güncelleme ' + ML.localClock(t, S.ctx.offset) + '.' : ': veri alınamıyor.') + '</b>';
      } else if (S.fetch) html += ' <b>Yükleniyor…</b>';
    }
    n.innerHTML = html; n.hidden = false;
  }
  function renderLegend() {
    var box = $(S.box, '#fsLegend'), L = S.layer, lg = isField(L) ? ML.legend(L) : null;
    if (L === 'radar') {
      box.hidden = false;
      box.innerHTML = '<div class="lg-h"><b>Radar</b><em>geçmiş gözlem</em></div><div class="lg-bar rv"></div><div class="lg-t"><span>Hafif</span><span>Yoğun</span></div>';
      return;
    }
    if (!lg) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.innerHTML = '<div class="lg-h"><b>' + esc(ML.layer(L).label) + '</b><em>' + esc(lg.unit) + '</em></div><div class="lg-bar" style="background:' + lg.css + '"></div>' +
      '<div class="lg-t pos">' + lg.ticks.map(function (t, i) { return '<span style="left:' + lg.pos[i] + '%">' + String(t).replace('.', ',') + '</span>'; }).join('') + '</div>';
  }
  function setFsTitle() {
    if (!S || !S.fs) return;
    var t = $(S.box, '#fsTitle'), s = $(S.box, '#fsSub'), sub, it = S.tl && S.tl.items()[S.tl.idx()];
    t.textContent = S.ctx.city.name;
    if (S.layer === 'radar') sub = 'Radar · geçmiş' + (it ? ' · ' + it.label + (it.sub ? ' (' + it.sub + ')' : '') : '');
    else if (isField(S.layer)) sub = ML.layer(S.layer).label + (it ? ' · ' + (it.label === 'Şimdi' ? 'Şimdi' : it.label) + (it.label === 'Şimdi' && it.sub ? ' (' + it.sub + ')' : '') : '');
    else sub = 'Şu an ' + dg(S.ctx.temp) + ' · ' + S.ctx.text;
    s.textContent = sub;
  }

  // =====================================================================
  // TAM EKRAN
  // =====================================================================
  function enterFS(opener) {
    if (!S || S.fs) return;
    var box = S.box;
    S.fs = true; S.opener = opener || $(box, '#mExpand');
    box.classList.add('fs'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Hava haritası');
    document.documentElement.classList.add('lock');
    try { S.map.cooperativeGestures.disable(); } catch (e) { /* eski sürüm */ }
    try { history.pushState({ hdfs: 1 }, ''); S.hist = true; } catch (e) { S.hist = false; }
    document.addEventListener('keydown', onDocKey, true);
    window.addEventListener('popstate', onPop);
    window.addEventListener('online', onNet); window.addEventListener('offline', onNet);
    onNet();
    syncPins();
    var wasRadar = S.layer === 'radar';
    if (!wasRadar) { S.layer = null; setLayer('temp'); } else { syncLayerUI(); setTitle(); setAttr(); }
    resizeSoon();
    var cl = $(box, '#fsClose'); if (cl) cl.focus({ preventScroll: true });
    watchLayout();
    silentLocate();
  }
  // Yan düğmeler (zoom / şehir / konum) üst başlık ile alt yığın arasındaki boşluğa ölçülerek yerleştirilir: sığmazsa tek sıraya, o da sığmazsa gizlenir.
  function layoutFs() {
    if (!S || !S.fs) return;
    S.lay = 0;
    var box = S.box, top = $(box, '#fsTop'), side = $(box, '#fsSide'), bot = $(box, '#fsBottom'); if (!top || !side || !bot) return;
    var tb = top.getBoundingClientRect().bottom, st = bot.getBoundingClientRect().top - 8;
    var btns = side.querySelectorAll('.fs-btn'), btn = btns[0].offsetHeight || 40, n = btns.length, gap = 8, col = btn * n + gap * (n - 1), row = btn * n + gap * (n - 1);
    var avail = st - tb - 8, i;
    side.classList.remove('row'); side.style.visibility = '';
    if (avail >= col) { side.style.top = Math.round(tb + 8 + Math.min(30, (avail - col) / 2)) + 'px'; }
    else if (avail >= btn && box.clientWidth - 24 >= row) { side.classList.add('row'); side.style.top = Math.round(tb + 4 + (avail - btn) / 2) + 'px'; }
    else side.style.visibility = 'hidden';
    for (i = 0; i < btns.length; i++) btns[i].tabIndex = side.style.visibility === 'hidden' ? -1 : 0;
  }
  function scheduleLayout() { if (S && S.fs && !S.lay) S.lay = requestAnimationFrame(layoutFs); }
  function watchLayout() {
    if (S.ro || typeof ResizeObserver === 'undefined') { window.addEventListener('resize', scheduleLayout); S.hasWinResize = true; scheduleLayout(); return; }
    S.ro = new ResizeObserver(scheduleLayout);
    ['#fsTop', '#fsBottom', '#fsCard', '#fsLegend', '#fsTime'].forEach(function (sel) { var e = $(S.box, sel); if (e) S.ro.observe(e); });
    S.ro.observe(S.box); scheduleLayout();
  }
  function unwatchLayout(s) {
    if (s.ro) { s.ro.disconnect(); s.ro = null; }
    if (s.hasWinResize) { window.removeEventListener('resize', scheduleLayout); s.hasWinResize = false; }
    if (s.lay) { cancelAnimationFrame(s.lay); s.lay = 0; }
  }
  function resizeSoon() {
    var my = S;
    my.map.resize();
    requestAnimationFrame(function () { if (S === my && !my.dead) my.map.resize(); });
    setTimeout(function () { if (S === my && !my.dead) my.map.resize(); }, 120);
  }
  function closeFS() {
    if (!S || !S.fs) return;
    var back = S.hist && history.state && history.state.hdfs;
    exitFS();
    if (back) { try { history.back(); } catch (e) { /* geçmiş yoksa sorun değil */ } }
  }
  function onPop() { if (S && S.fs) { S.hist = false; exitFS(); } }
  function exitFS() {
    if (!S || !S.fs) return;
    var box = S.box, op = S.opener;
    cancelTap(); closeCard(true); unwatchLayout(S);
    S.fs = false; S.hist = false;
    document.removeEventListener('keydown', onDocKey, true);
    window.removeEventListener('popstate', onPop); window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet);
    removePins();
    // tam ekranda seçilen alan katmanı küçük haritada görünmez; radar açıksa küçük haritada da radar sürer
    if (isField(S.layer)) { leaveLayer(S.layer); S.layer = null; }
    box.classList.remove('fs'); box.removeAttribute('role'); box.removeAttribute('aria-modal'); box.removeAttribute('aria-label');
    box.removeAttribute('data-pl'); box.removeAttribute('data-layer'); box.classList.remove('has-card');
    document.documentElement.classList.remove('lock');
    try { S.map.cooperativeGestures.enable(); } catch (e) { /* eski sürüm */ }
    var tabs = box.querySelectorAll('[data-m]'), i; for (i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', (tabs[i].dataset.m === 'radar') === (S.layer === 'radar') ? 'true' : 'false');
    syncLayerUI(); setTitle(); setAttr(); say(''); resizeSoon();
    var q = $(box, '#fsNote'); if (q) q.textContent = '';
    if (op && op.isConnected && op.focus) op.focus({ preventScroll: true });
  }
  function onNet() {
    if (!S || !S.fs) return;
    var off = offline(), b = $(S.box, '#fsOff');
    b.hidden = !off;
    if (!off) { if (isField(S.layer)) ensureField(); else if (S.layer === 'radar' && S.rvFail) { S.rvFail = false; activateRadar(true); } }
    renderNote(); paintPins();
  }
  function onKey(e) {                                        // katman düğmeleri arasında ok tuşları
    if (!S || !S.fs) return;
    var chip = e.target.closest && e.target.closest('.fs-chip');
    if (chip && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      var all = Array.prototype.slice.call(S.box.querySelectorAll('.fs-chip')), i = all.indexOf(chip), n = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
      if (n) { n.focus(); e.preventDefault(); }
    }
  }
  function focusables() {
    var q = S.box.querySelectorAll('button:not([disabled]), [tabindex="0"], input:not([disabled]), a[href]'), out = [], i;
    for (i = 0; i < q.length; i++) { var n = q[i]; if (n.offsetParent !== null || n === document.activeElement) out.push(n); }
    return out;
  }
  function onDocKey(e) {
    if (!S || !S.fs) return;
    if (e.key === 'Escape') {
      if (!$(S.box, '#fsCard').hidden) { closeCard(); e.stopPropagation(); e.preventDefault(); return; }
      closeFS(); e.stopPropagation(); e.preventDefault(); return;
    }
    if (e.key === 'Tab') {                                   // odak tam ekran içinde kalır
      var f = focusables(); if (!f.length) return;
      var first = f[0], last = f[f.length - 1], a = document.activeElement;
      if (!S.box.contains(a)) { first.focus(); e.preventDefault(); }
      else if (e.shiftKey && a === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && a === last) { first.focus(); e.preventDefault(); }
    }
  }

  // ---------- İşaretler (şehir / favoriler / konum) ----------
  function ptByKey(k) { return S.pm[k] && S.pm[k].pt; }
  function markerEl(pt) {
    var el = document.createElement('div');
    el.className = 'pm pm-' + pt.role; el.tabIndex = 0; el.setAttribute('role', 'button');
    el.addEventListener('click', function (e) { e.stopPropagation(); onPointTap(pt.key); });
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onPointTap(pt.key); } });
    return el;
  }
  function syncPins() {
    if (!S) return;
    var pts = pinPoints(), want = {}, k;
    pts.forEach(function (p) { want[p.key] = 1; });
    for (k in S.pm) if (!want[k]) { S.pm[k].marker.remove(); delete S.pm[k]; }
    pts.forEach(function (p) {
      var cur = S.pm[p.key];
      if (cur) { cur.pt = p; cur.el.className = 'pm pm-' + p.role; return; }
      var el = markerEl(p);
      S.pm[p.key] = { pt: p, el: el, h: '', marker: new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([p.lon, p.lat]).addTo(S.map) };
    });
    paintPins();
  }
  function removePins() {
    var k; for (k in S.pm) S.pm[k].marker.remove();
    S.pm = {};
    if (S.tapMarker) { S.tapMarker.remove(); S.tapMarker = null; }
  }
  function pillFor(pt) {
    var l = ML.layer(S.layer), rec = C.m[pt.key], T = S.T0 + S.hi * 3600000, v = ML.valueAt(rec, l.field, T), n = pt.name ? '<i class="pm-n">' + esc(pt.name) + '</i>' : '';
    if (v == null) return { h: n + '<b class="pm-v pm-e">' + (S.fetch ? '…' : '–') + '</b>', label: (pt.name || 'Nokta') + ', ' + l.label.toLowerCase() + (S.fetch ? ' yükleniyor' : ' verisi yok') };
    var f = ML.fmt(S.layer, v), txt = S.layer === 'temp' ? ML.dg(v) : S.layer === 'precip' ? ML.mm(v) : S.layer === 'wind' ? String(Math.round(v)) : S.layer === 'cloud' ? Math.round(v) + '%' : String(Math.round(v));
    var bg = 'rgb(236,240,248)', fg = '#0b1a2e', arrow = '';
    if (S.layer === 'temp') { var c = ML.colorAt('temp', v); bg = 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; fg = ML.lum(c) > 0.56 ? '#0b1a2e' : '#fff'; }
    if (S.layer === 'wind') { var d = ML.valueAt(rec, 'wind_direction_10m', T); if (d != null) arrow = '<svg class="pm-ar" viewBox="0 0 24 24" width="14" height="14" style="transform:rotate(' + Math.round(ML.arrowDeg(d)) + 'deg)" aria-hidden="true"><path d="M12 3v18M6 9l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'; }
    return { h: n + '<b class="pm-v" style="background:' + bg + ';color:' + fg + '">' + arrow + esc(txt) + '</b>', label: (pt.name || 'Nokta') + ', ' + l.label.toLowerCase() + ' ' + f.text };
  }
  function paintPins() {
    if (!S || !S.fs) return;
    var k;
    for (k in S.pm) {
      var o = S.pm[k], pt = o.pt, h, label;
      if (isField(S.layer)) { var p = pillFor(pt); h = p.h; label = p.label; }
      else if (pt.role === 'fav') { h = '<span class="pm-s">' + global.uiIcon('star', 12, 'filled') + esc(pt.name) + '</span>'; label = pt.name + ', favori şehir'; }
      else if (pt.role === 'user') { h = '<span class="pm-u"></span>'; label = 'Konumum'; }
      else { h = ''; label = pt.name; }
      if (o.h !== h) { o.el.innerHTML = h; o.h = h; }
      o.el.setAttribute('aria-label', label || '');
      o.el.classList.toggle('pm-fav-on', !!pt.fav);
      o.el.classList.toggle('old', isField(S.layer) && S.fldStale);
    }
    setFsTitle();
  }

  // ---------- Nokta kartı (dokununca) ----------
  function cancelTap() { if (S && S.tapTimer) { clearTimeout(S.tapTimer); S.tapTimer = 0; } }
  function coordText(lat, lon) { return Math.abs(lat).toFixed(2) + '°' + (lat >= 0 ? 'K' : 'G') + ' ' + Math.abs(lon).toFixed(2) + '°' + (lon >= 0 ? 'D' : 'B'); }
  function onMapTap(ll) {
    cancelTap();
    var my = S, lat = ll.lat, lon = ll.lng;
    my.tapTimer = setTimeout(function () {
      if (S !== my || !my.fs) return;
      my.tapTimer = 0;
      var sp = ML.snapPoint(lat, lon);
      showPoint({ lat: sp.lat, lon: sp.lon, name: 'Seçilen nokta', sub: coordText(lat, lon), exact: false });
    }, TAP_DELAY);
  }
  function onPointTap(key) {
    var pt = ptByKey(key); if (!pt) return;
    cancelTap();
    S.map.easeTo({ center: [pt.lon, pt.lat], duration: 300 });
    showPoint({ lat: pt.lat, lon: pt.lon, name: pt.name || 'Nokta', sub: pt.role === 'fav' || pt.role === 'city' ? '' : coordText(pt.lat, pt.lon), exact: true });
  }
  function tapMarker(lat, lon) {
    if (!S.tapMarker) {
      var el = document.createElement('div'); el.className = 'pm-tap'; el.setAttribute('aria-hidden', 'true');
      S.tapMarker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lon, lat]).addTo(S.map);
    } else S.tapMarker.setLngLat([lon, lat]);
  }
  // Seçili nokta için TEK nokta isteği (önbellekte güncel kayıt varsa istek yok). Radar katmanında sayısal değer üretilmez → istek de yok.
  function showPoint(sel, retry) {
    if (!S || !S.fs) return;
    S.sel = sel; sel.key = ML.keyOf(sel.lat, sel.lon);
    tapMarker(sel.lat, sel.lon);
    var my = S, tok = ++S.tapTok;
    if (S.tapCtl) { try { S.tapCtl.abort(); } catch (e) { /* bitti */ } S.tapCtl = null; }
    if (S.layer === 'radar') { sel.state = 'ready'; renderCard(); return; }
    var need = !ML.fresh(C.m[sel.key], Date.now());
    sel.state = need && !offline() ? 'loading' : 'ready'; sel.failed = false;
    renderCard();
    if (!need || offline()) return;
    var ctl = new AbortController(); S.tapCtl = ctl;
    var pts = [{ key: sel.key, lat: sel.lat, lon: sel.lon }];
    fetch(ML.wxUrl(pts), { signal: ctl.signal })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        if (S !== my || my.dead || tok !== my.tapTok) return;      // eski dokunuşun geç yanıtı yenisini ezmez
        my.tapCtl = null;
        var got = ML.parseBundle(j, pts, Date.now()), k; for (k in got) ML.cachePut(C, k, got[k]);
        sel.state = 'ready'; sel.failed = !C.m[sel.key]; renderCard();
      })
      .catch(function (e) {
        if (e && e.name === 'AbortError') return;
        if (S !== my || my.dead || tok !== my.tapTok) return;
        my.tapCtl = null; sel.state = 'ready'; sel.failed = true; renderCard();
      });
  }
  function closeCard(silent) {
    var c = $(S.box, '#fsCard');
    S.sel = null; S.tapTok++;
    if (S.tapCtl) { try { S.tapCtl.abort(); } catch (e) { /* bitti */ } S.tapCtl = null; }
    if (S.tapMarker) { S.tapMarker.remove(); S.tapMarker = null; }
    c.hidden = true; c.textContent = ''; S.box.classList.remove('has-card');
  }
  function renderCard() {
    var c = $(S.box, '#fsCard'), sel = S.sel; if (!sel) return;
    var it = S.tl && S.tl.items()[S.tl.idx()], T = S.T0 + S.hi * 3600000, rec = C.m[sel.key];
    var when = S.layer === 'radar' ? (it ? it.label + (it.sub ? ' · ' + it.sub : '') : '') : (it ? (it.label === 'Şimdi' ? 'Şimdi' : it.label) : '');
    var head = '<div class="fc-h"><div class="fc-t"><b>' + esc(sel.name) + '</b><small>' + (sel.sub ? esc(sel.sub) + ' · ' : '') + esc(when) + '</small></div>' +
      '<button type="button" class="fc-x" aria-label="Kartı kapat">' + global.uiIcon('close', 18) + '</button></div>';
    var body;
    if (S.layer === 'radar') {
      body = '<p class="fc-m"><b>Radar:</b> bu noktada gözlenen yağış görüntüsü (geçmiş). Ham radar yoğunluğu güvenilir bir mm/sa değerine çevrilemediği için sayı gösterilmez; model tahmini için Yağış katmanına geç.</p>';
    } else if (sel.state === 'loading') body = '<p class="fc-m">Yükleniyor…</p>';
    else if (!rec && offline()) body = '<p class="fc-m">Çevrimdışı: bu nokta için veri alınamıyor.</p>';
    else if (!rec) body = '<p class="fc-m">Bu nokta için veri alınamadı. <button type="button" class="fs-link" data-act="cretry">Tekrar dene</button></p>';
    else {
      var V = function (f) { return ML.valueAt(rec, f, T); }, d = V('wind_direction_10m'), sp = V('wind_speed_10m');
      var tiles = [
        ['temp', 'Sıcaklık', V('temperature_2m') != null ? ML.dg(V('temperature_2m')) + 'C' : '—', ''],
        ['wind', 'Rüzgâr', sp != null ? Math.round(sp) + ' km/sa' : '—', d != null ? ML.windFromText(d) : ''],
        ['precip', 'Yağış', V('precipitation') != null ? ML.mm(V('precipitation')) + ' mm/sa' : '—', ''],
        ['pressure', 'Basınç', V('pressure_msl') != null ? Math.round(V('pressure_msl')) + ' hPa' : '—', V('pressure_msl') != null ? ML.pressureWord(V('pressure_msl')) : ''],
        ['cloud', 'Bulut', V('cloud_cover') != null ? '%' + Math.round(V('cloud_cover')) : '—', '']
      ];
      tiles.sort(function (a, b) { return (b[0] === S.layer) - (a[0] === S.layer); });          // seçili katman başta
      body = '<div class="fc-g">' + tiles.map(function (t) {
        return '<div class="fc-c' + (t[0] === S.layer ? ' on' : '') + '"><span>' + t[1] + '</span><b>' + esc(t[2]) + '</b>' + (t[3] ? '<small>' + esc(t[3]) + '</small>' : '') + '</div>';
      }).join('') + '</div>' +
      '<p class="fc-s">Open-Meteo model tahmini (en yakın model noktası)' + (offline() ? ' · çevrimdışı: son alınan değerler' : '') + '</p>';
    }
    c.innerHTML = head + body; c.hidden = false; S.box.classList.add('has-card');
  }

  // ---------- Konum (mevcut EYRIVO davranışı: izin yalnızca düğmeye basınca sorulur) ----------
  function setUser(lat, lon, fly) {
    if (!S || !S.fs) return;
    S.user = { lat: lat, lon: lon };
    syncPins();
    if (fly) S.map.easeTo({ center: [lon, lat], zoom: Math.max(S.map.getZoom(), S.layer === 'radar' ? 6 : 9), duration: 400 });
    if (isField(S.layer)) ensureField();
  }
  function locate() {
    if (!S || !S.fs) return;
    if (S.user) { S.map.easeTo({ center: [S.user.lon, S.user.lat], zoom: Math.max(S.map.getZoom(), S.layer === 'radar' ? 6 : 9), duration: 400 }); return; }
    if (!navigator.geolocation) { flash('Bu cihaz konum vermiyor.'); return; }
    var my = S;
    navigator.geolocation.getCurrentPosition(function (p) {
      if (S !== my || !my.fs) return;
      setUser(p.coords.latitude, p.coords.longitude, true);
    }, function (e) {
      if (S !== my || !my.fs) return;
      flash(e && e.code === 1 ? 'Konum izni verilmedi.' : 'Konum alınamadı.');
    }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 });
  }
  function silentLocate() {                                // izin zaten verilmişse sessizce konumu al; yoksa SORMA
    try {
      if (!navigator.permissions || !navigator.geolocation) return;
      var my = S;
      navigator.permissions.query({ name: 'geolocation' }).then(function (st) {
        if (st.state !== 'granted' || S !== my || !my.fs || my.user) return;
        navigator.geolocation.getCurrentPosition(function (p) { if (S === my && my.fs && !my.user) setUser(p.coords.latitude, p.coords.longitude, false); }, function () {}, { enableHighAccuracy: false, timeout: 6000, maximumAge: 600000 });
      }).catch(function () {});
    } catch (e) { /* konum olmadan da çalışır */ }
  }
  function flash(text) {
    var n = $(S.box, '#fsNote'); if (!n) return;
    n.innerHTML = esc(text); var my = S; clearTimeout(S.msgTimer); S.msgTimer = setTimeout(function () { if (S === my && my.fs) renderNote(); }, 2600);
  }

  // Şehir değişince harita yeniden kurulmaz: yalnızca merkez + işaret güncellenir.
  function update(ctx) {
    if (!S || S.dead) return false;
    var favSig = JSON.stringify((ctx.favs || []).map(function (f) { return [f.id, f.lat, f.lon]; })), oldSig = S.favSig, o = S.ctx;
    var cityChanged = o.city.lat !== ctx.city.lat || o.city.lon !== ctx.city.lon || o.city.name !== ctx.city.name;
    var dataChanged = o.temp !== ctx.temp || o.kind !== ctx.kind || o.text !== ctx.text, favChanged = favSig !== oldSig;
    S.ctx = ctx; S.favSig = favSig;
    if (!cityChanged && !dataChanged && !favChanged) return true;
    S.marker.getElement().innerHTML = pinHtml(ctx);
    if (cityChanged) {
      var c = [ctx.city.lon, ctx.city.lat];
      S.marker.setLngLat(c);
      S.map.jumpTo({ center: c });
      var my = S; setTimeout(function () { if (S === my && !my.dead) my.map.resize(); }, 0);
    }
    setTitle();
    if (S.fs && (cityChanged || favChanged)) {
      syncPins();
      if (cityChanged && S.sel) closeCard();
      if (isField(S.layer)) { S.T0 = ML.hourStart(Date.now()); setTimeline(); ensureField(); }
    }
    return true;
  }

  function destroy() {
    if (!S) return;
    var s = S, wasFs = s.fs; S = null; s.dead = true;
    clearTimeout(s.rvTimer); clearTimeout(s.rvPoll); clearTimeout(s.moveTimer); clearTimeout(s.drawTimer); clearTimeout(s.tapTimer); clearTimeout(s.msgTimer);
    if (s.drawRaf) cancelAnimationFrame(s.drawRaf);
    unwatchLayout(s);
    if (s.fetch) { try { s.fetch.ctl.abort(); } catch (e) { /* bitti */ } }
    if (s.tapCtl) { try { s.tapCtl.abort(); } catch (e) { /* bitti */ } }
    document.removeEventListener('keydown', onDocKey, true);
    window.removeEventListener('popstate', onPop); window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet);
    if (wasFs) {
      document.documentElement.classList.remove('lock');
      if (s.hist && history.state && history.state.hdfs) { try { history.back(); } catch (e) { /* geçmiş yoksa sorun değil */ } }
    }
    try {
      var k; for (k in s.pm) s.pm[k].marker.remove();
      if (s.tapMarker) s.tapMarker.remove();
      s.box.removeEventListener('click', onClick); s.box.removeEventListener('keydown', onKey); s.map.remove();
    } catch (e) { /* DOM zaten kalkmış olabilir */ }
    cv = null;
  }

  global.WeatherMap = {
    open: open, update: update, destroy: destroy,
    fullscreen: function (on) { if (!S) return; if (on) enterFS(null); else closeFS(); },
    setLayer: setLayer,
    _state: function () { return S; }, _cache: function () { return C; }
  };
})(window);
