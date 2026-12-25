/* EYRIVO tahmin güveni (0.9.2): iki AYRI kavram.
   1) Ensemble kararlılığı: TEK modelin (ECMWF IFS 0.25°) 51 üyesinin birbirinden ne kadar ayrıştığı → Yüksek / Orta / Düşük.
   2) Model uyumu: birbirinden bağımsız modellerin (ECMWF, GFS, ICON, Météo-France, UK Met Office) aynı günü benzer görüp görmediği.
   İkisi de DOĞRULUK DEĞİLDİR: üyelerin/modellerin birbirine yakın olması tahminin tutacağını garanti etmez. Yüzde verilmez, kalibre edilmemiştir.
   Eşikler sezgiseldir (aşağıda tek yerde). Yeterli veri yoksa "Güven seviyesi hesaplanamadı" denir; uydurma sonuç yoktur.
   Veri: Open-Meteo Ensemble + Forecast (çoklu model) API'leri; ücretsiz, anahtarsız, CC BY 4.0. Çevrimdışıyken ağ isteği YAPILMAZ.
   Ağ tüketimi: yalnızca kullanıcı dokununca (≈60 KB ensemble + ≈12 KB model); sonuç (küçük özet) 3 saat önbelleğe alınır; veri tasarrufu açıkken otomatik yok.
   Saf hesaplar tarayıcısız test edilebilir (module.exports). */
'use strict';
(function (g) {
  var CFG = {
    ens: { model: 'ecmwf_ifs025', days: 3, minMembers: 10, minHours: 12,
      th: { temp: [1.5, 3], precip: [1, 4], wind: [3, 6] },     // üyeler arası std: °C · mm (günlük toplam) · km/sa (günlük ort.)
      wet: 0.2, wetAmbig: [0.25, 0.75], wetSoft: [0.1, 0.9] }, // üye "ıslak" sayılma eşiği (mm/gün) ve ıslak-üye oranı belirsizlik bandı
    mod: { models: ['ecmwf_ifs025', 'gfs_seamless', 'icon_seamless', 'meteofrance_seamless', 'ukmo_seamless'], min: 3, minHours: 18, days: 3,
      th: { temp: [2, 4], precip: [2, 6], gust: [10, 20] }, wet: 1 },   // modeller arası aralık (maks−min): °C · mm/gün · km/sa; ıslak gün ≥1 mm
    ttl: 3 * 3600 * 1000, keep: 6
  };
  var NAMES = { ecmwf_ifs025: 'ECMWF', gfs_seamless: 'GFS', icon_seamless: 'ICON', meteofrance_seamless: 'Météo-France', ukmo_seamless: 'UK Met Office' };
  var LV = { high: 'Yüksek', medium: 'Orta', low: 'Düşük' }, SC = { high: 2, medium: 1, low: 0 }, BACK = ['low', 'medium', 'high'];
  var VN = { temp: 'sıcaklık', precip: 'yağış', wind: 'rüzgâr', gust: 'hamle' };
  var NA = 'Güven seviyesi hesaplanamadı';

  function nums(a) { return (a || []).filter(function (x) { return typeof x === 'number' && isFinite(x); }); }
  function mean(a) { if (!a.length) return null; var s = 0; a.forEach(function (x) { s += x; }); return s / a.length; }
  function std(a) { if (a.length < 2) return null; var m = mean(a), s = 0; a.forEach(function (x) { s += (x - m) * (x - m); }); return Math.sqrt(s / a.length); }
  function r1(v) { return v === null || v === undefined ? null : Math.round(v * 10) / 10; }
  function lvl(v, th) { return v === null || v === undefined ? null : v <= th[0] ? 'high' : v <= th[1] ? 'medium' : 'low'; }
  function worst(a) { var m = 2, any = false; a.forEach(function (x) { if (x) { any = true; if (SC[x] < m) m = SC[x]; } }); return any ? BACK[m] : null; }
  function dayIdx(time) { var by = {}, ord = []; (time || []).forEach(function (t, i) { var d = String(t).slice(0, 10); if (!by[d]) { by[d] = []; ord.push(d); } by[d].push(i); }); return { by: by, order: ord.sort() }; }

  // ---------- 1) Ensemble kararlılığı ----------
  function members(h, name) {
    var re = new RegExp('^' + name + '(_member\\d+)?$'), out = [];
    Object.keys(h).forEach(function (k) { if (re.test(k) && Array.isArray(h[k])) out.push(h[k]); });
    return out;
  }
  function ensReason(level, dom, split) {
    if (level === 'high') return 'Tahmin üyeleri büyük ölçüde aynı sonucu veriyor.';
    if (split) return 'Yağışın olup olmayacağı konusunda üyeler ikiye ayrılıyor; tahmin değişebilir.';
    if (level === 'medium') return 'Tahmin üyeleri arasında ' + VN[dom] + ' konusunda bazı farklar var.';
    return 'Tahmin üyeleri arasında ' + VN[dom] + ' konusunda belirgin fark var; tahmin değişebilir.';
  }
  // j: Open-Meteo ensemble yanıtı. Dönüş: { ok:true, level, reason, days:[{date,level,dom,split,spread:{temp,precip,wind}}], members } | { ok:false, text, why }
  function ensemble(j) {
    var c = CFG.ens, h = j && j.hourly;
    if (!h || !Array.isArray(h.time)) return { ok: false, text: NA, why: 'veri yok' };
    var V = { temp: members(h, 'temperature_2m'), precip: members(h, 'precipitation'), wind: members(h, 'wind_speed_10m') };
    var n = Math.min(V.temp.length, V.precip.length, V.wind.length);
    if (n < c.minMembers) return { ok: false, text: NA, why: 'yeterli üye yok (' + n + ')' };
    var di = dayIdx(h.time), days = [];
    di.order.forEach(function (d) {
      var idx = di.by[d]; if (idx.length < c.minHours || days.length >= c.days) return;
      var sp = {}, lv = [], wetShare = null, dom = null, domSc = 3;
      ['temp', 'precip', 'wind'].forEach(function (k) {
        var per = V[k].map(function (arr) {
          var v = nums(idx.map(function (i) { return arr[i]; })); if (v.length < idx.length * 0.75) return null;
          if (k === 'precip') { var s = 0; v.forEach(function (x) { s += x; }); return s; }
          return mean(v);
        });
        per = nums(per); if (per.length < c.minMembers) { sp[k] = null; return; }
        var sd = std(per), L = lvl(sd, c.th[k]); sp[k] = r1(sd);
        if (k === 'precip') {
          wetShare = per.filter(function (x) { return x >= c.wet; }).length / per.length;
          var amb = wetShare >= c.wetAmbig[0] && wetShare <= c.wetAmbig[1], soft = wetShare >= c.wetSoft[0] && wetShare <= c.wetSoft[1];
          if (amb) L = 'low'; else if (soft && L === 'high') L = 'medium';
          sp.split = amb;
        }
        lv.push(L); if (L && SC[L] < domSc) { domSc = SC[L]; dom = k; }
      });
      var dl = worst(lv); if (!dl) return;
      days.push({ date: d, level: dl, dom: dom, split: !!sp.split, spread: { temp: sp.temp, precip: sp.precip, wind: sp.wind }, wetShare: wetShare === null ? null : Math.round(wetShare * 100) / 100 });
    });
    if (!days.length) return { ok: false, text: NA, why: 'gün yok' };
    var near = days.slice(0, 2), level = worst(near.map(function (x) { return x.level; })), nd = near.filter(function (x) { return x.level === level; })[0];
    return { ok: true, level: level, reason: ensReason(level, nd.dom, nd.split && level === 'low'), days: days, members: n, model: c.model };
  }

  // ---------- 2) Bağımsız model uyumu ----------
  function modReason(level, dom, split) {
    if (level === 'high') return 'Modeller bu günleri benzer görüyor.';
    if (split) return 'Modeller yağışın olup olmayacağında ayrışıyor.';
    if (level === 'medium') return 'Modeller arasında ' + VN[dom] + ' konusunda bazı farklar var.';
    return 'Modeller arasında ' + VN[dom] + ' konusunda belirgin fark var.';
  }
  // j: çoklu model yanıtı (hourly: <değişken>_<model>). Dönüş: { ok, level, reason, days, models:[{id,name,days:[{tmax,precip,gust}]}], skipped:[] }
  function agreement(j) {
    var c = CFG.mod, h = j && j.hourly;
    if (!h || !Array.isArray(h.time)) return { ok: false, text: NA, why: 'veri yok' };
    var di = dayIdx(h.time), dates = di.order.filter(function (d) { return di.by[d].length >= c.minHours; }).slice(0, c.days), models = [], skipped = [];
    c.models.forEach(function (m) {
      var T = h['temperature_2m_' + m], P = h['precipitation_' + m], G = h['wind_gusts_10m_' + m];
      if (!Array.isArray(T) || !Array.isArray(P) || !Array.isArray(G)) { skipped.push(m); return; }
      var days = dates.map(function (d) {
        var idx = di.by[d], t = nums(idx.map(function (i) { return T[i]; })), p = nums(idx.map(function (i) { return P[i]; })), gg = nums(idx.map(function (i) { return G[i]; }));
        if (t.length < c.minHours || p.length < c.minHours || gg.length < c.minHours) return null;
        var s = 0; p.forEach(function (x) { s += x; });
        return { tmax: r1(Math.max.apply(null, t)), precip: r1(s), gust: Math.round(Math.max.apply(null, gg)) };
      });
      if (days.some(function (x) { return !x; })) { skipped.push(m); return; }
      models.push({ id: m, name: NAMES[m] || m, days: days });
    });
    if (models.length < c.min || !dates.length) return { ok: false, text: NA, why: 'yeterli model yok (' + models.length + ')', skipped: skipped };
    var out = dates.map(function (d, k) {
      var tm = models.map(function (m) { return m.days[k].tmax; }), pr = models.map(function (m) { return m.days[k].precip; }), gu = models.map(function (m) { return m.days[k].gust; });
      var rng = function (a) { return Math.max.apply(null, a) - Math.min.apply(null, a); };
      var wet = pr.filter(function (x) { return x >= c.wet; }).length, split = wet > 0 && wet < models.length;
      var L = { temp: lvl(rng(tm), c.th.temp), precip: split ? 'low' : lvl(rng(pr), c.th.precip), gust: lvl(rng(gu), c.th.gust) }, dom = null, ds = 3;
      ['temp', 'precip', 'gust'].forEach(function (x) { if (SC[L[x]] < ds) { ds = SC[L[x]]; dom = x; } });
      return { date: d, level: worst([L.temp, L.precip, L.gust]), dom: dom, split: split, wetModels: wet, range: { temp: r1(rng(tm)), precip: r1(rng(pr)), gust: Math.round(rng(gu)) } };
    });
    var near = out.slice(0, 2), level = worst(near.map(function (x) { return x.level; })), nd = near.filter(function (x) { return x.level === level; })[0];
    return { ok: true, level: level, reason: modReason(level, nd.dom, nd.split && level === 'low'), days: out, models: models, skipped: skipped,
      note: 'Modellerin güncelleme saatleri farklıdır; farklı sürümlerin tahminleri karşılaştırılıyor.' };
  }

  // Önbelleğe yalnızca küçük özet (<~2 KB) yazılır
  function compact(e, a, now) {
    return { t: now, e: e && e.ok ? { level: e.level, reason: e.reason, members: e.members, days: e.days.map(function (d) { return { date: d.date, level: d.level }; }) } : null,
      a: a && a.ok ? { level: a.level, reason: a.reason, note: a.note, days: a.days.map(function (d) { return { date: d.date, level: d.level, split: d.split }; }),
        models: a.models.map(function (m) { return { name: m.name, days: m.days }; }) } : null };
  }
  function fresh(c, now) { return !!c && typeof c.t === 'number' && now - c.t < CFG.ttl && now >= c.t; }

  var pure = { CFG: CFG, ensemble: ensemble, agreement: agreement, compact: compact, fresh: fresh, NA: NA, LV: LV, std: std };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (typeof document === 'undefined') return;

  // ===================================================================================================
  //  Arayüz: tek kompakt kart (Yıldız Gözlem gibi); ağ yalnızca dokununca
  // ===================================================================================================
  var C = null, KEY = 'hd2:rl', cache = null, busy = '', open = false, err = '', timer = 0;
  function rd() { if (cache) return cache; try { cache = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { cache = {}; } return cache; }
  function wr() {
    var m = rd(), ks = Object.keys(m).sort(function (a, b) { return m[b].t - m[a].t; }).slice(0, CFG.keep), o = {};
    ks.forEach(function (k) { o[k] = m[k]; }); cache = o;
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* sorun değil */ }
  }
  function cid() { return C && C.state.city ? C.cityId(C.state.city) : ''; }
  function online() { return navigator.onLine !== false; }
  function saver() { try { return !!(navigator.connection && navigator.connection.saveData); } catch (e) { return false; } }

  function ensUrl(c) { return 'https://ensemble-api.open-meteo.com/v1/ensemble?latitude=' + c.lat.toFixed(2) + '&longitude=' + c.lon.toFixed(2) + '&hourly=temperature_2m,precipitation,wind_speed_10m&models=' + CFG.ens.model + '&forecast_days=' + CFG.ens.days + '&timezone=auto&wind_speed_unit=kmh'; }
  function modUrl(c) { return 'https://api.open-meteo.com/v1/forecast?latitude=' + c.lat.toFixed(2) + '&longitude=' + c.lon.toFixed(2) + '&hourly=temperature_2m,precipitation,wind_gusts_10m&models=' + CFG.mod.models.join(',') + '&forecast_days=' + CFG.mod.days + '&timezone=auto&wind_speed_unit=kmh'; }
  function get(url) {
    var ac = typeof AbortController === 'function' ? new AbortController() : null, to = ac ? setTimeout(function () { ac.abort(); }, 10000) : 0;
    return fetch(url, ac ? { signal: ac.signal } : undefined).then(function (r) { clearTimeout(to); if (!r.ok) throw new Error('http'); return r.json(); }, function (e) { clearTimeout(to); throw e; });
  }
  function load(manual) {
    var city = C && C.state.city, id = cid(); if (!city || !isFinite(city.lat) || !isFinite(city.lon) || busy === id) return;
    if (!online()) { fill(); return; }          // çevrimdışı: ağ isteği yok
    var c = rd()[id]; if (fresh(c, Date.now())) return;
    if (!manual && saver()) return;
    busy = id; err = ''; fill();
    Promise.all([get(ensUrl(city)).then(ensemble, function () { return null; }), get(modUrl(city)).then(agreement, function () { return null; })]).then(function (r) {
      busy = '';
      if (!r[0] && !r[1]) { err = 'Veri alınamadı. Bağlantı düzelince tekrar dene.'; if (cid() === id) fill(); return; }
      rd()[id] = compact(r[0], r[1], Date.now()); wr();
      if (cid() === id) fill();
    }).catch(function () { busy = ''; err = 'Veri alınamadı. Bağlantı düzelince tekrar dene.'; if (cid() === id) fill(); });
  }

  var DAY = ['Bugün', 'Yarın', 'Öbür gün'];
  function chips(days) { return '<span class="rl-days">' + days.map(function (d, i) { return '<i class="rl-' + d.level + '"><em>' + (DAY[i] || '') + '</em>' + LV[d.level] + '</i>'; }).join('') + '</span>'; }
  function html() {
    var id = cid(), c = rd()[id], esc = C.esc, ok = c && fresh(c, Date.now()) || (c && !online());
    var b = '';
    if (!c && !busy && !online()) return '';   // veri yok + çevrimdışı: kart hiç görünmez
    if (c && (c.e || c.a)) {
      var stale = !fresh(c, Date.now());
      b += '<div class="rl-row"><span class="rl-k">Tahmin kararlılığı</span>' + (c.e ? '<b class="rl-' + c.e.level + '">' + LV[c.e.level] + '</b><small>' + esc(c.e.reason) + '</small>' : '<b class="rl-na">' + NA + '</b>') + '</div>';
      b += '<div class="rl-row"><span class="rl-k">Model uyumu</span>' + (c.a ? '<b class="rl-' + c.a.level + '">' + LV[c.a.level] + '</b><small>' + esc(c.a.reason) + '</small>' : '<b class="rl-na">' + NA + '</b>') + '</div>';
      if (stale) b += '<small class="rl-st">Son güncelleme ' + esc(C.stamp(c.t)) + (online() ? '' : ' · çevrimdışı') + '</small>';
      if (open) {
        if (c.e) b += '<div class="rl-sec"><span>Ensemble · gün gün</span>' + chips(c.e.days) + '</div>';
        if (c.a) {
          b += '<div class="rl-sec"><span>Model uyumu · gün gün</span>' + chips(c.a.days) + '</div>';
          b += '<table class="rl-t" aria-label="Model karşılaştırması"><thead><tr><th>Model</th><th>Bugün</th><th>Yarın</th></tr></thead><tbody>' + c.a.models.map(function (m) {
            return '<tr><th scope="row">' + esc(m.name) + '</th>' + [0, 1].map(function (k) { var d = m.days[k]; return '<td>' + (d ? Math.round(d.tmax) + '° · ' + d.precip + ' mm' : '–') + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
          b += '<small class="rl-st">En yüksek sıcaklık · günlük yağış toplamı. ' + esc(c.a.note || '') + '</small>';
        }
        if (g.HDTrack) b += g.HDTrack.summaryHtml(C);
        b += '<p class="rl-note">Bu bir doğruluk yüzdesi değildir. Üyelerin veya modellerin birbirine yakın olması tahminin kesin tutacağı anlamına gelmez. Ensemble: ECMWF 51 üye; model uyumu: bağımsız 5 model. Veri: Open-Meteo (CC BY 4.0).</p>';
      }
      b += '<button type="button" class="rl-btn" data-rl="toggle" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? 'Ayrıntıyı gizle' : 'Ayrıntı') + '</button>';
      if (online() && stale && !busy) b += '<button type="button" class="rl-btn" data-rl="refresh">Yenile</button>';
      if (open && g.HDFeedback && g.HDFeedback.moduleEnabled && g.HDFeedback.moduleEnabled()) b += '<button type="button" class="rl-btn" data-rl="fb">Faydalı oldu mu?</button>';
    } else if (busy === id) b = '<small class="rl-st" role="status">Hesaplanıyor…</small>';
    else if (err) b = '<small class="rl-st" role="status">' + esc(err) + '</small><button type="button" class="rl-btn" data-rl="refresh">Tekrar dene</button>';
    else b = '<small class="rl-st">Birden çok modelin tahmini ne kadar uyumlu? Dokununca yaklaşık 70 KB veri indirilir.</small><button type="button" class="rl-btn" data-rl="refresh">Güveni göster</button>';
    return '<div class="drive rel" aria-live="polite"><span class="drive-i">' + C.uiIcon('gauge', 20) + '</span><span class="drive-b"><b>Tahmin güveni</b>' + b + '</span></div>';
  }
  function fill() {
    var h = C && C.$('relCard'); if (!h) return;
    var s = html();
    if (h.getAttribute('data-h') !== s) { h.innerHTML = s; h.setAttribute('data-h', s); }
    h.hidden = !s;
  }
  function sync() { if (!C) return; open = false; err = ''; fill(); clearTimeout(timer); if (!saver() && online()) timer = setTimeout(function () { var c = rd()[cid()]; if (c && !fresh(c, Date.now())) load(false); }, 2500); }

  g.HDReliab = {
    init: function (ctx) {
      C = ctx;
      document.addEventListener('click', function (e) {
        var t = e.target.closest && e.target.closest('[data-rl]'); if (!t || !C.$('relCard') || !C.$('relCard').contains(t)) return;
        if (t.dataset.rl === 'toggle') { open = !open; fill(); } else if (t.dataset.rl === 'fb') g.HDFeedback.openModule('ens', t); else load(true);
      });
      g.addEventListener('online', function () { fill(); }); g.addEventListener('offline', function () { fill(); });
    },
    sync: sync, refresh: fill, _pure: pure,
    _state: function () { var c = rd()[cid()]; return { busy: busy, cached: !!c, open: open, level: c && c.e ? c.e.level : null, model: c && c.a ? c.a.level : null }; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
