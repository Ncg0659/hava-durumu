/* EYRIVO tahmin geçmişi ve doğruluk raporu altyapısı (0.9.2).
   • Kayıt DEĞİŞMEZ (append-only): tahmin oluşturulduğunda günlük özet bir kez yazılır (konum ≈1 km, oluşturma zamanı, geçerlilik günü, öngörü süresi); sonradan güncellenmez.
   • Gözlem kaynağı: Open-Meteo Archive = ERA5 YENİDEN ANALİZ (model verisi, ~5 gün gecikmeli, ızgara ≈25 km). İSTASYON ÖLÇÜMÜ DEĞİLDİR ve öyle sunulmaz.
     (Türkiye için tarayıcıdan erişilebilir ücretsiz istasyon verisi bulunamadı: aviationweather.gov METAR CORS'a izin vermiyor → doğrulanmadı, kullanılmıyor.)
   • Kullanıcı gözlemleri ("Hava doğru mu?") ayrı veri katmanıdır; buraya hiç karışmaz, "ölçüm" sayılmaz.
   • Yeterli geçmiş yoksa yüzde/başarı oranı GÖSTERİLMEZ (aşağıdaki MIN eşikleri). Yağış: isabet, yanlış alarm ve kaçırma AYRI sayılır.
   Saf hesaplar tarayıcısız test edilebilir (module.exports). */
'use strict';
(function (g) {
  var KEY = 'hd2:fl', VER = 1;
  var CFG = {
    lag: 6,                               // ERA5 ~5 gün gecikmeli: bundan yeni günler doğrulanmaz
    leads: [0, 1, 2],                     // öngörü süresi (gün)
    perCity: 60, total: 240,              // saklama sınırları (kayıt sayısı)
    wetMm: 1,                             // "yağışlı gün" eşiği: günlük toplam ≥ 1 mm (tahmin ve gözlem için aynı)
    // Rapor penceresi → en az doğrulanmış gün-çifti sayısı (altında oran/sapma gösterilmez)
    min: { 7: 5, 30: 15, 90: 40 },
    minEvents: 5                          // yağış isabet/yanlış alarm oranı için en az olay sayısı
  };
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function r1(v) { return v === null ? null : Math.round(v * 10) / 10; }
  function r2(v) { return v === null ? null : Math.round(v * 100) / 100; }
  function day0(ms) { var d = new Date(ms); return d.getFullYear() + '-' + (d.getMonth() < 9 ? '0' : '') + (d.getMonth() + 1) + '-' + (d.getDate() < 10 ? '0' : '') + d.getDate(); }
  function dayDiff(a, b) { return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000); }

  // ---------- Kayıt ----------
  // data.hourly (yerel saat dizgeleri). Dönüş: günlük özet kayıtları (yalnızca ≥18 saati dolu günler)
  function snapshot(city, data, now) {
    var h = data && data.hourly; if (!city || !h || !Array.isArray(h.time) || !isFinite(city.lat) || !isFinite(city.lon)) return [];
    var by = {}, ord = [];
    h.time.forEach(function (t, i) { var d = String(t).slice(0, 10); if (!by[d]) { by[d] = []; ord.push(d); } by[d].push(i); });
    var created = new Date(now).toISOString(), today = null, out = [];
    // "bugün" = verinin kendi yerel tarihi (cihaz saat dilimi değil): current.time varsa onun günü
    today = data.current && data.current.time ? String(data.current.time).slice(0, 10) : ord[Math.min(1, ord.length - 1)];
    ord.forEach(function (d) {
      var lead = dayDiff(today, d); if (CFG.leads.indexOf(lead) < 0 || by[d].length < 18) return;
      function col(k) { return (h[k] || []).length ? by[d].map(function (i) { return num(h[k][i]); }).filter(function (x) { return x !== null; }) : []; }
      var t = col('temperature_2m'), p = col('precipitation'), pp = col('precipitation_probability'), gu = col('wind_gusts_10m');
      if (t.length < 18 || p.length < 18) return;
      var s = 0; p.forEach(function (x) { s += x; });
      out.push({ v: VER, id: r2(city.lat) + ',' + r2(city.lon), c: created, d: d, l: lead, tmax: r1(Math.max.apply(null, t)), tmin: r1(Math.min.apply(null, t)), p: r1(s),
        pop: pp.length ? Math.round(Math.max.apply(null, pp)) : null, gust: gu.length >= 18 ? Math.round(Math.max.apply(null, gu)) : null });
    });
    return out;
  }
  // Değişmez ekleme: aynı konum+gün+öngörü süresi için İLK kayıt kalır (üzerine yazılmaz). Sınırlar aşılırsa EN ESKİ geçerlilik günleri atılır.
  function append(log, recs) {
    var out = (Array.isArray(log) ? log : []).slice(), seen = {};
    out.forEach(function (r) { seen[r.id + '|' + r.d + '|' + r.l] = 1; });
    (recs || []).forEach(function (r) { var k = r.id + '|' + r.d + '|' + r.l; if (!seen[k]) { seen[k] = 1; out.push(r); } });
    var cnt = {};
    out.sort(function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : 0; });   // yeni → eski
    out = out.filter(function (r) { cnt[r.id] = (cnt[r.id] || 0) + 1; return cnt[r.id] <= CFG.perCity; }).slice(0, CFG.total);
    return out.sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : a.l - b.l; });
  }

  // ---------- Değerlendirme ----------
  // obs: { 'YYYY-MM-DD': { tmax, tmin, precip, gust } } (ERA5). today: yerel bugün. win: gün (7/30/90).
  function evaluate(log, obsById, today, win) {
    var from = (function () { var t = Date.parse(today + 'T12:00:00Z') - win * 86400000; return new Date(t).toISOString().slice(0, 10); })();
    var latest = (function () { var t = Date.parse(today + 'T12:00:00Z') - CFG.lag * 86400000; return new Date(t).toISOString().slice(0, 10); })();
    var pairs = [];
    (log || []).forEach(function (r) {
      var o = obsById && obsById[r.id] && obsById[r.id][r.d];
      if (!o || r.d < from || r.d > latest || num(o.tmax) === null || num(o.precip) === null) return;
      pairs.push({ l: r.l, f: r, o: o });
    });
    var res = { win: win, n: pairs.length, need: CFG.min[win], enough: pairs.length >= CFG.min[win], byLead: {}, source: 'ERA5 yeniden analiz (istasyon ölçümü değil)' };
    CFG.leads.forEach(function (L) { res.byLead[L] = stats(pairs.filter(function (p) { return p.l === L; })); });
    res.all = stats(pairs);
    return res;
  }
  function stats(ps) {
    var n = ps.length, o = { n: n, temp: null, precip: null, gust: null };
    var te = ps.filter(function (p) { return num(p.f.tmax) !== null && num(p.o.tmax) !== null; }).map(function (p) { return p.f.tmax - p.o.tmax; });
    if (te.length) o.temp = { n: te.length, mae: r1(te.reduce(function (a, x) { return a + Math.abs(x); }, 0) / te.length), bias: r1(te.reduce(function (a, x) { return a + x; }, 0) / te.length) };
    var hit = 0, fa = 0, miss = 0, cn = 0;
    ps.forEach(function (p) { var f = p.f.p >= CFG.wetMm, w = p.o.precip >= CFG.wetMm; if (f && w) hit++; else if (f && !w) fa++; else if (!f && w) miss++; else cn++; });
    o.precip = { hit: hit, falseAlarm: fa, miss: miss, correctNeg: cn, n: n,
      pod: hit + miss >= CFG.minEvents ? r2(hit / (hit + miss)) : null,          // gerçekleşen yağışlı günlerin kaçı önceden görüldü
      far: hit + fa >= CFG.minEvents ? r2(fa / (hit + fa)) : null };            // "yağış var" dediği günlerin kaçı yanlış alarm
    var ge = ps.filter(function (p) { return num(p.f.gust) !== null && num(p.o.gust) !== null; }).map(function (p) { return p.f.gust - p.o.gust; });
    if (ge.length) o.gust = { n: ge.length, mae: r1(ge.reduce(function (a, x) { return a + Math.abs(x); }, 0) / ge.length), bias: r1(ge.reduce(function (a, x) { return a + x; }, 0) / ge.length) };
    return o;
  }
  // Gözlem istenmesi gereken aralık (konum başına): doğrulanabilir en eski–en yeni gün
  function wanted(log, today) {
    var latest = new Date(Date.parse(today + 'T12:00:00Z') - CFG.lag * 86400000).toISOString().slice(0, 10), by = {};
    (log || []).forEach(function (r) { if (r.d <= latest) { var e = by[r.id] = by[r.id] || { from: r.d, to: r.d }; if (r.d < e.from) e.from = r.d; if (r.d > e.to) e.to = r.d; } });
    return by;
  }
  function verifiable(log, today) { var w = wanted(log, today), n = 0; (log || []).forEach(function (r) { if (w[r.id] && r.d <= new Date(Date.parse(today + 'T12:00:00Z') - CFG.lag * 86400000).toISOString().slice(0, 10)) n++; }); return n; }
  function archiveUrl(id, from, to) { var p = id.split(','); return 'https://archive-api.open-meteo.com/v1/archive?latitude=' + p[0] + '&longitude=' + p[1] + '&start_date=' + from + '&end_date=' + to + '&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max&timezone=auto&wind_speed_unit=kmh'; }
  function parseArchive(j) {
    var d = j && j.daily; if (!d || !Array.isArray(d.time)) return null;
    var o = {}; d.time.forEach(function (t, i) { o[t] = { tmax: num(d.temperature_2m_max && d.temperature_2m_max[i]), tmin: num(d.temperature_2m_min && d.temperature_2m_min[i]), precip: num(d.precipitation_sum && d.precipitation_sum[i]), gust: num(d.wind_gusts_10m_max && d.wind_gusts_10m_max[i]) }; });
    return o;
  }

  var pure = { CFG: CFG, snapshot: snapshot, append: append, evaluate: evaluate, stats: stats, wanted: wanted, verifiable: verifiable, archiveUrl: archiveUrl, parseArchive: parseArchive, day0: day0 };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (typeof document === 'undefined') return;

  // ---------- Çalışma zamanı ----------
  var log = null, obsCache = {}, rep = null, busy = false, C = null;
  function rd() { if (log) return log; try { var a = JSON.parse(localStorage.getItem(KEY) || '[]'); log = Array.isArray(a) ? a.filter(function (r) { return r && r.v === VER; }) : []; } catch (e) { log = []; } return log; }
  function wr() { try { localStorage.setItem(KEY, JSON.stringify(log)); } catch (e) { log = log.slice(-Math.floor(log.length / 2)); try { localStorage.setItem(KEY, JSON.stringify(log)); } catch (e2) { /* sorun değil */ } } }
  // Taze (ağdan gelen) veri geldiğinde çağrılır; ağ isteği yapmaz
  function record(city, data) {
    try { var recs = snapshot(city, data, Date.now()); if (!recs.length) return; var before = rd().length; log = append(rd(), recs); if (log.length !== before || recs.length) wr(); } catch (e) { /* kayıt hatası uygulamayı etkilemez */ }
  }
  function today() { return day0(Date.now()); }
  function summaryHtml(ctx) {
    var l = rd(), n = verifiable(l, today()), esc = ctx.esc, m7 = CFG.min[7];
    var b = '<div class="rl-sec"><span>Tahmin geçmişi</span><b>' + l.length + ' kayıt</b></div>';
    if (rep && rep.win) {
      var a = rep.all, lead = rep.byLead;
      b += '<p class="rl-note">Son ' + rep.win + ' gün · ' + rep.n + ' gün karşılaştırıldı · ' + esc(rep.source) + '</p>';
      if (!rep.enough) b += '<p class="rl-note">Yeterli geçmiş veri yok (en az ' + rep.need + ' gün gerekli); oran gösterilmiyor.</p>';
      else {
        b += '<ul class="pol-facts">';
        if (a.temp) b += '<li><span>En yüksek sıcaklık sapması</span><b>ort. ' + String(a.temp.mae).replace('.', ',') + '°C (eğilim ' + (a.temp.bias > 0 ? '+' : '') + String(a.temp.bias).replace('.', ',') + ')</b></li>';
        if (a.precip.pod !== null) b += '<li><span>Yağış isabeti</span><b>' + a.precip.hit + ' / ' + (a.precip.hit + a.precip.miss) + ' yağışlı gün önceden görüldü</b></li>';
        if (a.precip.far !== null) b += '<li><span>Yanlış alarm</span><b>' + a.precip.falseAlarm + ' / ' + (a.precip.hit + a.precip.falseAlarm) + ' yağış tahmini tutmadı</b></li>';
        if (a.precip.miss) b += '<li><span>Kaçırılan yağış</span><b>' + a.precip.miss + ' gün</b></li>';
        if (a.gust) b += '<li><span>Hamle sapması</span><b>ort. ' + String(a.gust.mae).replace('.', ',') + ' km/sa</b></li>';
        CFG.leads.forEach(function (L) { var s = lead[L]; if (s && s.temp && s.n >= 3) b += '<li><span>' + (L === 0 ? 'Aynı gün' : L + ' gün önceden') + '</span><b>sıcaklık ort. ' + String(s.temp.mae).replace('.', ',') + '°C · ' + s.n + ' gün</b></li>'; });
        b += '</ul>';
      }
    } else if (n >= m7) b += '<button type="button" class="rl-btn" data-tk="report">Son 30 günlük raporu hazırla</button>';
    else b += '<p class="rl-note">Doğruluk raporu için veri toplanıyor (' + n + ' / ' + m7 + ' doğrulanabilir gün). Başarı yüzdesi yeterli geçmiş oluşmadan gösterilmez. Gözlem kaynağı ERA5 yeniden analizidir, istasyon ölçümü değildir.</p>';
    return b;
  }
  function report(ctx, win) {
    if (busy || navigator.onLine === false) return Promise.resolve();
    var l = rd(), w = wanted(l, today()), ids = Object.keys(w); if (!ids.length) return Promise.resolve();
    busy = true;
    return Promise.all(ids.slice(0, 3).map(function (id) {
      var e = w[id], key = id + '|' + e.from + '|' + e.to; if (obsCache[key]) return Promise.resolve([id, obsCache[key]]);
      return fetch(archiveUrl(id, e.from, e.to)).then(function (r) { if (!r.ok) throw new Error('http'); return r.json(); }).then(function (j) { var o = parseArchive(j); if (o) obsCache[key] = o; return [id, o]; }, function () { return [id, null]; });
    })).then(function (rs) {
      busy = false; var obs = {}; rs.forEach(function (x) { if (x[1]) obs[x[0]] = x[1]; });
      rep = evaluate(l, obs, today(), win || 30); if (g.HDReliab && g.HDReliab.refresh) g.HDReliab.refresh();
    }).catch(function () { busy = false; });
  }
  g.HDTrack = {
    init: function (ctx) { C = ctx; document.addEventListener('click', function (e) { var t = e.target.closest && e.target.closest('[data-tk]'); if (t) report(C, 30); }); },
    record: record, summaryHtml: summaryHtml, report: report, _pure: pure, _log: function () { return rd(); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
