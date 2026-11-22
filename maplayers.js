/* Map v2 — harita katmanlarının SAF hesap tarafı (DOM/MapLibre yok; Node'da test edilir).
   KAYNAKLAR VE SINIRLAR (dürüst özet):
   • Radar: RainViewer ücretsiz "Weather Maps" karoları. 1 Ocak 2026'dan beri yalnızca "Universal Blue" renk şeması, en çok 7. seviye, GELECEK (nowcast)
     YOK, IP başına dakikada 100 istek. Bu yüzden radar yalnızca GEÇMİŞ 2 saattir ve renkleri API'nin verdiğidir (yeniden boyanmaz).
   • Sıcaklık / yağış tahmini / rüzgâr / bulut / basınç: Open-Meteo bir NOKTA API'sidir; hazır alan karosu yoktur. Görünüm için seyrek bir enlem-boylam
     ızgarası (en çok ~40 nokta, TEK toplu istek) sorgulanır ve noktalar arası YUMUŞAK ARA DEĞERLEME (bikübik) ile sürekli bir alan olarak çizilir.
     Bu bir model tahmin alanıdır; ölçüm ya da yüksek çözünürlüklü model çıktısı değildir. Izobar ÇİZİLMEZ.
   • Tek istek ilkesi: tüm katmanlar ve tüm saatler (Şimdi … +24 sa) AYNI yanıttan beslenir; katman ya da saat değiştirmek ağ isteği yapmaz. */
'use strict';
(function (g) {
  var API_FORECAST = 'https://api.open-meteo.com/v1/forecast';

  var CFG = {
    hours: 25,                         // Şimdi + 24 saat (tek yanıtta; zaman çizgisi bunlardan beslenir)
    wxTtl: 10 * 60 * 1000,             // hava paketi önbelleği
    cacheMax: 700,                     // bellek tavanı (kayıt başına ~1,5 KB)
    maxNodes: 40,                      // tek istekte en çok ızgara noktası (Open-Meteo çağrı ağırlığı = nokta sayısı)
    maxPoints: 52,                     // ızgara + şehir/favori/konum
    steps: [64, 32, 16, 8, 4, 2, 1, 0.5, 0.25, 0.125, 0.0625, 0.03125],   // ızgara aralıkları (derece): dünya ızgarasına hizalı → kaydırınca düğümler yeniden kullanılır
    tapSnap: 0.05,                     // dokunulan nokta bu ızgaraya yuvarlanır (≈5 km): yakın dokunuşlar aynı önbellek girişini paylaşır
    pointKeyDigits: 3,
    radarMaxZoomFallback: 6,           // RainViewer 512 px karolarında kesin bilinen en yüksek seviye; 7 çalışma anında yoklanır
    radarMaxZoomWanted: 7,
    radarOpacity: 0.72,                // ekran görüntüsü karşılaştırmasıyla seçildi (bkz. rapor); etiketler radarın üstünde kalır
    radarSmooth: 0                     // RainViewer "smooth": 0 = ham, 1 = bulanıklaştırılmış (bulanık mavi lekelerin ana nedeni)
  };

  var HOURLY = ['temperature_2m', 'precipitation', 'cloud_cover', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m'];

  // Alt şerit sırası (istek): Sıcaklık · Radar · Yağış · Rüzgâr · Bulut · Basınç
  var LAYERS = [
    { id: 'temp', label: 'Sıcaklık', aria: 'Sıcaklık katmanı', kind: 'field', field: 'temperature_2m', unit: '°C', src: 'Open-Meteo',
      note: 'Open-Meteo model tahmini; seyrek noktalar arası yumuşatılmış alan.' },
    { id: 'radar', label: 'Radar', aria: 'Radar katmanı', kind: 'radar', unit: '', src: 'RainViewer',
      note: 'Geçmiş 2 saat gözlenen yağış (RainViewer). Tahmin değildir.' },
    { id: 'precip', label: 'Yağış', aria: 'Yağış tahmini katmanı', kind: 'field', field: 'precipitation', unit: 'mm/sa', src: 'Open-Meteo',
      note: 'Open-Meteo yağış tahmini (mm/sa). Radar gözlemi değildir.' },
    { id: 'wind', label: 'Rüzgâr', aria: 'Rüzgâr katmanı', kind: 'field', field: 'wind_speed_10m', unit: 'km/sa', src: 'Open-Meteo',
      note: 'Open-Meteo 10 m rüzgâr: renk hızı, ok gittiği yönü gösterir.' },
    { id: 'cloud', label: 'Bulut', aria: 'Bulutluluk katmanı', kind: 'field', field: 'cloud_cover', unit: '%', src: 'Open-Meteo',
      note: 'Open-Meteo toplam bulut örtüsü tahmini.' },
    { id: 'pressure', label: 'Basınç', aria: 'Basınç katmanı', kind: 'field', field: 'pressure_msl', unit: 'hPa', src: 'Open-Meteo',
      note: 'Deniz seviyesi basıncı (hPa). İzobar çizilmez.' }
  ];
  function layer(id) { for (var i = 0; i < LAYERS.length; i++) if (LAYERS[i].id === id) return LAYERS[i]; return null; }
  function isField(id) { var l = layer(id); return !!l && l.kind === 'field'; }

  function num(v) { return typeof v === 'number' && isFinite(v); }
  function validLL(lat, lon) { return num(lat) && num(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180; }
  function fix(v, d) { return Number(v).toFixed(d); }
  function keyOf(lat, lon, digits) { var d = digits == null ? CFG.pointKeyDigits : digits; return fix(lat, d) + ',' + fix(lon, d); }
  function snap(v, step) { var s = step || CFG.tapSnap; return Math.round(Math.round(v / s) * s * 1e4) / 1e4; }
  function snapPoint(lat, lon) { return { lat: snap(Math.max(-85, Math.min(85, lat))), lon: snap(Math.max(-180, Math.min(180, lon))) }; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  // ---------- Izgara ----------
  // Görünür sınırlar (+1 hücre kenar payı) için dünyaya hizalı enlem/boylam ızgarası; düğüm sayısı maxNodes'u aşmayacak en ince aralık seçilir.
  function latticeFor(b, maxN) {
    if (!b || !num(b.south) || !num(b.north) || !num(b.west) || !num(b.east)) return null;
    var limit = maxN || CFG.maxNodes, s0 = clamp(b.south, -85, 85), n0 = clamp(b.north, -85, 85), w0 = b.west, e0 = b.east, span = e0 - w0;
    if (s0 > n0) return null;
    if (span < 0) span += 360;                                // tarih çizgisini aşan görünüm
    if (span >= 360) { w0 = -180; e0 = 180; } else { w0 = ((w0 + 180) % 360 + 360) % 360 - 180; e0 = w0 + span; }   // boylam [-180,180)'e sarılır, doğu sürekli artar
    var k, r = null;
    function build(st) {
      var la0 = Math.max(Math.floor(s0 / st) * st - st, -90), la1 = Math.min(Math.ceil(n0 / st) * st + st, 90), lo0 = Math.floor(w0 / st) * st - st, lo1 = Math.ceil(e0 / st) * st + st;
      return { st: st, la0: la0, la1: la1, lo0: lo0, lo1: lo1, rows: Math.round((la1 - la0) / st) + 1, cols: Math.round((lo1 - lo0) / st) + 1 };
    }
    for (k = CFG.steps.length - 1; k >= 0; k--) {             // en ince aralıktan başla; düğüm sayısı sınırı aşmayan İLK (en ince) aralığı seç
      var c = build(CFG.steps[k]);
      if (c.rows * c.cols <= limit) { r = c; break; }
    }
    if (!r) r = build(CFG.steps[0]);
    var lats = [], lons = [], i, j;
    for (i = 0; i < r.rows; i++) lats.push(round6(r.la1 - i * r.st));        // kuzeyden güneye
    for (j = 0; j < r.cols; j++) { var lo = r.lo0 + j * r.st; lons.push(round6(lo > 180 ? lo - 360 : lo < -180 ? lo + 360 : lo)); }
    var nodes = [];
    for (i = 0; i < r.rows; i++) for (j = 0; j < r.cols; j++) nodes.push({ i: i, j: j, lat: lats[i], lon: lons[j], key: keyOf(lats[i], lons[j]) });
    return { step: r.st, rows: r.rows, cols: r.cols, lats: lats, lons: lons, lonStart: r.lo0, nodes: nodes,
             bounds: { north: lats[0], south: lats[r.rows - 1], west: r.lo0, east: r.lo0 + (r.cols - 1) * r.st } };
  }
  function round6(v) { return Math.round(v * 1e6) / 1e6; }

  // ---------- İstek ----------
  function coords(points) {
    return 'latitude=' + points.map(function (p) { return fix(p.lat, 4); }).join(',') + '&longitude=' + points.map(function (p) { return fix(p.lon, 4); }).join(',');
  }
  // 6 saatlik değişken (≤10) ve ≤14 gün: Open-Meteo çağrı ağırlığı = nokta sayısı
  function wxUrl(points) {
    return API_FORECAST + '?' + coords(points) + '&hourly=' + HOURLY.join(',') + '&forecast_hours=' + CFG.hours + '&timezone=auto&wind_speed_unit=kmh';
  }
  function callWeight(nPoints) { return nPoints; }

  // ---------- Yanıt ayrıştırma ----------
  function asArray(j) { return Array.isArray(j) ? j : (j && typeof j === 'object' ? [j] : []); }
  // Tek nokta kaydı: { t, off, e0 (time[0]'ın UTC ms'i), n, v: {alan: [değerler]} } ; geçersiz sayı → null (uydurma yok)
  function parseOne(item, now) {
    if (!item || !item.hourly || !item.hourly.time || !item.hourly.time.length) return null;
    var hr = item.hourly, off = num(item.utc_offset_seconds) ? item.utc_offset_seconds : 0, n = hr.time.length, v = {}, any = false;
    var e0 = Date.parse(String(hr.time[0]) + ':00Z');
    if (!isFinite(e0)) return null;
    HOURLY.forEach(function (f) {
      var a = hr[f]; if (!Array.isArray(a)) return;
      var out = [], i, ok = 0;
      for (i = 0; i < n; i++) { var x = a[i]; out.push(num(x) ? x : null); if (num(x)) ok++; }
      if (ok) { v[f] = out; any = true; }
    });
    return any ? { t: now || Date.now(), off: off, e0: e0 - off * 1000, n: n, v: v } : null;
  }
  function parseBundle(json, points, now) {
    var arr = asArray(json), out = {};
    if (arr.length !== points.length) return out;           // eşleme güvenilmezse HİÇBİR değer yazılmaz
    points.forEach(function (p, i) { var r = parseOne(arr[i], now); if (r) out[p.key] = r; });
    return out;
  }

  // Zaman: adım s → UTC saat başı T0 + s saat. T0 = şimdi'nin saat başı (UTC'de saat başı = yerelde de saat başı; ofsetler tam saat/yarım saat olabilir → kayıt başına e0 ile hizalanır)
  function hourStart(nowMs) { return Math.floor(nowMs / 3600000) * 3600000; }
  function indexAt(rec, T) {
    if (!rec) return -1;
    var i = Math.round((T - rec.e0) / 3600000);
    return i >= 0 && i < rec.n ? i : -1;
  }
  function valueAt(rec, field, T) {
    if (!rec || !rec.v[field]) return null;
    var i = indexAt(rec, T); if (i < 0) return null;
    var x = rec.v[field][i]; return num(x) ? x : null;
  }
  function localClock(T, off) { var d = new Date(T + (off || 0) * 1000); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  // ---------- Önbellek ----------
  function cacheNew() { return { m: {}, n: 0 }; }
  function fresh(rec, now) { return !!rec && (now - rec.t) < CFG.wxTtl; }
  function cachePut(c, key, rec) {
    if (!(key in c.m)) c.n++;
    c.m[key] = rec;
    if (c.n > CFG.cacheMax) {                                  // en eski kayıtlar atılır (bellek sızıntısı olmasın)
      var ks = Object.keys(c.m).sort(function (a, b) { return c.m[a].t - c.m[b].t; }), drop = c.n - CFG.cacheMax + Math.ceil(CFG.cacheMax * 0.1), i;
      for (i = 0; i < drop && i < ks.length; i++) { delete c.m[ks[i]]; c.n--; }
    }
  }
  function missing(c, nodes, now) { return nodes.filter(function (p) { return !fresh(c.m[p.key], now); }); }
  // Çevrimdışı: eski kayıt da kullanılabilir ama "güncel" sayılmaz (arayüz yaşını gösterir)
  function newest(c, nodes) { var t = 0; nodes.forEach(function (p) { var r = c.m[p.key]; if (r && r.t > t) t = r.t; }); return t; }

  // ---------- Alan (ızgara) ----------
  // lat.rows × lat.cols değer dizisi; veri olmayan düğümler komşu ortalamasıyla doldurulur (yarıdan fazlası yoksa null)
  function gridValues(lat, cache, field, T) {
    var N = lat.rows * lat.cols, a = new Float32Array(N), have = 0, i, j, k;
    for (k = 0; k < N; k++) { var v = valueAt(cache.m[lat.nodes[k].key], field, T); if (v == null) a[k] = NaN; else { a[k] = v; have++; } }
    if (have < N * 0.5 || have === 0) return null;
    var guard = 0;
    while (have < N && guard++ < 6) {                           // eksikleri komşu ortalamasıyla doldur
      var b = new Float32Array(a);
      for (i = 0; i < lat.rows; i++) for (j = 0; j < lat.cols; j++) {
        k = i * lat.cols + j; if (a[k] === a[k]) continue;
        var s = 0, c = 0, di, dj;
        for (di = -1; di <= 1; di++) for (dj = -1; dj <= 1; dj++) {
          var ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= lat.rows || jj >= lat.cols) continue;
          var q = a[ii * lat.cols + jj]; if (q === q) { s += q; c++; }
        }
        if (c) { b[k] = s / c; have++; }
      }
      a = b;
    }
    var mn = Infinity, mx = -Infinity; for (k = 0; k < N; k++) if (a[k] === a[k]) { if (a[k] < mn) mn = a[k]; if (a[k] > mx) mx = a[k]; }
    return { a: a, rows: lat.rows, cols: lat.cols, min: mn, max: mx, complete: have >= N };
  }
  function cr(p0, p1, p2, p3, t) {                              // Catmull-Rom
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  }
  function at(G, i, j) { i = i < 0 ? 0 : i >= G.rows ? G.rows - 1 : i; j = j < 0 ? 0 : j >= G.cols ? G.cols - 1 : j; var x = G.a[i * G.cols + j]; return x === x ? x : 0; }
  // Kesirli (fi, fj) indeksinde bikübik değer; aşım (overshoot) ızgara min/max'ına kırpılır
  function bicubic(G, fi, fj) {
    var i0 = Math.floor(fi), j0 = Math.floor(fj), ti = fi - i0, tj = fj - j0, rowv = [], r, c;
    for (r = -1; r <= 2; r++) rowv.push(cr(at(G, i0 + r, j0 - 1), at(G, i0 + r, j0), at(G, i0 + r, j0 + 1), at(G, i0 + r, j0 + 2), tj));
    var v = cr(rowv[0], rowv[1], rowv[2], rowv[3], ti);
    return v < G.min ? G.min : v > G.max ? G.max : v;
  }
  function merc(latDeg) { var p = clamp(latDeg, -85.05, 85.05) * Math.PI / 180; return Math.log(Math.tan(Math.PI / 4 + p / 2)); }
  function unmerc(y) { return (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180 / Math.PI; }
  function fracIndex(lat, la, lo) {                             // coğrafi konum → kesirli (satır, sütun)
    return { fi: (lat.lats[0] - la) / lat.step, fj: (lo - lat.lonStart) / lat.step };
  }
  function wrapLon(lo, lat) { var x = lo; while (x < lat.lonStart) x += 360; while (x > lat.lonStart + (lat.cols - 1) * lat.step + 180) x -= 360; return x; }
  function sampleAt(lat, G, la, lo) {
    var f = fracIndex(lat, clamp(la, lat.lats[lat.rows - 1], lat.lats[0]), wrapLon(lo, lat));
    return bicubic(G, clamp(f.fi, 0, G.rows - 1), clamp(f.fj, 0, G.cols - 1));
  }

  // ---------- Renk skalaları ----------
  // [değer, [r,g,b,a(0-255)]]; alan yoğunluğa göre saydam kalır (harita etiketleri/yollar okunur)
  var STOPS = {
    temp: [[-30, [92, 70, 190, 190]], [-20, [96, 100, 214, 190]], [-10, [74, 144, 217, 190]], [0, [94, 200, 229, 190]], [8, [95, 211, 161, 190]], [15, [181, 221, 90, 190]],
           [22, [255, 210, 63, 195]], [28, [255, 154, 60, 200]], [34, [240, 86, 58, 205]], [40, [179, 32, 42, 210]], [48, [120, 20, 70, 215]]],
    wind: [[0, [200, 230, 245, 70]], [10, [120, 205, 225, 130]], [20, [92, 200, 150, 160]], [30, [200, 225, 90, 175]], [45, [255, 200, 60, 190]],
           [60, [255, 130, 50, 200]], [80, [235, 60, 70, 210]], [110, [160, 40, 140, 220]]],
    precip: [[0, [180, 160, 255, 0]], [0.1, [196, 178, 255, 90]], [0.5, [150, 130, 245, 150]], [1, [112, 100, 235, 175]], [2.5, [90, 60, 215, 195]],
             [5, [150, 50, 200, 205]], [10, [205, 50, 160, 215]], [20, [235, 60, 90, 225]], [40, [255, 130, 60, 235]]],
    cloud: [[0, [255, 255, 255, 0]], [20, [240, 244, 250, 40]], [45, [214, 222, 236, 105]], [70, [180, 192, 214, 150]], [90, [140, 154, 182, 185]], [100, [110, 124, 152, 205]]],
    pressure: [[975, [106, 76, 190, 190]], [990, [74, 130, 217, 185]], [1000, [94, 200, 229, 180]], [1010, [120, 214, 160, 175]], [1018, [220, 226, 130, 175]],
               [1026, [255, 190, 90, 190]], [1036, [235, 100, 70, 200]], [1050, [160, 40, 70, 210]]]
  };
  function stopsFor(id) { return STOPS[id] || null; }
  function lerpStops(stops, v) {
    if (v <= stops[0][0]) return stops[0][1].slice();
    var last = stops[stops.length - 1]; if (v >= last[0]) return last[1].slice();
    for (var i = 1; i < stops.length; i++) if (v <= stops[i][0]) {
      var a = stops[i - 1], b = stops[i], t = (v - a[0]) / (b[0] - a[0]);
      return [0, 1, 2, 3].map(function (k) { return Math.round(a[1][k] + (b[1][k] - a[1][k]) * t); });
    }
    return last[1].slice();
  }
  function colorAt(id, v) { var s = STOPS[id]; return s ? lerpStops(s, v) : [0, 0, 0, 0]; }
  function css(c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; }
  function tempColor(t) { return css(lerpStops(STOPS.temp, t)); }
  function lum(c) { return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255; }

  // Bir ızgaranın RGBA görüntüsü (W×H). Satırlar Web Mercator'a göre hizalıdır (MapLibre image kaynağı mercator'da doğrusal gerer).
  function render(id, lat, G, maxSide) {
    var stops = STOPS[id]; if (!stops || !G) return null;
    var b = lat.bounds, mN = merc(b.north), mS = merc(b.south), spanX = (b.east - b.west) * Math.PI / 180, spanY = mN - mS;
    var side = maxSide || 192, w, h;
    if (spanX >= spanY) { w = side; h = Math.max(8, Math.round(side * spanY / spanX)); } else { h = side; w = Math.max(8, Math.round(side * spanX / spanY)); }
    // renk arama tablosu (LUT): değer aralığı → RGBA
    var lo = stops[0][0], hi = stops[stops.length - 1][0], LUTN = 512, lut = new Uint8ClampedArray(LUTN * 4), q;
    for (q = 0; q < LUTN; q++) { var c = lerpStops(stops, lo + (hi - lo) * q / (LUTN - 1)); lut[q * 4] = c[0]; lut[q * 4 + 1] = c[1]; lut[q * 4 + 2] = c[2]; lut[q * 4 + 3] = c[3]; }
    var data = new Uint8ClampedArray(w * h * 4), x, y;
    var rowFi = new Float32Array(h);
    for (y = 0; y < h; y++) { var la = unmerc(mN - spanY * (y + 0.5) / h); rowFi[y] = clamp((lat.lats[0] - la) / lat.step, 0, G.rows - 1); }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var fj = clamp(((x + 0.5) / w) * (G.cols - 1), 0, G.cols - 1);
      var v = bicubic(G, rowFi[y], fj), idx = Math.round((clamp(v, lo, hi) - lo) / (hi - lo) * (LUTN - 1)) * 4, o = (y * w + x) * 4;
      data[o] = lut[idx]; data[o + 1] = lut[idx + 1]; data[o + 2] = lut[idx + 2]; data[o + 3] = lut[idx + 3];
    }
    return { w: w, h: h, data: data, coordinates: [[b.west, b.north], [b.east, b.north], [b.east, b.south], [b.west, b.south]] };
  }

  // ---------- Rüzgâr okları ----------
  var DIRS = ['kuzey', 'kuzeydoğu', 'doğu', 'güneydoğu', 'güney', 'güneybatı', 'batı', 'kuzeybatı'];
  var DIR_ABBR = ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'];
  var DIR_SUF = ['den', 'dan', 'dan', 'dan', 'den', 'dan', 'dan', 'dan'];
  function dirIndex(deg) { return Math.round((((deg % 360) + 360) % 360) / 45) % 8; }
  function windAbbr(deg) { return DIR_ABBR[dirIndex(deg)]; }
  function windFromText(deg) { var i = dirIndex(deg), d = DIRS[i]; return d.charAt(0).toLocaleUpperCase('tr') + d.slice(1) + DIR_SUF[i]; }
  function arrowDeg(deg) { return (((deg + 180) % 360) + 360) % 360; }    // meteorolojik yön "geldiği yön"; ok gittiği yönü gösterir
  // Izgara düğümlerinden (≤ maxNodes) ok listesi: görünür alana yakın düğümler
  function windArrows(lat, cache, T, view) {
    var out = [];
    lat.nodes.forEach(function (n) {
      if (view && (n.lat < view.south - lat.step || n.lat > view.north + lat.step)) return;
      var rec = cache.m[n.key], sp = valueAt(rec, 'wind_speed_10m', T), d = valueAt(rec, 'wind_direction_10m', T);
      if (sp == null || d == null) return;
      out.push({ lat: n.lat, lon: n.lon, speed: sp, rot: arrowDeg(d), key: n.key });
    });
    return out;
  }

  // Ekran ızgarasındaki noktalar için ok listesi: u/v bileşenleri ızgaradan bikübik örneklenir (yön 0/360 sınırında bozulmaz).
  function windArrowsAt(lat, cache, T, pts) {
    var S = gridValues(lat, cache, 'wind_speed_10m', T), D = gridValues(lat, cache, 'wind_direction_10m', T), out = [], k;
    if (!S || !D) return out;
    var U = { rows: S.rows, cols: S.cols, a: new Float32Array(S.a.length) }, V = { rows: S.rows, cols: S.cols, a: new Float32Array(S.a.length) };
    for (k = 0; k < S.a.length; k++) { var r = D.a[k] * Math.PI / 180; U.a[k] = -S.a[k] * Math.sin(r); V.a[k] = -S.a[k] * Math.cos(r); }   // "geldiği yön" -> akış vektörü
    (pts || []).forEach(function (p) {
      var u = sampleAt(lat, U, p.lat, p.lon), v = sampleAt(lat, V, p.lat, p.lon), sp = Math.sqrt(u * u + v * v);
      var to = (Math.atan2(u, v) * 180 / Math.PI + 360) % 360;                 // gittiği yön (kuzey=0, saat yönü)
      out.push({ lat: p.lat, lon: p.lon, speed: sp, rot: to });
    });
    return out;
  }

  // ---------- Lejant ----------
  function legend(id) {
    var s = STOPS[id], L = layer(id); if (!s || !L) return null;
    var ticks;
    if (id === 'temp') ticks = [-20, -10, 0, 10, 20, 30, 40];
    else if (id === 'wind') ticks = [0, 20, 40, 60, 80, 100];
    else if (id === 'precip') ticks = [0.1, 0.5, 1, 2.5, 5, 10, 20];
    else if (id === 'cloud') ticks = [0, 25, 50, 75, 100];
    else ticks = [980, 1000, 1010, 1020, 1030, 1040];
    var lo = ticks[0], hi = ticks[ticks.length - 1], warp = id === 'precip';          // yağışta düşük değerler okunsun diye karekök ölçek
    function pos(v) { var x = (v - lo) / (hi - lo); return Math.round((warp ? Math.sqrt(x) : x) * 1000) / 10; }
    var g = [], u, N = 14;
    for (u = 0; u <= N; u++) { var f = u / N, v = lo + (hi - lo) * (warp ? f * f : f), c = lerpStops(s, v); g.push(css(c) + ' ' + Math.round(f * 1000) / 10 + '%'); }
    return { id: id, unit: L.unit, ticks: ticks, pos: ticks.map(pos), css: 'linear-gradient(90deg,' + g.join(',') + ')' };
  }

  // ---------- Zaman çizgisi ----------
  function relLabel(rel) { return rel === 0 ? 'Şimdi' : '−' + Math.abs(rel) + ' dk'; }
  // Radar kareleri (RainViewer past): [{time,path}] → [{label, tick:'major'|'minor', clock}]
  function radarFrames(past) {
    var ok = (past || []).filter(function (f) { return f && num(f.time) && typeof f.path === 'string' && f.path.charAt(0) === '/' && f.path.indexOf('..') < 0; });
    if (!ok.length) return [];
    var last = ok[ok.length - 1].time;
    return ok.map(function (f, i) {
      var rel = Math.round((f.time - last) / 600) * 10;
      return { id: 'rv' + i, time: f.time, path: f.path, rel: rel, label: relLabel(rel), major: rel % 30 === 0, added: false };
    });
  }
  function radarItems(frames, offsetSec) {
    return frames.map(function (f) { return { label: f.label, major: f.major || f.rel === 0, sub: localClock(f.time * 1000, offsetSec) }; });
  }
  // Tahmin saatleri: 0 = Şimdi, sonra 1..N saat; etiket yerel saat (konum ofseti)
  function forecastItems(T0, offsetSec, n) {
    var out = [], i;
    for (i = 0; i < (n || CFG.hours); i++) {
      var clock = localClock(T0 + i * 3600000, offsetSec);
      out.push({ label: i === 0 ? 'Şimdi' : clock, major: i % 6 === 0, sub: i === 0 ? clock : (i === 1 ? '+1 sa' : '+' + i + ' sa') });
    }
    return out;
  }
  // Dokunma/sürükleme konumu → kare indeksi (n öğe, genişlik w, x ∈ [0,w])
  function idxFromX(x, w, n) { if (n <= 1 || w <= 0) return 0; return clamp(Math.round(x / w * (n - 1)), 0, n - 1); }
  function xFromIdx(i, n) { return n <= 1 ? 0 : i / (n - 1); }

  // ---------- Etiket/biçim ----------
  function dg(n) { var x = Math.round(n); if (x === 0) x = 0; return (x < 0 ? '−' + (-x) : x) + '°'; }
  function mm(n) { var r = Math.round(n * 10) / 10; return String(r).replace('.', ','); }
  function pressureWord(h) { return h < 1005 ? 'Alçak' : h > 1020 ? 'Yüksek' : 'Normal'; }
  // Katman değerinin biçimli metni (kart/rozet): { v, unit, text }
  function fmt(id, v) {
    if (v == null) return null;
    if (id === 'temp') return { text: dg(v) + 'C', big: dg(v) + 'C' };
    if (id === 'wind') return { text: Math.round(v) + ' km/sa' };
    if (id === 'precip') return { text: mm(v) + ' mm/sa' };
    if (id === 'cloud') return { text: '%' + Math.round(v) };
    if (id === 'pressure') return { text: Math.round(v) + ' hPa' };
    return null;
  }

  var api = {
    CFG: CFG, HOURLY: HOURLY, LAYERS: LAYERS, layer: layer, isField: isField,
    keyOf: keyOf, snap: snap, snapPoint: snapPoint, latticeFor: latticeFor, wxUrl: wxUrl, callWeight: callWeight,
    parseOne: parseOne, parseBundle: parseBundle, asArray: asArray, hourStart: hourStart, indexAt: indexAt, valueAt: valueAt, localClock: localClock,
    cacheNew: cacheNew, fresh: fresh, cachePut: cachePut, missing: missing, newest: newest,
    gridValues: gridValues, bicubic: bicubic, sampleAt: sampleAt, render: render, merc: merc, unmerc: unmerc,
    stopsFor: stopsFor, colorAt: colorAt, tempColor: tempColor, lum: lum, legend: legend,
    windArrows: windArrows, windArrowsAt: windArrowsAt, windAbbr: windAbbr, windFromText: windFromText, arrowDeg: arrowDeg,
    radarFrames: radarFrames, radarItems: radarItems, forecastItems: forecastItems, idxFromX: idxFromX, xFromIdx: xFromIdx, relLabel: relLabel,
    dg: dg, mm: mm, pressureWord: pressureWord, fmt: fmt
  };
  g.MapLayers = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
