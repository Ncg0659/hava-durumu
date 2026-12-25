'use strict';
(function () {
  // ---------- Ayarlar ----------
  var API_FORECAST = 'https://api.open-meteo.com/v1/forecast';
  var API_GEO = 'https://geocoding-api.open-meteo.com/v1/search';
  var API_AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality';
  var DEFAULT_CITY = { name: 'İstanbul', admin: 'İstanbul', country: 'Türkiye', lat: 41.0138, lon: 28.9497 };
  var FAV_KEY = 'hd2:favs';
  var LAST_KEY = 'hd2:last', MANUAL_KEY = 'hd2:manual';   // MANUAL_KEY: kullanıcı kendi şehrini seçti, açılışta GPS bunu ezmez
  var WX_KEY = 'hd2:wx';          // çevrimdışı için son başarılı hava verisi (en fazla WX_MAX şehir)
  var WX_MAX = 6;
  var WX_MAX_AGE = 14 * 24 * 3600 * 1000; // 0.9.1: çevrimdışıyken son başarılı veri 14 güne kadar 'eski veri' uyarısıyla gösterilir (taze sayılma eşikleri ayrıdır: FRESH_MS, SWITCH_CACHE_MAX)
  var MAX_FAVS = 12;
  var reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduceMotion() { return !!(reduceMQ && reduceMQ.matches); }
  var LOW_POWER = (navigator.hardwareConcurrency || 8) <= 4; // zayıf cihazlarda daha az parçacık
  // Açılış ölçümü: performance.mark ile
  function mark(n) { try { performance.mark('hd:' + n); } catch (e) { /* önemli değil */ } }
  mark('boot');
  var MIN_SPLASH = 300;        // açılış ekranı en az bu kadar (ms) görünür; hazırsa fazla beklenmez
  var SWITCH_CACHE_MAX = 3 * 3600 * 1000;   // şehir değişiminde bu kadar yeni önbellek anında gösterilir (arkada yenilenir)
  // Saatlik ayrıntı paneli için ek değişkenler AYNI istekte gelir (ek istek yok). Model bir değişkeni vermezse dizi null/eksik kalır; panel o kartı gizler.
  var HOURLY_VARS = 'temperature_2m,apparent_temperature,weather_code,precipitation_probability,precipitation,rain,snowfall,is_day,relative_humidity_2m,dew_point_2m,pressure_msl,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,' +
    'wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index,cape,lifted_index,convective_inhibition,freezing_level_height';
  var HOURLY_SAFE = 'temperature_2m,apparent_temperature,weather_code,precipitation_probability,precipitation,is_day,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index';   // 400 durumunda yedek
  var PAST_KEEP_H = 24;   // bugünden önce saklanan saat sayısı: 12 saatlik basınç değişimi + 'dünkü aynı saat' karşılaştırması + son 24 saat yağış toplamı
  // past_days=1 ile gelen dünkü günü kırp: günlük diziler eskisi gibi bugünle başlar; saatlik dizilerde yalnızca son 12 saat kalır (yerel saat dizgesi, saat dilimi dönüşümü yok)
  function normalizeFc(d) {
    if (!d || !d.current || !d.hourly || !d.hourly.time || !d.daily || !d.daily.time) return d;
    var today = d.current.time.slice(0, 10), k = d.hourly.time.findIndex(function (t) { return t.slice(0, 10) === today; });
    if (k > PAST_KEEP_H) { Object.keys(d.hourly).forEach(function (key) { if (Array.isArray(d.hourly[key])) d.hourly[key] = d.hourly[key].slice(k - PAST_KEEP_H); }); }
    var j = d.daily.time.indexOf(today);
    if (j > 0) Object.keys(d.daily).forEach(function (key) { if (Array.isArray(d.daily[key])) d.daily[key] = d.daily[key].slice(j); });
    return d;
  }
  var FRESH_MS = 10 * 60000;   // bu kadar yeni önbellek varsa ağ beklenmeden hemen gösterilir
  var COLD_TIMEOUT = 8000;     // soğuk açılışta ağ bu kadar yanıt vermezse önbelleğe/hata mesajına geçilir
  var boot = { motion: false, needle: false, firstTheme: true };

  // ---------- Kısa yardımcılar ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function round(n) { var r = Math.round(n); return r === 0 ? 0 : r; }
  function num(n) { var r = round(n); return r < 0 ? '−' + (-r) : String(r); } // gerçek eksi işareti
  function deg(n) { return num(n) + '°'; }
  function r1(n) { return Math.round(n * 10) / 10; }
  var lastRaw = {};   // son okunan/yazılan metin: aynı değer tekrar yazılmaz
  function store(key, value) {
    try {
      if (value === undefined) { var raw = localStorage.getItem(key); lastRaw[key] = raw; return raw ? JSON.parse(raw) : null; }
      var txt = JSON.stringify(value);
      if (lastRaw[key] === txt) return null;
      localStorage.setItem(key, txt); lastRaw[key] = txt;
    } catch (e) { /* özel pencere vb. durumlarda sessizce devam et */ }
    return null;
  }
  function idle(fn, ms) { if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: ms || 300 }); else setTimeout(fn, 0); }

  // ---------- Hava durumu kodları (WMO) ----------
  var WMO = {
    0: ['Açık', 'clear', 'clear'], 1: ['Çoğunlukla açık', 'clear', 'clear'],
    2: ['Parçalı bulutlu', 'partly', 'cloud'], 3: ['Kapalı', 'overcast', 'cloud'],
    45: ['Sisli', 'fog', 'fog'], 48: ['Kırağılı sis', 'fog', 'fog'],
    51: ['Hafif çise', 'drizzle', 'rain'], 53: ['Çise', 'drizzle', 'rain'], 55: ['Yoğun çise', 'drizzle', 'rain'],
    56: ['Donan çise', 'sleet', 'rain'], 57: ['Yoğun donan çise', 'sleet', 'rain'],
    61: ['Hafif yağmur', 'rain', 'rain'], 63: ['Yağmur', 'rain', 'rain'], 65: ['Şiddetli yağmur', 'heavy', 'rain'],
    66: ['Donan yağmur', 'sleet', 'rain'], 67: ['Şiddetli donan yağmur', 'sleet', 'rain'],
    71: ['Hafif kar', 'snow', 'snow'], 73: ['Kar', 'snow', 'snow'], 75: ['Yoğun kar', 'snow', 'snow'], 77: ['Kar taneleri', 'snow', 'snow'],
    80: ['Hafif sağanak', 'showers', 'rain'], 81: ['Sağanak', 'showers', 'rain'], 82: ['Şiddetli sağanak', 'heavy', 'rain'],
    85: ['Hafif kar sağanağı', 'snow', 'snow'], 86: ['Kar sağanağı', 'snow', 'snow'],
    95: ['Gök gürültülü fırtına', 'storm', 'storm'], 96: ['Dolulu fırtına', 'storm', 'storm'], 99: ['Şiddetli dolulu fırtına', 'storm', 'storm']
  };
  function describe(code, isDay) {
    var w = WMO[code] || ['Bilinmiyor', 'overcast', 'cloud'];
    var theme = w[2];
    if (theme === 'clear' || theme === 'cloud' || theme === 'rain' || theme === 'snow') theme += isDay ? '-day' : '-night';
    return { text: w[0], kind: w[1], theme: theme };
  }
  function isWet(c) { return (c >= 51 && c <= 67) || (c >= 80 && c <= 82); }
  function isSnow(c) { return (c >= 71 && c <= 77) || c === 85 || c === 86; }
  var THEME_COLOR = {
    'clear-day': '#1668c9', 'clear-night': '#070f26', 'cloud-day': '#3f5f80', 'cloud-night': '#101823',
    'fog': '#566570', 'rain-day': '#2c4764', 'rain-night': '#0c141e', 'snow-day': '#42658a', 'snow-night': '#18253a', 'storm': '#15132c'
  };

  // ---------- Zaman (API şehrin yerel saatini yazı olarak verir) ----------
  function parts(s) { return { y: +s.slice(0, 4), mo: +s.slice(5, 7), d: +s.slice(8, 10), h: +s.slice(11, 13), mi: +s.slice(14, 16) }; }
  function hm(s) { return s.slice(11, 16); }
  function minutes(s) { var p = parts(s); return p.h * 60 + p.mi; }
  function dayName(dateStr, i) {
    if (i === 0) return 'Bugün';
    if (i === 1) return 'Yarın';
    var p = parts(dateStr + 'T12:00');
    return new Date(p.y, p.mo - 1, p.d).toLocaleDateString('tr-TR', { weekday: 'long' });
  }
  function longDate(s) {
    var p = parts(s);
    return new Date(p.y, p.mo - 1, p.d).toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + hm(s);
  }

  // ---------- Etiketler ----------
  var FROM = ['Kuzeyden', 'Kuzeydoğudan', 'Doğudan', 'Güneydoğudan', 'Güneyden', 'Güneybatıdan', 'Batıdan', 'Kuzeybatıdan'];
  function windFrom(d) { return FROM[Math.round(d / 45) % 8]; }
  function humidityLabel(h) { return h < 30 ? 'Kuru' : h < 60 ? 'Konforlu' : h < 80 ? 'Nemli' : 'Çok nemli'; }
  var UV_CLASSES = [['Düşük', '#34c759'], ['Orta', '#ffd60a'], ['Yüksek', '#ff9f0a'], ['Çok yüksek', '#ff453a'], ['Aşırı', '#bf5af2']];
  function uvClass(u) { return u < 3 ? 0 : u < 6 ? 1 : u < 8 ? 2 : u < 11 ? 3 : 4; }

  // ---------- Yağış görünümü (önümüzdeki 12 saat) ----------
  function rainOutlook(h, start) {
    var bars = [], max = 0, first = -1, k, p;
    for (k = 0; k < 12 && start + k < h.time.length; k++) {
      p = h.precipitation_probability[start + k] || 0;
      bars.push(p);
      if (p > max) max = p;
      if (first < 0 && p >= 40) first = k;
    }
    return { bars: bars, max: max, first: first };
  }
  function rainText(o, wetNow) {
    if (wetNow) return 'Şu an yağış var';
    if (o.first === 0) return 'Şu an yüksek ihtimal';
    if (o.first > 0) return 'Yaklaşık ' + o.first + ' saat sonra yağış';
    return 'Önümüzdeki 12 saat kuru';
  }

  // ---------- Akıllı öneriler ----------
  // En önemlisi başa gelir; en fazla 3 öneri gösterilir.
  function tipsFor(x) {
    var t = [], c = x.code, wet = isWet(c), snowy = isSnow(c), storm = c >= 95, freezing = c === 56 || c === 57 || c === 66 || c === 67;
    if (storm) t.push({ i: 'bolt', c: '#ffd23f', long: 'Fırtına var, mümkünse içeride kal', short: 'Fırtına' });
    if (freezing || (x.minNext <= 1 && (wet || snowy || x.rain.max >= 30 || x.hum >= 85))) {
      t.push({ i: 'snowflake', c: '#9fe7ff', long: 'Buzlanma olabilir, dikkatli yürü', short: 'Buzlanma riski' });
    } else if (snowy) {
      t.push({ i: 'snowflake', c: '#d6ecff', long: 'Kar var, zemin kaygan olabilir', short: 'Kaygan zemin' });
    }
    var aqLv = x.aqi == null ? 0 : EAQI.level(x.aqi);   // sınıf eaqi.js'ten (Worker ile aynı)
    var aqTip = aqLv >= 3 ? { i: 'mask', c: '#ffb3c1', long: aqLv >= 4 ? 'Hava kalitesi çok kötü, dışarıda uzun kalma' : 'Hava kalitesi kötü, dışarıda efor yapma', short: 'Hava kirli' } : null;
    if (aqTip && aqLv >= 4) t.push(aqTip);
    // 0.8: yağış + giyim + rüzgâr + güneş/ısı ORTAK bağlamdan (advice.js context) karar verir; çelişen/tekrarlayan çip üretilmez
    var cx = window.ADVICE && ADVICE.context ? ADVICE.context({ feels: x.feels, temp: x.temp, wind: x.wind, gust: x.gust, hum: x.hum, code: x.code, precip: x.precip, uvNow: x.uvNow, uvSoon: x.uvSoon, isDay: x.isDay, rainFirst: x.rain.first, rainDay: x.rainDay }) : null;
    var gear = cx && cx.precipitation.kind === 'rain' ? ADVICE.gear(cx, advMemory(), Date.now()) : null;
    if (gear) t.push({ i: gear.icon, c: '#6ec6ff', long: gear.text, short: gear.short, key: gear.key, gear: true });
    else if (!cx) {   // advice.js yoksa eski davranış
      if (wet) t.push({ i: 'umbrella', c: '#6ec6ff', long: 'Yağış var, şemsiyeni yanına al', short: 'Şemsiye al' });
      else if (x.rain.first === 0) t.push({ i: 'umbrella', c: '#6ec6ff', long: 'Yağış ihtimali şu an yüksek, şemsiye al', short: 'Şemsiye al' });
      else if (x.rain.first > 0 && x.rain.first <= 6) t.push({ i: 'umbrella', c: '#6ec6ff', long: 'Yaklaşık ' + x.rain.first + ' saat sonra yağış var, şemsiye al', short: 'Şemsiye al' });
      else if (x.rainDay >= 60) t.push({ i: 'umbrella', c: '#6ec6ff', long: 'Bugün yağış ihtimali yüksek, şemsiye al', short: 'Şemsiye al' });
    }
    if (x.wind >= 40) t.push({ i: 'wind', c: '#b6f0e0', long: 'Rüzgâr çok kuvvetli, dışarıda dikkatli ol', short: 'Kuvvetli rüzgâr' });
    else if (x.wind >= 28 && !(gear && gear.windy)) t.push({ i: 'wind', c: '#b6f0e0', long: 'Rüzgâr kuvvetli, hafif eşyaları sabitle', short: 'Rüzgârlı' });   // birleşik öneri rüzgârı zaten söylüyorsa tekrar yok
    if (aqTip && aqLv < 4) t.push(aqTip);
    // Güneş kremi: gün boyu en yüksek UV değil, şu an / yakın saatlerdeki UV belirler (akşam 'krem sür' denmez)
    var sunNeed = cx ? cx.sun_uv.need : (window.ADVICE ? ADVICE.uvNeed({ isDay: x.isDay, uvNow: x.uvNow, uvSoon: x.uvSoon }) : (x.isDay && x.uv >= 6));
    var hs = cx && !wet && !storm ? ADVICE.heatSun(cx) : null;
    if (hs) t.push({ i: 'sun', c: '#ffc93c', long: hs.text, short: hs.short, key: hs.key });
    else if (sunNeed && !wet && !storm) t.push({ i: 'sun', c: '#ffc93c', long: 'Güneş kremi sürmeyi unutma', short: 'Güneş kremi' });
    // Giyim: hissedilen + rüzgâr + akşam serinlemesi (advice.js). Yağış önerisi giyimi zaten kapsıyorsa ("Üstlük + yağmurluk") ayrıca "Üstlük yeterli" denmez.
    var cl = x.cloth;
    if (cl && !gear) t.push({ i: 'jacket', c: '#ffab7a', long: cl.text, short: cl.short, key: 'cloth:' + (cl.key || '') });
    else if (cl && gear && /^eve/.test(cl.key || '')) t.push({ i: 'jacket', c: '#ffab7a', long: cl.text, short: cl.short, key: 'cloth:' + cl.key });   // akşam serinliği ek bilgidir, çelişmez
    if (x.feels >= 30 && !hs) t.push({ i: 'thermo', c: '#ff7a59', long: 'Hava sıcak, bol su iç ve gölgede kal', short: 'Sıcak hava' });
    if (!t.length) {
      // Yedek çip yalnızca risk yokken olumlu; sürüş/hava riski varken olumlu cümle çıkmaz (çelişki kontrolü)
      if (x.mode === 'danger' || x.mode === 'risk' || x.mode === 'caution') t.push({ i: 'car', c: '#ffd25e', long: x.mode === 'caution' ? 'Hava koşullarına dikkat et' : 'Hava koşulları riskli, dikkatli ol', short: x.mode === 'caution' ? 'Dikkatli ol' : 'Hava riskli' });
      else if (x.isDay) { var nice = window.ADVICE ? ADVICE.variant(advMemory(), 'chip:nice', ['Güzel bir gün, keyfini çıkar', 'Hava keyifli, dışarı çıkmak güzel olur', 'Sakin ve rahat bir gün'], Date.now()) : 'Güzel bir gün, keyfini çıkar'; t.push({ i: 'smile', c: '#ffd166', long: nice, short: 'Güzel gün' }); }
      else t.push({ i: 'moon', c: '#cfd8ff', long: 'Sakin bir akşam, iyi dinlenmeler', short: 'İyi geceler' });
    }
    var seen = {}, out = [];   // aynı cümle / aynı kısa metin iki çipte tekrar etmez
    t.forEach(function (c) { var k = c.long + '|' + c.short; if (seen[c.long] || seen[c.short]) return; seen[c.long] = seen[c.short] = 1; out.push(c); });
    return out.slice(0, 3);
  }

  // ---------- Durum ----------
  var state = { city: null, data: null, aq: null, aqState: 'idle', aqCtl: null, start: 0, favs: store(FAV_KEY) || [], loadCtl: null, geoCtl: null, items: [], active: -1 };
  var el = {
    app: $('app'), content: $('content'), msg: $('msg'), q: $('q'), form: $('search'), suggest: $('suggest'),
    favs: $('favs'), sky: $('sky'), fx: $('fx'), theme: document.querySelector('meta[name="theme-color"]')
  };
  // İl/ilçe seçilen konumlarda kimlik 'İl|İlçe' (aynı adlı ilçeler karışmaz); aramadan gelenlerde koordinat
  function cityId(c) { return c.id || (c.lat.toFixed(2) + ',' + c.lon.toFixed(2)); }
  function cityTitle(c) { return c.mah && c.dist ? c.name + ', ' + c.dist : c.name; }   // mahalle seçiliyse "Göztepe, Kadıköy"
  function favLabel(f) { return f.mah && f.dist ? f.name + ', ' + f.dist : (f.dup && f.admin ? f.name + ' (' + f.admin + ')' : f.name); }   // aynı adlı ilçede il adı da görünür
  function isFav(c) { return state.favs.some(function (f) { return f.id === cityId(c); }); }
  function cityLabel(c) { if (c.gps) return ''; if (c.mah && c.prov) return c.prov; return [c.admin && c.admin !== c.name ? c.admin : '', c.country].filter(Boolean).join(', '); }

  // ---------- Gökyüzü + efektler (sadece transform/opacity animasyonu) ----------
  var currentTheme = '', prevT = 0, fxT = 0;
  boot.booting = true;
  function setTheme(theme) {
    if (theme === currentTheme) return;
    currentTheme = theme;
    // İlk uygulamada gökyüzü geçişsiz oturur: splash kalktığında altındaki renk zaten hazır (sert renk sıçraması olmaz)
    if (boot.firstTheme) { boot.firstTheme = false; el.sky.classList.add('nt'); }
    var fromEl = el.sky.querySelector('.sky-layer.on'), nt = el.sky.classList.contains('nt');
    Array.prototype.forEach.call(el.sky.children, function (n) {
      if (!n.dataset.theme) return;   // .sky-tint
      var on = n.dataset.theme === theme;
      if (!on && !nt && (n === fromEl || n.classList.contains('prev'))) n.classList.add('prev');   // eski gökyüzü yeni biner bitene dek altta kalır
      if (on) n.classList.remove('prev');
      n.classList.toggle('on', on);
    });
    clearTimeout(prevT); prevT = setTimeout(function () { Array.prototype.forEach.call(el.sky.querySelectorAll('.sky-layer.prev'), function (n) { n.classList.remove('prev'); }); }, reduceMotion() ? 0 : 1700);
    if (el.sky.classList.contains('nt')) requestAnimationFrame(function () { requestAnimationFrame(function () { el.sky.classList.remove('nt'); }); });
    document.documentElement.setAttribute('data-sky', theme);   // html zemini (klavye/safe-area altı) gökyüzü alt rengine uysun
    if (el.theme) el.theme.setAttribute('content', THEME_COLOR[theme] || '#1668c9');
    try { localStorage.setItem('hd2:themeName', theme); localStorage.setItem('hd2:themeColor', THEME_COLOR[theme] || '#1668c9'); } catch (e) { /* açılış rengi hatırlanamaz, sorun değil */ }
    if (boot.motion) {   // açılışta dekoratif efektler splash kalktıktan sonra; geçişte önce eski efekt solar, sonra yenisi belirir (ani değişim yok)
      clearTimeout(fxT);
      if (el.fx.childNodes.length && !reduceMotion()) { el.fx.classList.remove('in'); fxT = setTimeout(function () { idle(function () { if (currentTheme === theme) buildFx(theme); }, 300); }, 650); }
      else idle(function () { if (currentTheme === theme) buildFx(theme); }, 300);
    }
  }
  // Dinamik ton (0.7.1): temanın üstünde çok hafif, deterministik bir renk katmanı (sıcaklık, bulut, sis, gün batımı yakınlığı); veri yoksa/hata olursa ton yok.
  function applyTint(data, start) {
    var tn = $('skyTint'); if (!tn) return;
    var t = { c: '#000000', o: 0 };
    try { if (window.DAILY) t = DAILY.tint(DAILY.fromData(data, start, null)); } catch (e) { /* ton yok */ }
    tn.style.backgroundColor = t.c; tn.style.opacity = String(t.o);
  }
  // Giriş animasyonu: yalnızca opacity + transform; Web Animations API (zorunlu reflow yok)
  function revealContent(ms, soft) {
    if (reduceMotion()) return;
    var n = el.content;
    if (soft && n.animate) n.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: ms || 220, easing: 'ease-out' });   // şehir geçişi: boşalmadan yumuşak çapraz geçiş
    else if (n.animate) n.animate([{ opacity: 0, transform: 'translate3d(0,10px,0)' }, { opacity: 1, transform: 'translate3d(0,0,0)' }], { duration: ms || 450, easing: 'cubic-bezier(.2,.7,.2,1)' });
    else { n.classList.remove('reveal'); void n.offsetWidth; n.classList.add('reveal'); }
  }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function buildFx(theme) {
    el.fx.textContent = '';
    if (reduceMotion()) return;
    var sc = LOW_POWER ? 0.6 : 1, f = document.createDocumentFragment(), i, n;
    function add(cls, style) { n = document.createElement('i'); n.className = cls; n.style.cssText = style; f.appendChild(n); }
    if (theme.indexOf('rain') === 0 || theme === 'storm') {
      for (i = 0; i < Math.round(22 * sc); i++) add('rain', 'left:' + rnd(0, 100).toFixed(1) + '%;height:' + rnd(12, 22).toFixed(0) + 'px;animation-duration:' + rnd(1.1, 1.7).toFixed(2) + 's;animation-delay:-' + rnd(0, 1.7).toFixed(2) + 's');
      if (theme === 'storm') add('flash', '');
    } else if (theme.indexOf('snow') === 0) {
      for (i = 0; i < Math.round(20 * sc); i++) { var s = rnd(3, 6).toFixed(1); add('snow', 'left:' + rnd(0, 100).toFixed(1) + '%;width:' + s + 'px;height:' + s + 'px;--dx:' + rnd(-36, 36).toFixed(0) + 'px;animation-duration:' + rnd(10, 16).toFixed(1) + 's;animation-delay:-' + rnd(0, 16).toFixed(1) + 's'); }
    } else if (theme === 'clear-night') {
      for (i = 0; i < Math.round(34 * sc); i++) add('star', 'left:' + rnd(0, 100).toFixed(1) + '%;top:' + rnd(0, 70).toFixed(1) + '%;animation-delay:-' + rnd(0, 6).toFixed(1) + 's;animation-duration:' + rnd(4, 7).toFixed(1) + 's');
    } else if (theme === 'clear-day') {
      add('glow', '');
    } else if (theme.indexOf('cloud') === 0 || theme === 'fog') {
      for (i = 0; i < 2; i++) add('softcloud', 'top:' + (10 + i * 30) + '%;animation-duration:' + (110 + i * 40) + 's;animation-delay:-' + (i * 55) + 's');
    }
    el.fx.appendChild(f);
    requestAnimationFrame(function () { el.fx.classList.add('in'); });
  }
  // Masaüstü (fare): yatay şeritler (saatlik tahmin vb.) gizli kaydırma çubuklu; fareyle sürükleyerek kaydırılır. Dokunmatik davranış değişmez.
  (function () {
    var drag = null, SEL = '.strip, .hp, .pol-strip, .bd-strip';
    document.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0 || !e.target.closest) return;
      var s = e.target.closest(SEL);
      if (!s || s.scrollWidth <= s.clientWidth + 1) return;
      drag = { s: s, x: e.clientX, l: s.scrollLeft, moved: false, snap: s.style.scrollSnapType };
    });
    document.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 6) return;
      if (!drag.moved) { drag.moved = true; drag.s.style.scrollSnapType = 'none'; drag.s.style.userSelect = 'none'; }
      drag.s.scrollLeft = drag.l - dx;
    });
    function end() {
      if (!drag) return;
      var d = drag; drag = null;
      d.s.style.scrollSnapType = d.snap; d.s.style.userSelect = '';
      if (d.moved) {   // sürükleme bir saate/güne dokunma sayılmasın
        var stop = function (ev) { ev.stopPropagation(); ev.preventDefault(); };
        document.addEventListener('click', stop, { capture: true, once: true });
        setTimeout(function () { document.removeEventListener('click', stop, true); }, 0);
      }
    }
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  })();
  document.addEventListener('visibilitychange', function () { el.fx.classList.toggle('paused', document.hidden); document.documentElement.classList.toggle('hid', document.hidden); });
  if (reduceMQ && reduceMQ.addEventListener) reduceMQ.addEventListener('change', function () { buildFx(currentTheme); });

  // ---------- Çizim parçaları ----------
  function tipsHtml(tips) {
    return '<div class="tips" aria-label="Öneriler">' + tips.map(function (t, i) {
      return '<span class="tip' + (i ? ' sm' : '') + '" data-fbtip="' + i + '" role="button" tabindex="0" aria-haspopup="dialog" aria-label="' + esc((i ? t.short : t.long) + '. Bu öneri uygun mu?') + '"><span class="tip-i" style="background:' + t.c + '">' + uiIcon(t.i, i ? 14 : 18) + '</span>' + (i ? t.short : t.long) + '</span>';
    }).join('') + '</div>';
  }

  // Ayrıntı ekranı açan kartlar: yapı/sıra değişmez, yalnızca dokunma özniteliği ve küçük ok eklenir
  function dtAttr(id, name) { return 'data-dt="' + id + '" role="button" tabindex="0" aria-haspopup="dialog" aria-label="' + name + ' ayrıntılarını aç"'; }
  function dtGo() { return '<i class="dt-go" aria-hidden="true">' + uiIcon('right', 14) + '</i>'; }
  function humidityCard(hum) {
    var v = round(hum);
    return '<div class="card stat" ' + dtAttr('hum', 'Nem') + '>' + dtGo() + '<div class="stat-h">' + uiIcon('drop', 17) + '<span>Nem</span></div>' +
      '<div class="stat-v">%' + v + '</div>' +
      '<div class="hbar" role="img" aria-label="Nem %' + v + '"><i style="width:' + v + '%"></i><u style="left:30%"></u><u style="left:60%"></u></div>' +
      '<div class="stat-s"><b>' + humidityLabel(hum) + '</b></div></div>';
  }
  function windCard(speed, dir) {
    var to = (round(dir) + 180) % 360;
    return '<div class="card stat" ' + dtAttr('wind', 'Rüzgâr') + '>' + dtGo() + '<div class="stat-h">' + uiIcon('wind', 17) + '<span>Rüzgâr</span></div>' +
      '<div class="wind-row"><div class="stat-v">' + round(speed) + '<small> km/sa</small></div>' +
      '<svg class="dial" viewBox="0 0 48 48" width="52" height="52" role="img" aria-label="Rüzgâr ' + windFrom(dir) + ' esiyor">' +
        '<circle cx="24" cy="24" r="21" fill="rgba(255,255,255,.08)" stroke="rgba(255,255,255,.4)" stroke-width="1.5"/>' +
        '<path d="M24 3v4M24 41v4M3 24h4M41 24h4" stroke="rgba(255,255,255,.55)" stroke-width="1.5" stroke-linecap="round"/>' +
        '<text x="24" y="17" text-anchor="middle" font-size="7" font-weight="700" fill="rgba(255,255,255,.8)">K</text>' +
        '<g class="needle" data-to="' + to + '" style="transform-origin:24px 24px;transform:rotate(0deg)"><path d="M24 11l6 17-6-3.5L18 28z" fill="#fff"/></g></svg></div>' +
      '<div class="stat-s"><b>' + windFrom(dir) + '</b> · ' + round(dir) + '°</div></div>';
  }
  function rainCard(o, wetNow) {
    var bars = o.bars.map(function (p, i) {
      return '<i style="height:' + Math.max(12, p) + '%"' + (p < 10 ? ' class="lo"' : '') + ' title="' + (i === 0 ? 'Şimdi' : '+' + i + ' sa') + ': %' + round(p) + '"></i>';
    }).join('');
    return '<div class="card stat" ' + dtAttr('rain', 'Yağış') + '>' + dtGo() + '<div class="stat-h">' + uiIcon('umbrella', 17) + '<span>Yağış ihtimali</span></div>' +
      '<div class="stat-v">%' + round(o.max) + '</div>' +
      '<div class="rbars" role="img" aria-label="Önümüzdeki 12 saatin yağış ihtimali">' + bars + '</div>' +
      '<div class="stat-s">' + rainText(o, wetNow) + '</div></div>';
  }
  function uvCard(uv) {
    var k = uvClass(uv), cls = UV_CLASSES[k];
    return '<div class="card stat" ' + dtAttr('uv', 'UV') + '>' + dtGo() + '<div class="stat-h">' + uiIcon('sun', 17) + '<span>UV indeksi</span></div>' +
      '<div class="stat-v">' + round(uv) + '<span class="chipuv" style="background:' + cls[1] + '">' + cls[0] + '</span></div>' +
      '<div class="uvscale" role="img" aria-label="UV ' + round(uv) + ', ' + cls[0] + '"><i style="flex:3;background:#34c759"></i><i style="flex:3;background:#ffd60a"></i><i style="flex:2;background:#ff9f0a"></i><i style="flex:3;background:#ff453a"></i><i style="flex:1;background:#bf5af2"></i><b style="left:' + r1(Math.min(uv / 12, 1) * 100) + '%"></b></div>' +
      '<div class="stat-s">Bugün en yüksek</div></div>';
  }

  // Kompakt güneş yolu: gerçek saate göre konum
  function sunCard(d) {
    var rise = minutes(d.sunrise), set = minutes(d.sunset), now = minutes(d.time), len = set - rise;
    var f = (now - rise) / len, night = f <= 0 || f >= 1, fc = Math.max(0, Math.min(1, f));
    var X0 = 8, XW = 184, B = 46, A = 36, i, t;
    function pt(u) { return r1(X0 + XW * u) + ',' + r1(B - A * Math.sin(Math.PI * u)); }
    var full = [], past = [];
    for (i = 0; i <= 40; i++) full.push(pt(i / 40));
    for (i = 0; i <= 30; i++) past.push(pt(fc * i / 30));
    var dot = pt(fc).split(',');
    return '<section class="card dt-card" aria-labelledby="h-sun" ' + dtAttr('sun', 'Güneş') + '><div class="card-h"><h2 id="h-sun">Güneş</h2><span class="sm">' + (night ? 'Şu an gece · ' : '') + 'Gün uzunluğu ' + Math.floor(len / 60) + ' sa ' + (len % 60) + ' dk</span></div>' +
      '<div class="sunrow"><div class="st">' + uiIcon('sunrise', 20) + '<b>' + hm(d.sunrise) + '</b><span>Doğuş</span></div>' +
      '<svg class="sunpath" viewBox="0 0 200 56" role="img" aria-label="Güneşin gün içindeki yolu">' +
        '<line x1="0" y1="' + B + '" x2="200" y2="' + B + '" stroke="rgba(255,255,255,.35)" stroke-width="1.2"/>' +
        '<polyline points="' + full.join(' ') + '" fill="none" stroke="rgba(255,255,255,.4)" stroke-width="2" stroke-dasharray="1.5 5" stroke-linecap="round"/>' +
        '<polyline points="' + past.join(' ') + '" fill="none" stroke="#FFC93C" stroke-width="3" stroke-linecap="round" opacity="' + (night ? 0.2 : 1) + '"/>' +
        (night ? '' : '<circle cx="' + dot[0] + '" cy="' + dot[1] + '" r="11" fill="#FFC93C" opacity=".25"/>') +
        '<circle cx="' + dot[0] + '" cy="' + dot[1] + '" r="5.5" fill="' + (night ? '#cfd8ff' : '#FFC93C') + '"/></svg>' +
      '<div class="st">' + uiIcon('sunset', 20) + '<b>' + hm(d.sunset) + '</b><span>Batış</span></div></div></section>';
  }

  function hourlyCard(h, start, wantAnim) {
    var end = Math.min(start + 24, h.time.length), i, anyWind = false, out = '';
    for (i = start; i < end; i++) if ((h.wind_speed_10m[i] || 0) >= 30) anyWind = true;
    for (i = start; i < end; i++) {
      var day = h.is_day[i] === 1, info = describe(h.weather_code[i], day), p = h.precipitation_probability[i] || 0, w = h.wind_speed_10m[i] || 0, now = i === start;
      out += '<li class="hr' + (now ? ' now' : day ? '' : ' night') + '"><button type="button" class="hr-b" data-hr="' + esc(h.time[i]) + '" aria-haspopup="dialog" aria-label="' + (now ? 'Şimdi' : hm(h.time[i])) + ' saatinin ayrıntılarını aç"><span class="hr-t">' + (now ? 'Şimdi' : hm(h.time[i])) + '</span>' +
        weatherIcon(info.kind, day, 34, now && wantAnim) + '<b>' + deg(h.temperature_2m[i]) + '</b>' +
        '<span class="hr-p">' + (p >= 10 ? '%' + round(p) : '&nbsp;') + '</span>' +
        (anyWind ? '<span class="hr-w">' + (w >= 30 ? uiIcon('wind', 12) + round(w) : '&nbsp;') + '</span>' : '') + '</button></li>';
    }
    return '<section class="card" aria-labelledby="h-hr"><h2 id="h-hr">Saatlik tahmin</h2><ul class="strip">' + out + '</ul><p class="hint">Ayrıntı için bir saate dokun.</p></section>';
  }

  function dailyCard(dl, curTemp) {
    var lo = Math.min.apply(null, dl.temperature_2m_min), hiT = Math.max.apply(null, dl.temperature_2m_max), span = Math.max(hiT - lo, 1), j, out = '';
    for (j = 0; j < dl.time.length; j++) {
      var di = describe(dl.weather_code[j], true), mn = dl.temperature_2m_min[j], mx = dl.temperature_2m_max[j];
      // Ortak ölçek: tüm günler aynı [lo, hiT] aralığına göre konumlanır
      var l = (mn - lo) / span, w = Math.max((mx - mn) / span, 0.04);
      if (l + w > 1) l = 1 - w;
      var pos = w >= 1 ? 0 : (l / (1 - w)) * 100, dp = dl.precipitation_probability_max[j];
      var dotp = Math.max(0, Math.min(1, (curTemp - lo) / span));
      out += '<li><button type="button" class="dy" data-day="' + j + '" aria-haspopup="dialog" aria-label="' + dayName(dl.time[j], j) + ' ayrıntılarını aç"><span class="dy-n">' + dayName(dl.time[j], j) + '</span>' + weatherIcon(di.kind, true, 32, false) +
        '<span class="dy-p">' + (dp >= 20 ? '%' + round(dp) : '') + '</span><span class="dy-lo">' + deg(mn) + '</span>' +
        '<span class="bar" aria-hidden="true"><i data-min="' + mn + '" data-max="' + mx + '" style="left:' + r1(l * 100) + '%;width:' + r1(w * 100) + '%;background-size:' + Math.round(10000 / (w * 100)) + '% 100%;background-position:' + r1(pos) + '% 0"></i>' +
        (j === 0 ? '<s style="left:' + r1(dotp * 100) + '%" title="Şu an"></s>' : '') + '</span>' +
        '<span class="dy-hi">' + deg(mx) + '</span></button></li>';
    }
    return '<section class="card" id="dailyCard" aria-labelledby="h-dy"><div class="card-h"><h2 id="h-dy">' + dl.time.length + ' günlük tahmin</h2><span class="sm">Ortak ölçek: ' + deg(lo) + ' – ' + deg(hiT) + '</span></div><ul class="days">' + out + '</ul><p class="hint">Ayrıntı için bir güne dokun.</p></section>';
  }

  function render(city, data, opts) {
    // Harita açıksa kart DOM'dan söküp yeni içeriğe geri takılır; harita yeniden kurulmaz (yalnızca merkez + işaret güncellenir)
    var keepMap = null, mb = state.mapOpen && window.WeatherMap && $('mapBox');
    if (mb && !mb.hidden && $('mapCard') && window.WeatherMap._state()) { keepMap = $('mapCard'); keepMap.parentNode.removeChild(keepMap); }
    else if (window.WeatherMap) window.WeatherMap.destroy();
    var c = data.current, h = data.hourly, dl = data.daily;
    var isDay = c.is_day === 1, info = describe(c.weather_code, isDay);
    var uvToday = dl.uv_index_max[0] || 0, rainToday = dl.precipitation_probability_max[0] || 0;
    setTheme(info.theme);

    var hourStart = c.time.slice(0, 13) + ':00', start = h.time.indexOf(hourStart);
    if (start < 0) start = 0;
    applyTint(data, start);
    var outlook = rainOutlook(h, start), wetNow = isWet(c.weather_code);
    state.start = start;
    computeAdvice();
    var tips = tipsFor(tipsInput());

    var fav = isFav(city);
    el.content.innerHTML =
      '<section class="hero" aria-label="Şu anki hava durumu">' +
        '<button class="fav-btn" id="favBtn" type="button" aria-pressed="' + fav + '" aria-label="' + (fav ? 'Favorilerden çıkar' : 'Favorilere ekle') + '">' + uiIcon('star', 22, fav ? 'filled' : '') + '</button>' +
        '<h1>' + esc(cityTitle(city)) + '</h1><p class="sub">' + esc(cityLabel(city)) + (cityLabel(city) ? ' · ' : '') + longDate(c.time) + '</p>' +
        '<div class="nowrow">' + weatherIcon(info.kind, isDay, 104, true) +
          '<div class="now-t" ' + dtAttr('temp', 'Sıcaklık') + '><div class="temp" aria-label="' + num(c.temperature_2m) + ' derece">' + num(c.temperature_2m) + '<sup>°</sup></div><p class="cond">' + info.text + '</p></div></div>' +
        '<p class="meta"><span><span class="sr">En yüksek </span>↑ ' + deg(dl.temperature_2m_max[0]) + '</span><span><span class="sr">En düşük </span>↓ ' + deg(dl.temperature_2m_min[0]) + '</span><span ' + dtAttr('feels', 'Hissedilen sıcaklık') + '>Hissedilen ' + deg(c.apparent_temperature) + '</span></p>' +
        tipsHtml(tips) +
        (window.HDFeedback ? '<div class="fb-row"><button type="button" class="fb-ask" id="fbAsk" aria-haspopup="dialog">Hava doğru mu?</button><button type="button" class="fb-ask" id="fbAskTip" aria-haspopup="dialog">Öneri doğru mu?</button></div>' : '') +
      '</section>' +
      '<section class="stats" aria-label="Ayrıntılar">' + humidityCard(c.relative_humidity_2m) + windCard(c.wind_speed_10m, c.wind_direction_10m) + rainCard(outlook, wetNow) + uvCard(uvToday) + '</section>' +
      hourlyCard(h, start, !reduceMotion()) +
      '<section class="card today" id="todayCard" aria-labelledby="h-today"></section>' +
      '<section class="pol-sec" id="obsCard" aria-label="Bölgedeki son gözlemler" hidden></section>' +
      '<section class="pol-sec" id="relCard" aria-label="Tahmin güveni" hidden></section>' +
      '<section class="pol-sec" id="starCard" aria-label="Yıldız Gözlem" hidden></section>' +
      '<section class="pol-sec" id="pollenCard" aria-label="Polen" hidden></section>' +
      '<section class="card aq" id="aqCard" aria-labelledby="h-aq"></section>' +
      mapShell() +
      sunCard({ sunrise: dl.sunrise[0], sunset: dl.sunset[0], time: c.time }) + dailyCard(dl, c.temperature_2m) +
      '<section class="pol-sec" id="birdCard" aria-label="Kuş Göçü" hidden></section>' +
      '<section class="pol-sec" id="histCard" aria-label="Geçmişe Yolculuk" hidden></section>';
    if (keepMap) { var ph = $('mapCard'); if (ph) ph.parentNode.replaceChild(keepMap, ph); }
    mark('render-html');
    if (window.HDHourly) window.HDHourly.sync();   // açık saatlik panel varsa: aynı şehir → yeni veriyle yenile, farklı şehir → kapat
    if (window.HDDetail) window.HDDetail.sync();   // aynı kural: açık ayrıntı ekranı
    if (window.HDFeedback) window.HDFeedback.sync();
    if (window.HDBird) window.HDBird.sync();   // Kuş Göç Takvimi: yerel JSON, canlı veri yok; göç dönemi dışında kart yok
    if (window.HDHistory) window.HDHistory.sync();   // Geçmişe Yolculuk: tembel, tek Archive isteği, 30 gün önbellek; veri yoksa kart yok
    if (window.HDReliab) window.HDReliab.sync();   // 0.9.2 tahmin güveni: ağ yalnızca dokununca (veya önbellek tazeyse yok)
    if (window.HDObs) window.HDObs.sync();   // 0.8.1 bölgesel gözlem: tembel, ayrı istek; eşik sağlanmazsa kart yok
    if (window.HDStars) window.HDStars.sync();   // yıldız gözlem: mevcut hava verisinden yerel hesap, ek istek yok
    if (window.HDPollen) window.HDPollen.sync();   // polen: ana çizimden sonra, boşta ve ayrı istekle
    fillInsights();
    mark('render-insights');

    $('favBtn').addEventListener('click', toggleFav);
    if (!boot.booting && !(opts && opts.noReveal)) revealContent(opts && opts.soft ? 220 : 500, opts && opts.soft);   // açılışta giriş animasyonunu hideSplash başlatır

    // Rüzgâr oku: 0°'den gerçek yöne doğru döner
    var needle = el.content.querySelector('.needle');
    if (needle) {
      var to = needle.getAttribute('data-to');
      if (reduceMotion()) needle.style.transform = 'rotate(' + to + 'deg)';
      else if (!boot.motion) boot.needle = true;   // açılışta ok, hareket aşaması başlayınca döner
      else requestAnimationFrame(function () { requestAnimationFrame(function () { needle.style.transform = 'rotate(' + to + 'deg)'; }); });
    }
    if (keepMap) window.WeatherMap.update(mapCtx());
    else if (state.mapOpen) openMap(true);
  }

  // ---------- Aşama 2: bugünün özeti, aktiviteler, hava kalitesi ----------
  function tipsInput() {
    var d = state.data, c = d.current, h = d.hourly, dl = d.daily, s = state.start, k, minNext = c.temperature_2m;
    for (k = s; k < Math.min(s + 12, h.time.length); k++) if (h.temperature_2m[k] < minNext) minNext = h.temperature_2m[k];
    var fe = [], uvSoon = 0, gust = null, kk;
    for (kk = s; kk < Math.min(s + 10, h.time.length); kk++) if (h.apparent_temperature && typeof h.apparent_temperature[kk] === 'number') fe.push(h.apparent_temperature[kk]);
    for (kk = s; kk < Math.min(s + 4, h.time.length); kk++) if (h.uv_index && (h.uv_index[kk] || 0) > uvSoon) uvSoon = h.uv_index[kk];
    if (h.wind_gusts_10m && typeof h.wind_gusts_10m[s] === 'number') gust = h.wind_gusts_10m[s];
    var cloth = window.ADVICE ? ADVICE.clothing({ feels: c.apparent_temperature, wind: c.wind_speed_10m, gust: gust, eveMin: fe.length ? Math.min.apply(null, fe) : null, hour: +c.time.slice(11, 13), isDay: c.is_day === 1 }) : null;
    if (window.DAILY && window.ADVICE) {
      try { var dx = DAILY.fromData(d, s, null); dx.eveMin = fe.length ? Math.min.apply(null, fe) : null; cloth = DAILY.outfit(dx, cloth, { rain: false, chip: true }) || cloth; } catch (e) { /* eski giyim çipi kalır */ }
    }
    return { code: c.weather_code, isDay: c.is_day === 1, feels: c.apparent_temperature, temp: c.temperature_2m, gust: gust, precip: h.precipitation ? h.precipitation[s] : null, wind: c.wind_speed_10m, hum: c.relative_humidity_2m,
      uv: dl.uv_index_max[0] || 0, uvNow: h.uv_index ? (h.uv_index[s] || 0) : 0, uvSoon: uvSoon, rain: rainOutlook(h, s), rainDay: dl.precipitation_probability_max[0] || 0, minNext: minNext,
      aqi: state.aq ? state.aq.value : null, cloth: cloth, mode: state.adv ? state.adv.mode : 'ok' };
  }
  // Öneri motoru (advice.js): mevcut hava verisinden hesaplanır, ek istek yok. Hata olursa eski aktivite listesine düşülür.
  var ADV_KEY = 'hd2:adv', ADV_SID = Date.now().toString(36) + Math.random().toString(36).slice(2, 6), advMem = null;
  function advMemory() {   // son gösterilen öneriler + metin varyasyonu: yerel, kısa ömürlü
    if (!window.ADVICE) return null;
    if (!advMem) {
      var m = store(ADV_KEY);
      advMem = m && typeof m === 'object' && m.v && typeof m.v === 'object' ? m : ADVICE.memNew(ADV_SID);
      advMem.sid = ADV_SID;
    }
    return advMem;
  }
  function advSave() { if (advMem) store(ADV_KEY, { sid: advMem.sid, seen: advMem.seen, v: advMem.v, cur: advMem.cur, prev: advMem.prev }); }
  function computeAdvice() {
    state.adv = null;
    if (!window.ADVICE || !state.data || !state.data.hourly) return null;
    try {
      var d = state.data;
      state.adv = ADVICE.life({ h: d.hourly, dl: d.daily, cur: d.current, start: state.start, aq: state.aq, stale: !!state.stale, age: Date.now() - (state.dataT || Date.now()),
        elev: typeof d.elevation === 'number' ? d.elevation : null, now: Date.now(), mem: advMemory() });
      advSave();
    } catch (e) { state.adv = null; }
    return state.adv;
  }
  // Aktivite değerlendirmesi: önümüzdeki 3 saatin ortalaması/en kötüsü
  function activityInput() {
    var d = state.data, c = d.current, h = d.hourly, s = state.start, k, n = 0, fsum = 0, wmax = c.wind_speed_10m, pmax = 0, wet = false, snow = false, storm = false;
    for (k = s; k < Math.min(s + 3, h.time.length); k++) {
      n++; fsum += h.apparent_temperature ? h.apparent_temperature[k] : c.apparent_temperature;
      if ((h.wind_speed_10m[k] || 0) > wmax) wmax = h.wind_speed_10m[k];
      if ((h.precipitation_probability[k] || 0) > pmax) pmax = h.precipitation_probability[k];
      var cd = h.weather_code[k];
      if (Insights.codeWet(cd)) wet = true; if (Insights.codeSnow(cd)) snow = true; if (Insights.codeStorm(cd)) { storm = true; wet = true; }
    }
    var t = tipsInput(), cc = c.weather_code, freezing = cc === 56 || cc === 57 || cc === 66 || cc === 67;
    var ice = freezing || (t.minNext <= 1 && (wet || snow || t.rain.max >= 30 || t.hum >= 85));
    return { feels: n ? fsum / n : c.apparent_temperature, wind: wmax, p: pmax, wet: wet, snow: snow, storm: storm, ice: ice,
      isDay: c.is_day === 1, uv: h.uv_index ? (h.uv_index[s] || 0) : 0, aqi: state.aq ? state.aq.value : null };
  }
  function todayHtml() {
    var d = state.data, c = d.current;
    var text = Insights.daySummary({ h: d.hourly, dl: d.daily, j: 0, nowIdx: state.start, curTemp: c.temperature_2m, aq: state.aq });
    var adv = state.adv, acts = adv ? adv.tiles : Insights.activities(activityInput()), cf = null, dx = null;
    if (window.DAILY) {   // Bugün Senin İçin (0.7.1): konfor satırı + en çok 3 öneri; sert hava engellerinde olumlu dış mekân önerisi yok
      try {
        dx = DAILY.fromData(d, state.start, state.aq); cf = DAILY.comfort(dx);
        if (adv) acts = DAILY.pick(adv.tiles, dx, DAILY.activities(dx));
      } catch (e) { cf = null; acts = adv ? adv.tiles : acts; }
    }
    return '<div class="card-h"><h2 id="h-today">Bugün Senin İçin</h2><span class="sm">Verilerden otomatik özet</span></div>' +
      '<p class="digest">' + esc(text) + '</p>' +
      (cf ? '<div class="comfort s' + (cf.score >= 8 ? 'g' : cf.score >= 5 ? 'm' : 'b') + '" ' + dtAttr('life', 'Günlük yaşam') + '>' + dtGo() + '<span class="cf-n"><b>' + cf.score + '</b>/10</span><span class="cf-t"><em>Konfor</em>' + esc(cf.label) + '</span></div>' : '') +
      (adv && adv.timing ? '<p class="adv-line">' + esc(adv.timing) + '</p>' : '') +
      '<ul class="acts" aria-label="Aktivite önerileri">' + acts.map(function (a) {
        return '<li class="act l' + (a.id === 'home' ? 'h' : a.lvl) + '"><span class="act-i">' + uiIcon(a.icon, 20) + '</span><span class="act-b"><b>' + esc(a.name) +
          '</b><em class="lv"><i aria-hidden="true"></i>' + esc(a.label) + '</em><small>' + esc(a.why) + '</small>' + (a.score != null ? '<em class="sc" aria-label="Uygunluk puanı ' + a.score + ' / 10">' + a.score + '/10</em>' : '') + '</span></li>';
      }).join('') + '</ul>' + driveRow(adv);
  }
  // Sürüş havası: küçük, tıklanabilir satır (öneri alanının içinde; ana ekran sırası değişmez). Güvenlik garantisi değildir.
  function driveRow(adv) {
    var dv = adv && adv.drive;
    if (!dv) return '';
    return '<div class="drive d' + dv.level + '" data-dt="drive" role="button" tabindex="0" aria-haspopup="dialog" aria-label="' + esc('Sürüş havası: ' + dv.label + '. ' + dv.text + ' Ayrıntıları aç') + '">' + dtGo() + '<span class="drive-i">' + uiIcon('car', 20) + '</span>' +
      '<span class="drive-b"><b>Sürüş havası <em class="lv"><i aria-hidden="true"></i>' + esc(dv.label) + '</em></b><small>' + esc(dv.text) + '</small></span></div>';
  }
  function aqHtml() {
    var head = '<div class="card-h"><h2 id="h-aq">Hava kalitesi</h2><span class="sm">Avrupa endeksi (EAQI)</span></div>';
    if (state.aqState === 'loading') return head + '<p class="aq-note">Hava kalitesi yükleniyor…</p>';
    if (state.aqState !== 'ok' || !state.aq) return head + (navigator.onLine === false ? '<p class="aq-note">Çevrimdışı: hava kalitesi verisi alınamıyor. Bağlantı gelince güncellenir.</p>' : '<p class="aq-note">Hava kalitesi verisi şu an alınamadı.</p><button type="button" class="btn ghost" id="aqRetry">Tekrar dene</button>');
    var a = state.aq, i, seg = '';
    for (i = 0; i < 6; i++) seg += '<i style="background:' + Insights.AQ_COLOR[i] + '"></i>';
    var rows = a.comps.map(function (p) {
      var val = p.val < 10 ? (Math.round(p.val * 10) / 10) : round(p.val);
      return '<li><span class="dot" style="background:' + (p.color || 'rgba(255,255,255,.35)') + '"></span><span class="n">' + p.name + '</span><span class="v">' + String(val).replace('.', ',') + ' µg/m³</span><span class="l">' + (p.label || '—') + '</span></li>';
    }).join('');
    return head +
      '<div class="aq-main"><div class="aq-num" style="border-color:' + a.color + '"><b>' + a.value + '</b></div>' +
      '<div class="aq-txt"><div class="aq-lbl"><i style="background:' + a.color + '"></i>' + a.label + '</div><p>' + a.sentence + '</p></div></div>' +
      '<div class="aq-scale" role="img" aria-label="Hava kalitesi ölçeği: ' + a.value + ', ' + a.label + '">' + seg + '<b style="left:' + r1(Math.min(a.value, 120) / 120 * 100) + '%"></b></div>' +
      '<button type="button" class="aq-more" id="aqMore" aria-expanded="' + !!state.aqOpen + '" aria-controls="aqDetail"><span>Ayrıntılar</span>' + uiIcon('chevron', 16) + '</button>' +
      '<div class="aq-detail" id="aqDetail"' + (state.aqOpen ? '' : ' hidden') + '>' +
        (a.main ? '<p class="aq-main-note">Başlıca etken: <b>' + a.main + '</b></p>' : '') +
        '<ul class="pol">' + rows + '</ul>' +
        (a.us != null ? '<p class="aq-us">ABD AQI karşılığı: <b>' + a.us + '</b></p>' : '') +
        '<p class="aq-src">Kirletici sınıfları anlık değere göre gösterilir; genel endeks ortalamalara dayandığı için ikisi birebir örtüşmeyebilir.</p><p class="aq-src">Kaynak: <a href="https://open-meteo.com/en/docs/air-quality-api" target="_blank" rel="noopener">Open-Meteo</a> · CAMS ENSEMBLE (Copernicus Atmosphere Monitoring Service) verisinden türetilmiş model sonucudur; yerel ölçüm istasyonundan farklı olabilir.</p>' +
      '</div>' + (window.HDFeedback ? window.HDFeedback.moduleLink('aq') : '');
  }
  function fillInsights() {
    var t = $('todayCard'), q = $('aqCard');
    if (t) t.innerHTML = todayHtml();
    if (q) q.innerHTML = aqHtml();
  }
  // Hava kalitesi sonradan gelince: öneri çipleri, özet, aktiviteler ve kart güncellenir
  function refreshInsights() {
    if (window.HDHourly) window.HDHourly.sync();
    if (window.HDDetail) window.HDDetail.sync();
    if (!state.data || !$('todayCard')) return;
    computeAdvice();
    var tp = el.content.querySelector('.tips');
    if (tp) tp.outerHTML = tipsHtml(tipsFor(tipsInput()));
    fillInsights();
  }
  // Hava kalitesi isteği (tahminle paralel başlayabilir): {ctl, p} döner; ekrana yazmak applyAQ'nun işi
  function fetchAQ(city) {
    var ctl = new AbortController();
    var url = API_AQ + '?latitude=' + city.lat + '&longitude=' + city.lon +
      '&current=european_aqi,us_aqi,pm10,pm2_5,nitrogen_dioxide,ozone,sulphur_dioxide,carbon_monoxide&hourly=european_aqi,pm2_5,pm10&timezone=auto';   // saatlik AQ: aynı istek (panel için)
    var p = (navigator.onLine === false ? Promise.reject(new TypeError('çevrimdışı')) : fetch(url, { signal: ctl.signal }))   // 0.9.1: çevrimdışıyken istek yok
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) { var a = Insights.airQuality(j.current); if (!a) throw new Error('veri yok'); if (j.hourly && j.hourly.time) a.hourly = { time: j.hourly.time, eaqi: j.hourly.european_aqi, pm25: j.hourly.pm2_5, pm10: j.hourly.pm10 }; return a; });
    p.catch(function () { /* applyAQ ilgilenir */ });
    return { ctl: ctl, p: p, city: city };
  }
  function applyAQ(job, city) {
    state.aqCtl = job.ctl; state.aq = null; state.aqState = 'loading';
    job.p.then(function (a) {
      if (job.ctl !== state.aqCtl || state.city !== city) return;
      idle(function () {   // ana çizimle aynı görevde değil; boşta çizilir
        if (job.ctl !== state.aqCtl || state.city !== city) return;
        state.aq = a; state.aqState = 'ok'; state.aqT = Date.now(); refreshInsights(); if (swPerf && swPerf.city === city) { swm('sw-aq'); }
      }, 200);
    }, function (e) {
      if (e && e.name === 'AbortError' || job.ctl !== state.aqCtl || state.city !== city) return;
      state.aqState = 'error'; refreshInsights();
    });
  }
  function loadAQ(city) {
    if (state.aqCtl) state.aqCtl.abort();
    applyAQ(fetchAQ(city), city);
  }

  // ---------- Harita / radar (tembel yükleme) ----------
  function mapShell() {
    return '<section class="card mapcard" id="mapCard" aria-labelledby="h-map">' +
      '<div class="card-h"><h2 id="h-map">Harita ve radar</h2><button type="button" class="btn" id="mapOpen">' + uiIcon('map', 16) + 'Haritayı aç</button></div>' +
      '<p class="map-hint" id="mapHint">Konumunu ve son 2 saatlik yağış radarını gör. Açana kadar hiçbir şey indirilmez.</p>' +
      '<div id="mapBox" hidden></div>' + (window.HDFeedback ? window.HDFeedback.moduleLink('map') : '') + '</section>';
  }
  var mapLoad = null;
  function injectInline(id, kind) {
    var n = $(id); if (!n) return false;
    var e = document.createElement(kind === 'css' ? 'style' : 'script');
    e.textContent = n.textContent; document.head.appendChild(e); return true;
  }
  function loadExternal(url, kind) {
    return new Promise(function (ok, bad) {
      var e = document.createElement(kind === 'css' ? 'link' : 'script');
      if (kind === 'css') { e.rel = 'stylesheet'; e.href = url; } else { e.src = url; }
      e.onload = ok; e.onerror = function () { bad(new Error('yüklenemedi: ' + url)); };
      document.head.appendChild(e);
    });
  }
  function ensureMapAssets() {
    if (window.WeatherMap) return Promise.resolve();
    if (mapLoad) return mapLoad;
    var inline = !!$('lazy-maplibre-js');
    if (inline) {
      injectInline('lazy-maplibre-css', 'css'); injectInline('lazy-maplibre-js', 'js'); injectInline('lazy-maplayers-js', 'js'); injectInline('lazy-mapview-js', 'js');
      mapLoad = Promise.resolve();
    } else {
      mapLoad = loadExternal('vendor/maplibre/maplibre-gl.css', 'css')
        .then(function () { return loadExternal('vendor/maplibre/maplibre-gl.js', 'js'); })
        .then(function () { return loadExternal('maplayers.js', 'js'); })
        .then(function () { return loadExternal('mapview.js', 'js'); });
    }
    mapLoad = mapLoad.then(function () { if (!window.maplibregl || !window.WeatherMap || !window.MapLayers) throw new Error('harita bileşenleri eksik'); })
      .catch(function (e) { mapLoad = null; throw e; });
    return mapLoad;
  }
  function mapCtx() {
    var d = state.data, c = d.current, info = describe(c.weather_code, c.is_day === 1);
    return { city: state.city, temp: c.temperature_2m, kind: info.kind, text: info.text, isDay: c.is_day === 1, offset: d.utc_offset_seconds || 0,
      favs: state.favs.map(function (f) { return { id: f.id, name: f.name, lat: f.lat, lon: f.lon }; }) };   // tam ekran haritada favori işaretleri (favori veri modeli değişmez)
  }
  function openMap(restore) {
    var btn = $('mapOpen'), box = $('mapBox'), hint = $('mapHint');
    if (!box) return;
    if (btn) { btn.disabled = true; btn.lastChild.textContent = 'Yükleniyor…'; }
    ensureMapAssets().then(function () {
      if ($('mapBox') !== box) return; // arada şehir değişti
      state.mapOpen = true;
      var reset = function () {
        state.mapOpen = false; box.hidden = true; box.textContent = '';
        if (hint) hint.hidden = false; if (btn) { btn.hidden = false; btn.disabled = false; btn.lastChild.textContent = 'Haritayı aç'; }
      };
      box.hidden = false; if (hint) hint.hidden = true; if (btn) btn.hidden = true;
      try { window.WeatherMap.open(box, mapCtx(), reset); }
      catch (err) { reset(); say('Bu cihazda harita çizilemedi (WebGL gerekir). Tarayıcını güncelleyip tekrar dene.'); }
    }).catch(function () {
      state.mapOpen = false;
      if (btn) { btn.disabled = false; btn.lastChild.textContent = 'Haritayı aç'; }
      say(navigator.onLine === false ? 'Çevrimdışı: harita ve radar canlı verisine ulaşılamıyor.' : 'Harita yüklenemedi. Bağlantını kontrol edip tekrar dene.');
    });
  }

  // ---------- Günlük ayrıntı (alt panel) ----------
  var sheet = { wrap: $('sheet'), body: $('sheetBody'), day: 0, opener: null };
  function fmtMm(n) { return (Math.round(n * 10) / 10).toLocaleString('tr-TR', { maximumFractionDigits: 1 }); }
  function dayLong(dateStr) {
    var p = parts(dateStr + 'T12:00');
    return new Date(p.y, p.mo - 1, p.d).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
  }
  function sheetHtml(j) {
    var d = state.data, dl = d.daily, di = describe(dl.weather_code[j], true), uv = dl.uv_index_max[j] || 0, uc = UV_CLASSES[uvClass(uv)];
    var rise = minutes(dl.sunrise[j]), set = minutes(dl.sunset[j]), len = set - rise, p = dl.precipitation_probability_max[j] || 0;
    var wmax = dl.wind_speed_10m_max ? dl.wind_speed_10m_max[j] : null, gust = dl.wind_gusts_10m_max ? dl.wind_gusts_10m_max[j] : null;
    var text = Insights.daySummary({ h: d.hourly, dl: dl, j: j, nowIdx: j === 0 ? state.start : undefined, curTemp: d.current.temperature_2m, aq: j === 0 ? state.aq : null });
    return '<header class="sh-head"><button type="button" class="sh-nav" data-nav="-1" aria-label="Önceki gün"' + (j === 0 ? ' disabled' : '') + '>' + uiIcon('left', 20) + '</button>' +
        '<div class="sh-title"><h2 id="sheetTitle">' + dayName(dl.time[j], j) + '</h2><p>' + dayLong(dl.time[j]) + '</p></div>' +
        '<button type="button" class="sh-nav" data-nav="1" aria-label="Sonraki gün"' + (j === dl.time.length - 1 ? ' disabled' : '') + '>' + uiIcon('right', 20) + '</button>' +
        '<button type="button" class="sh-x" data-close aria-label="Kapat">' + uiIcon('close', 20) + '</button></header>' +
      '<div class="sh-now">' + weatherIcon(di.kind, true, 64, false) + '<div><div class="sh-t"><b>' + deg(dl.temperature_2m_max[j]) + '</b><span>' + deg(dl.temperature_2m_min[j]) + '</span></div><p>' + di.text + '</p></div></div>' +
      '<p class="sh-comment">' + esc(text) + '</p>' +
      '<div class="sh-grid">' +
        '<div class="sh-tile"><span>' + uiIcon('umbrella', 15) + 'Yağış ihtimali</span><b>%' + round(p) + '</b><i class="sh-g"><u style="width:' + round(p) + '%"></u></i></div>' +
        '<div class="sh-tile"><span>' + uiIcon('drop', 15) + 'Toplam yağış</span><b>' + (dl.precipitation_sum ? fmtMm(dl.precipitation_sum[j]) + ' mm' : '—') + '</b></div>' +
        '<div class="sh-tile"><span>' + uiIcon('sun', 15) + 'UV indeksi</span><b>' + round(uv) + '</b><em class="chipuv" style="background:' + uc[1] + '">' + uc[0] + '</em></div>' +
        '<div class="sh-tile"><span>' + uiIcon('wind', 15) + 'Rüzgâr</span><b>' + (wmax != null ? round(wmax) + ' km/sa' : '—') + '</b>' + (gust != null ? '<em>Hamle ' + round(gust) + ' km/sa</em>' : '') + '</div>' +
      '</div>' +
      '<div class="sh-sun"><span class="sx">' + uiIcon('sunrise', 22) + '<span><b>' + hm(dl.sunrise[j]) + '</b><small>Doğuş</small></span></span><span class="mid">' + Math.floor(len / 60) + ' sa ' + (len % 60) + ' dk</span>' +
        '<span class="sx">' + uiIcon('sunset', 22) + '<span><b>' + hm(dl.sunset[j]) + '</b><small>Batış</small></span></span></div>';
  }
  function openSheet(j, opener) {
    document.dispatchEvent(new CustomEvent('hd2:sheet', { detail: 'day' }));   // aynı anda tek alt panel: diğerleri sessizce kapanır
    sheet.day = j; if (opener) sheet.opener = opener;
    sheet.body.innerHTML = sheetHtml(j);
    if (sheet.wrap.hidden) {
      sheet.wrap.hidden = false;
      void sheet.wrap.offsetWidth;
      sheet.wrap.classList.add('open');
      document.documentElement.classList.add('lock');
      el.app.setAttribute('aria-hidden', 'true'); if ('inert' in el.app) el.app.inert = true;
    }
    var f = sheet.body.querySelector('.sh-x'); if (f) f.focus();
  }
  document.addEventListener('hd2:sheet', function (e) { if (e.detail !== 'day') closeSheet(true); });
  function closeSheet(silent) {
    if (sheet.wrap.hidden) return;
    sheet.wrap.classList.remove('open');
    document.documentElement.classList.remove('lock');
    el.app.removeAttribute('aria-hidden'); if ('inert' in el.app) el.app.inert = false;
    var done = function () { sheet.wrap.hidden = true; sheet.wrap.querySelector('.sheet').style.transform = ''; };
    if (reduceMotion() || silent) done(); else setTimeout(done, 260);
    if (!silent && sheet.opener && document.contains(sheet.opener)) sheet.opener.focus();
  }
  sheet.wrap.addEventListener('click', function (e) {
    if (e.target.closest('[data-close]') || e.target.classList.contains('sheet-bg')) { closeSheet(); return; }
    var nv = e.target.closest('[data-nav]');
    if (nv) { var n = sheet.day + (+nv.dataset.nav); if (n >= 0 && n < state.data.daily.time.length) { openSheet(n); var again = sheet.body.querySelector('[data-nav="' + nv.dataset.nav + '"]'); if (again && !again.disabled) again.focus(); } }
  });
  document.addEventListener('keydown', function (e) {
    if (sheet.wrap.hidden) return;
    if (e.key === 'Escape') { closeSheet(); return; }
    if (e.key === 'Tab') { // odak panelin içinde kalsın
      var f = Array.prototype.filter.call(sheet.wrap.querySelectorAll('button:not([disabled])'), function (b) { return b.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  // Kaydırarak kapatma (tutamaktan aşağı çek)
  (function () {
    var grip = $('sheetGrip'), panel = sheet.wrap.querySelector('.sheet'), y0 = null, dy = 0;
    grip.addEventListener('pointerdown', function (e) { y0 = e.clientY; dy = 0; panel.style.transition = 'none'; grip.setPointerCapture(e.pointerId); });
    grip.addEventListener('pointermove', function (e) { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); panel.style.transform = 'translateY(' + dy + 'px)'; });
    function end() { if (y0 == null) return; y0 = null; panel.style.transition = ''; if (dy > 90) closeSheet(); else panel.style.transform = ''; }
    grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
  })();

  // Geri bildirim (0.8, feedback.js): o an EKRANDA gösterilen hava + öneriler; kişisel veri yok
  function fbSnapshot() {
    if (!state.city || !state.data) return null;
    var d = state.data, c = d.current, h = d.hourly, s = state.start, ti = tipsInput(), tips = tipsFor(ti), info = describe(c.weather_code, c.is_day === 1), cc = {}, k;
    for (k in state.city) if (Object.prototype.hasOwnProperty.call(state.city, k)) cc[k] = state.city[k];
    cc.id = cityId(state.city);
    return { city: cc, code: c.weather_code, temp: c.temperature_2m, feels: c.apparent_temperature, precip: h.precipitation ? h.precipitation[s] : null,
      pop: h.precipitation_probability ? h.precipitation_probability[s] : null, wind: c.wind_speed_10m, gust: ti.gust, rainFirst: ti.rain.first,
      text: info.text, advice: tips.map(function (t, i) { return i ? t.short : t.long; }),
      tips: tips.map(function (t, i) { return { key: t.key || t.i, i: t.i, gear: !!t.gear, long: t.long, shown: i ? t.short : t.long }; }) };
  }
  // Tek yerden tıklama yönetimi (içerik her yenilendiğinde yeniden bağlanmasın)
  el.content.addEventListener('click', function (e) {
    var fbt = e.target.closest('[data-fbtip]');
    if (fbt && window.HDFeedback) { window.HDFeedback.openAdvice(+fbt.dataset.fbtip, fbt); return; }
    var fbo = e.target.closest('#fbAskTip');
    if (fbo && window.HDFeedback) { window.HDFeedback.openAdvice(0, fbo); return; }   // ana (ilk) öneri çipi için
    var fba = e.target.closest('#fbAsk');
    if (fba && window.HDFeedback) { window.HDFeedback.openWeather(fba); return; }
    var dy = e.target.closest('.dy[data-day]');
    if (dy) { openSheet(+dy.dataset.day, dy); return; }
    var hb = e.target.closest('.hr-b[data-hr]');
    if (hb && window.HDHourly) { window.HDHourly.open(hb.dataset.hr, hb); return; }
    var dt = e.target.closest('[data-dt]');
    if (dt && window.HDDetail) { window.HDDetail.open(dt.dataset.dt, dt); return; }
    if (e.target.closest('#mapOpen')) { openMap(); return; }
    if (e.target.closest('#aqRetry')) { if (state.city) { state.aqState = 'loading'; refreshInsights(); loadAQ(state.city); } return; }
    var more = e.target.closest('#aqMore');
    if (more) {
      state.aqOpen = !state.aqOpen;
      more.setAttribute('aria-expanded', state.aqOpen);
      $('aqDetail').hidden = !state.aqOpen;
    }
  });

  // Klavye: rol=button olan kartlar Enter/Boşluk ile açılır
  el.content.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var dt = e.target.closest && e.target.closest('[data-dt]');
    if (dt && e.target === dt && window.HDDetail) { e.preventDefault(); window.HDDetail.open(dt.dataset.dt, dt); }
    var ft = e.target.closest && e.target.closest('[data-fbtip]');
    if (ft && e.target === ft && window.HDFeedback) { e.preventDefault(); window.HDFeedback.openAdvice(+ft.dataset.fbtip, ft); }
  });

  // ---------- Favoriler ----------
  var favSig = null, ntSig = null;
  function renderFavs(cur) {
    cur = cur || state.city;
    var sig = JSON.stringify(state.favs.map(function (f) { return [f.id, f.name, f.admin, f.dup]; })), curId = cur ? cityId(cur) : '';
    // Bildirim senkronu (notify.js): izlenen şehirler = favoriler; favori yoksa seçili şehir. Yalnızca bunlar değişince, ana çizimin dışında (boşta) bildirilir
    var nt = state.favs.length ? sig : sig + '|' + (state.city ? cityId(state.city) : '');   // geçici seçili çip değil, gerçekten yüklenen şehir
    if (nt !== ntSig) { ntSig = nt; idle(function () { document.dispatchEvent(new Event('hd2:cities')); }, 500); }
    if (sig === favSig) {   // liste aynı: çipleri yeniden kurma, yalnızca seçili olanı değiştir
      Array.prototype.forEach.call(el.favs.querySelectorAll('.chip'), function (ch) {
        var b = ch.querySelector('.chip-go'), on = b.dataset.id === curId;
        if (ch.classList.contains('on') !== on) { ch.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
      });
      return;
    }
    favSig = sig;
    if (!state.favs.length) { el.favs.hidden = true; el.favs.textContent = ''; return; }
    el.favs.hidden = false;
    el.favs.innerHTML = state.favs.map(function (f) {
      var on = cur && cityId(cur) === f.id;
      return '<span class="chip' + (on ? ' on' : '') + '"><button type="button" class="chip-go" data-id="' + esc(f.id) + '"' + (on ? ' aria-current="true"' : '') + '>' + esc(favLabel(f)) + '</button>' +
        '<button type="button" class="chip-x" data-rm="' + esc(f.id) + '" aria-label="' + esc(favLabel(f)) + ' favorilerden çıkar">' + uiIcon('close', 14) + '</button></span>';
    }).join('');
  }
  function syncFavBtn() {
    var b = $('favBtn'); if (!b || !state.city) return;
    var on = isFav(state.city);
    b.setAttribute('aria-pressed', on);
    b.setAttribute('aria-label', on ? 'Favorilerden çıkar' : 'Favorilere ekle');
    b.querySelector('svg').classList.toggle('filled', on);
  }
  function toggleFav() {
    var c = state.city, id = cityId(c);
    if (isFav(c)) state.favs = state.favs.filter(function (f) { return f.id !== id; });
    else {
      if (state.favs.length >= MAX_FAVS) { say('En fazla ' + MAX_FAVS + ' favori şehir ekleyebilirsin.'); return; }
      var fv = { id: id, name: c.name, admin: c.admin, country: c.country, lat: c.lat, lon: c.lon };
      if (c.dist) { fv.prov = c.prov; fv.dist = c.dist; if (c.dup) fv.dup = 1; if (c.mah) fv.mah = c.mah; }   // il/ilçe seçimi (bildirim sunucusuna da gider)
      state.favs.push(fv);
    }
    store(FAV_KEY, state.favs);
    renderFavs(); syncFavBtn();
  }
  el.favs.addEventListener('click', function (e) {
    var go = e.target.closest('[data-id]'), rm = e.target.closest('[data-rm]');
    if (rm) {
      state.favs = state.favs.filter(function (f) { return f.id !== rm.dataset.rm; });
      store(FAV_KEY, state.favs); renderFavs(); syncFavBtn();
    } else if (go) {
      var f = state.favs.filter(function (x) { return x.id === go.dataset.id; })[0];
      if (f) loadCity(f);
    }
  });

  // ---------- Mesaj ----------
  function say(text, retry) {
    el.msg.dataset.stale = '';
    el.msg.textContent = text || '';
    el.msg.hidden = !text;
    if (text && retry) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'retry'; b.textContent = 'Tekrar dene';
      b.addEventListener('click', retry); el.msg.appendChild(b);
    }
  }

  // ---------- Çevrimdışı: son başarılı veri ----------
  var wxMem = null, wxTimer = 0;   // bellekte tutulur: her geçişte tüm önbellek JSON'u okunup yazılmaz
  function wxAll() { if (!wxMem) wxMem = store(WX_KEY) || {}; return wxMem; }
  function wxFlush() {
    wxTimer = 0; if (!wxMem) return;
    // 0.9.1: kota dolarsa (iOS) sessizce vazgeçme; en eski şehri atıp tekrar dene, en az son şehir her zaman saklansın
    for (var tries = 0; tries < 6; tries++) {
      try { localStorage.setItem(WX_KEY, JSON.stringify(wxMem)); return; } catch (e) { /* kota/özel mod */ }
      var ids = Object.keys(wxMem).sort(function (a, b) { return wxMem[a].t - wxMem[b].t; });
      if (ids.length <= 1) return;
      delete wxMem[ids[0]];
    }
  }
  function saveWx(city, data) {
    var all = wxAll(), id = cityId(city), ids;
    all[id] = { city: city, data: data, t: Date.now() };
    ids = Object.keys(all).sort(function (a, b) { return all[b].t - all[a].t; });
    ids.slice(WX_MAX).forEach(function (k) { delete all[k]; });
    if (!wxTimer) wxTimer = setTimeout(function () { idle(wxFlush, 1500); }, 400);   // yazım ana akışın dışında, birleştirilerek
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden && wxTimer) { clearTimeout(wxTimer); wxFlush(); } });
  window.addEventListener('pagehide', function () { if (wxTimer) { clearTimeout(wxTimer); wxFlush(); } });
  function loadWx(city) {
    var all = wxAll(), h = all && all[cityId(city)];
    if (!h || !h.data || !h.data.current || Date.now() - h.t > WX_MAX_AGE || h.t > Date.now() + 60000) return null;
    return h;
  }
  function stamp(t) {
    var d = new Date(t), now = new Date(), hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    return d.toDateString() === now.toDateString() ? 'bugün ' + hm : d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' }) + ' ' + hm;
  }
  function stampFull(t) {   // 0.9.1: "25 Aralık 12:27" (tarih + saat; yıl farklıysa yıl da)
    var d = new Date(t), now = new Date(), hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    return d.toLocaleDateString('tr-TR', d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' }) + ' ' + hm;
  }
  function startMotion() {
    boot.motion = true;
    document.documentElement.classList.add('motion');   // simge animasyonları (.ic.anim) şimdi başlar
    if (boot.needle) { boot.needle = false; var nd = el.content.querySelector('.needle'); if (nd) nd.style.transform = 'rotate(' + nd.getAttribute('data-to') + 'deg)'; }
    var go = function () { buildFx(currentTheme); mark('motion'); };
    if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 400 }); else setTimeout(go, 0);
  }
  function hideSplash() {
    var s = $('splash');
    if (!s) { boot.booting = false; document.documentElement.classList.remove('boot'); if (boot.q) { var q0 = boot.q; boot.q = null; q0(); } return; }
    if (s.dataset.done) return;
    s.dataset.done = '1';
    var wait = Math.max(0, MIN_SPLASH - performance.now());   // ağır iş bitti; en az 300 ms'ye tamamlanana kadar bekle
    var run = function () {
      requestAnimationFrame(function () {
        // Tek karede: içerik görünür olur + animasyonu başlar + splash solmaya başlar (hepsi opacity/transform)
        document.documentElement.classList.remove('boot'); boot.booting = false;
        revealContent(380);
        s.classList.add('out'); mark('splash-out');
        var gone = function () { if (s.parentNode) s.parentNode.removeChild(s); mark('splash-gone'); };
        setTimeout(gone, reduceMotion() ? 160 : 460);
        // Dekoratif efektler (parçacıklar, simge animasyonları) geçiş bittikten sonra, 2 kare + kısa gecikmeyle
        setTimeout(function () { requestAnimationFrame(startMotion); }, reduceMotion() ? 0 : 520);
        if (boot.q) { var q = boot.q; boot.q = null; setTimeout(q, 0); }   // ertelenen ikincil iş (hava kalitesi) geçiş başladıktan sonra
      });
    };
    if (wait > 0) setTimeout(run, wait); else run();
  }
  window.addEventListener('online', function () { if (state.stale && state.city) { autoPending = false; loadCity(state.city); } else if (autoPending) scheduleAuto(); });   // masaüstü: çevrimdışıyken ertelenen yenileme, bağlantı dönünce bir kez
  // 0.9.1: bağlantı dönünce (iOS PWA'da 'online' olayı güvenilmez: öne gelme/sayfa gösterimi/aralıklı denemeler de) eski veri ya da hata ekranı sessizce güncellenir
  var recT = 0;
  function recover(force) {
    var city = state.retryCity || (state.stale && state.city);
    if (!city || navigator.onLine === false || document.visibilityState === 'hidden' || boot.booting) return;
    if (state.busy && Date.now() - state.busyT < BUSY_DEAD_MS) return;
    if (!force && Date.now() - recT < 15000) return;
    recT = Date.now(); loadCity(city, { silent: !!state.data, auto: true });
  }
  window.addEventListener('online', function () { recover(true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) recover(false); });
  window.addEventListener('pageshow', function () { recover(false); });
  window.addEventListener('focus', function () { recover(false); });
  setInterval(function () { recover(false); }, 30000);

  // ---------- Veri ----------
  function afterBoot(fn) { if (boot.booting) boot.q = fn; else fn(); }   // açılışta yalnızca sonuncusu çalışır
  var swPerf = null;   // son şehir geçişinin ölçümü (Performance API işaretleri + ms)
  function swm(n) { mark(n); if (swPerf) swPerf[n] = Math.round(performance.now() - swPerf.t0); }
  function applyFresh(city, data, opts) {
    var prev = state.city, sameCity = prev && cityId(prev) === cityId(city);
    state.city = city; state.data = data; state.stale = false; state.dataT = (opts && opts.t) || Date.now();
    el.content.classList.remove('is-stale');
    state.retryCity = null;
    if (!(opts && opts.fromCache) && el.msg.dataset.stale) say('');   // 0.9.1: güncel veri gelince 'eski veri' uyarısı kalkar
    if (opts && opts.aqJob) { if (state.aqCtl && state.aqCtl !== opts.aqJob.ctl) state.aqCtl.abort(); applyAQ(opts.aqJob, city); }
    else if (sameCity && (state.aqSilent || state.aqState === 'loading' || (state.aqState === 'ok' && Date.now() - (state.aqT || 0) < FRESH_MS))) { /* aynı şehir: hava kalitesi zaten var/yolda, yeniden istenmez */ }
    else { if (state.aqCtl) state.aqCtl.abort(); state.aq = null; state.aqState = 'loading'; afterBoot(function () { if (state.city === city) loadAQ(city); }); }
    store(LAST_KEY, city);
    if (!(opts && opts.fromCache)) { saveWx(city, data); if (window.HDTrack) window.HDTrack.record(city, data); }   // 0.9.2: değişmez tahmin kaydı (ağ yok)   // önbellekten gelen veri "şimdi alındı" diye yeniden damgalanmaz
    render(city, data, opts);
    mapHintSync();
    renderFavs();
    if (swPerf && swPerf.city === city && swPerf['sw-content'] == null) swm('sw-content');
    document.title = Math.round(data.current.temperature_2m) + '° ' + cityTitle(city) + ' · EYRIVO';
  }
  // 0.9.1: çevrimdışıyken harita kartı canlı veriye ulaşılamadığını açıkça söyler
  function mapHintSync() {
    var h = $('mapHint'); if (!h) return;
    if (h.dataset.orig === undefined) h.dataset.orig = h.textContent;
    h.textContent = navigator.onLine === false ? 'Çevrimdışı: harita ve radar canlı verisine ulaşılamıyor. Bağlantı gelince açılır.' : h.dataset.orig;
  }
  window.addEventListener('online', mapHintSync); window.addEventListener('offline', mapHintSync);
  function loadCity(city, o) {
    o = o || {};
    if (!o.auto && !o.silent && !o.cold) { state.userNav = true; try { if (city.gps) localStorage.removeItem(MANUAL_KEY); else localStorage.setItem(MANUAL_KEY, '1'); } catch (e) { } }   // kullanıcı kendi seçti: açılış konumu bunu ezmez (kalıcı: sonraki açılışlarda da)
    if (state.loadCtl) state.loadCtl.abort();
    var ctl = state.loadCtl = new AbortController(), timer = 0, cached = false, aqJob = null, showCache = null;
    state.busy = ctl; state.busyT = Date.now();
    // Şehir değişimi: ekran boşaltılmaz; eski içerik görünür kalır, başlıkta isim + küçük döner simge, veri gelince yumuşakça yer değiştirir
    var sw = !o.cold && !o.silent && !boot.booting && state.data && state.city && cityId(state.city) !== cityId(city);
    if (sw) {
      swPerf = { city: city, t0: performance.now() }; mark('sw-start');
      el.app.classList.add('switching');
      var h1 = el.content.querySelector('.hero h1'), sb = el.content.querySelector('.hero .sub');
      if (h1) h1.textContent = cityTitle(city);
      if (sb) { var lb = cityLabel(city), dt = sb.textContent.split(' · ').pop(); sb.textContent = lb + (lb ? ' · ' : '') + dt; }   // alt satırda eski şehrin adı kalmasın
      renderFavs(city); say('');
      hideSuggest();
      if (state.aqCtl) state.aqCtl.abort();
      aqJob = fetchAQ(city);   // tahminle paralel
      var hit0 = loadWx(city);
      if (hit0 && Date.now() - hit0.t <= SWITCH_CACHE_MAX) {   // son bilinen veri anında; arkada sessizce yenilenir
        cached = true; swPerf.cached = true;
        showCache = function () { applyFresh(city, hit0.data, { fromCache: true, soft: true, aqJob: aqJob, t: hit0.t }); aqJob = null; swm('sw-cache'); };
      }
    }
    if (o.cold) timer = setTimeout(function () { ctl.timedOut = true; ctl.abort(); }, COLD_TIMEOUT);   // yavaş ağda boş ekran yerine önbellek/hata
    hideSuggest();
    if (!o.silent && !sw) { say(''); el.app.classList.add('loading'); }
    var fcUrl = function (hv) {
      return API_FORECAST + '?latitude=' + city.lat + '&longitude=' + city.lon +
        '&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,wind_speed_10m,wind_direction_10m' +
        '&hourly=' + hv +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,uv_index_max,wind_speed_10m_max,wind_gusts_10m_max,sunrise,sunset' +
        '&forecast_days=10&past_days=1&timezone=auto&wind_speed_unit=kmh';   // past_days=1: basınç trendi için geriye dönük saatler (normalizeFc fazlalığı kırpar)
    };
    // Güvenlik ağı: Open-Meteo bir değişken adını reddederse (HTTP 400) bir kez yalnızca temel saatlik değişkenlerle tekrar dener;
    // ayrıntı paneli ek veri yoksa ilgili kartları zaten gizler.
    var req = (navigator.onLine === false ? Promise.reject(new TypeError('çevrimdışı')) : fetch(fcUrl(HOURLY_VARS), { signal: ctl.signal })).then(function (r) { return r.status === 400 ? fetch(fcUrl(HOURLY_SAFE), { signal: ctl.signal }) : r; });   // 0.9.1: çevrimdışıyken ağ denenmez (iOS'ta fetch uzun asılı kalabiliyordu), doğrudan son veriye geçilir   // ağ isteği önce yola çıkar, önbellek çizimi sonra
    if (showCache) showCache();
    return req
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (data) {
        data = normalizeFc(data);
        mark('data'); if (sw) swm('sw-data');
        if (state.loadCtl !== ctl) return;   // arada başka şehir seçildi: geç gelen eski yanıt ekranı ezmez
        state.wxT = Date.now();   // son BAŞARILI ağ güncellemesi (önbellekten çizim sayılmaz)
        if ((o.silent || cached) && state.data && state.data.current && data.current && state.data.current.time === data.current.time) { saveWx(city, data); if (state.stale) { state.stale = false; el.content.classList.remove('is-stale'); state.retryCity = null; if (el.msg.dataset.stale) say(''); document.title = Math.round(state.data.current.temperature_2m) + '° ' + cityTitle(city) + ' · EYRIVO'; if (state.aqState === 'error') { state.aqState = 'loading'; refreshInsights(); loadAQ(city); } } return; }   // aynı ölçüm: ekrana dokunma (eski veri uyarısı varsa kalkar)
        var aj = aqJob; aqJob = null;
        applyFresh(city, data, o.silent || cached ? { noReveal: true } : sw ? { soft: true, aqJob: aj } : null);
      })
      .catch(function (err) {
        if (err.name === 'AbortError' && !ctl.timedOut) return;
        var offline = (navigator.onLine === false || err instanceof TypeError) && !ctl.timedOut, hit = loadWx(city);
        if (hit) {
          // Eski veri güncelmiş gibi gösterilmez: uyarı çubuğu + soluk ana kart
          state.stale = true;
          if (!o.silent && !cached) {   // sessiz yenileme: ekrandaki önbellek verisi zaten çizili, yeniden çizilmez (yalnızca uyarı eklenir)
            state.city = city; state.data = hit.data; state.dataT = hit.t;
            if (state.aqCtl) state.aqCtl.abort();
            state.aq = null; state.aqState = 'error';
            store(LAST_KEY, city);
            render(city, hit.data);
            mapHintSync();
            renderFavs();
          }
          el.content.classList.add('is-stale');
          if (state.data && state.city === city) refreshInsights();   // eski veride kesin saatli öneri kalmasın
          document.title = cityTitle(city) + ' · EYRIVO';
          if (offline) say('Çevrimdışı · Son kaydedilen veri gösteriliyor · Son güncelleme: ' + stampFull(hit.t));   // 0.9.1: müdahale gerektirmeyen etiket (düğme yok); bağlantı gelince kendiliğinden güncellenir
          else say('Güncel veri alınamadı. Son kaydedilen veri gösteriliyor. Son güncelleme: ' + stampFull(hit.t) + '.', function () { loadCity(city); });
          el.msg.dataset.stale = '1'; state.retryCity = city;
        } else if (o.silent) {
          return;
        } else if (offline) {
          say('Çevrimdışı · Bu konum için kayıtlı veri yok. Bağlantı gelince otomatik güncellenecek.');
          state.retryCity = city;
        } else {
          say('Hava durumu alınamadı. İnternet bağlantını kontrol edip tekrar dene.', function () { loadCity(city); });
          state.retryCity = city;
        }
      })
      .then(function () {
        clearTimeout(timer);
        if (state.busy === ctl) state.busy = null;
        if (state.loadCtl !== ctl) return;
        el.app.classList.remove('loading'); el.app.classList.remove('switching'); hideSplash();
        if (sw && aqJob) { aqJob.ctl.abort(); aqJob = null; if (state.aqState === 'loading' && state.city) loadAQ(state.city); }   // hata: ekrandaki şehrin hava kalitesi yarım kalmasın
        if (sw && state.city) {   // hata durumunda başlık/çip, ekrandaki gerçek şehre geri döner
          var h = el.content.querySelector('.hero h1'); if (h && h.textContent !== cityTitle(state.city)) h.textContent = cityTitle(state.city);
          renderFavs();
        }
      });
  }

  // ---------- Masaüstü: arka plandan dönünce sessiz yenileme ----------
  // Kurulu Chrome PWA (Mac/Windows) uzun süre arka planda kalınca eski veri kalıyordu. Son başarılı güncelleme 5 dakikadan eskiyse
  // focus / visibilitychange / pageshow'da arka planda yenilenir; daha yeniyse hiç istek atılmaz. iPhone/iPad ve Android'in davranışı değişmez.
  var AUTO_MS = 5 * 60000, BUSY_DEAD_MS = 30000, autoTimer = 0, autoPending = false;
  var autoOn = !/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) && !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function scheduleAuto() { if (!autoOn) return; clearTimeout(autoTimer); autoTimer = setTimeout(autoRefresh, 400); }   // focus+visibilitychange+pageshow art arda gelir: tek işleme indir
  function autoRefresh() {
    if (!autoOn || boot.booting || !state.city || !state.data || document.visibilityState === 'hidden') return;
    if (Date.now() - (state.wxT || 0) < AUTO_MS) return;   // yeterince taze: API çağrısı yok
    if (navigator.onLine === false) { autoPending = true; return; }   // çevrimdışı: istek yok, 'online' olunca bir kez
    if (state.busy && Date.now() - state.busyT < BUSY_DEAD_MS) return;   // zaten bir yükleme sürüyor: ikinci yenileme başlatma (takılı kalmışsa loadCity eskisini iptal eder)
    autoPending = false;
    var city = state.city, wasStale = state.stale;
    // Hava kalitesi paralel, ekran "yükleniyor"a dönmeden (eski değer yeni gelene kadar kalır)
    if (state.aqCtl) state.aqCtl.abort();
    var job = fetchAQ(city); state.aqCtl = job.ctl; state.aqSilent = true;
    job.p.then(function (a) {
      state.aqSilent = false;
      if (job.ctl !== state.aqCtl || state.city !== city) return;
      state.aq = a; state.aqState = 'ok'; state.aqT = Date.now(); refreshInsights();
    }, function () { state.aqSilent = false; });   // başarısız: eski değer kalır
    loadCity(city, { silent: true }).then(function () { if (wasStale && !state.stale) say(''); });
  }
  window.addEventListener('focus', scheduleAuto);
  window.addEventListener('pageshow', scheduleAuto);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') scheduleAuto(); });

  // ---------- Şehir arama (hibrit) ----------
  // Türkiye il/ilçe: yerel veriden (places.js + locations-tr.json), tekrar geocode edilmez. Dünya: Open-Meteo geocoder.
  function geocode(q, count, signal) {
    return fetch(API_GEO + '?count=' + count + '&language=tr&name=' + encodeURIComponent(q), { signal: signal })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        return (j.results || []).map(function (x) {
          return { name: x.name, admin: x.admin1 || '', country: x.country || '', cc: x.country_code || '', lat: x.latitude, lon: x.longitude };
        });
      });
  }
  var qs = { id: 0, q: '', local: null, world: null, worldErr: false };   // son aramanın durumu (yerel + dünya sonuçları ayrı gelir)
  function isTr(c) { return c.cc === 'TR' || c.country === 'Türkiye'; }
  function suggestSub(c) {   // ikinci satır: "İstanbul · Türkiye", "Türkiye", "England · United Kingdom"
    if (c.mah) return [c.dist, c.prov].filter(Boolean).join(' · ');   // mahalle: "Kadıköy · İstanbul"
    return [c.admin && c.admin !== c.name ? c.admin : '', c.country || (c.prov ? 'Türkiye' : '')].filter(Boolean).join(' · ');
  }
  var MAH_OFFLINE_MSG = 'Bu mahalle listesi çevrimdışıyken henüz kullanılamıyor.';
  function searchHints() {   // hafif tie-break: açık şehrin ve favorilerin ili (yanlış sonucu zorla yukarı taşımaz)
    var h = [];
    if (state.city && state.city.prov) h.push(state.city.prov);
    state.favs.forEach(function (f) { if (f.prov && h.indexOf(f.prov) < 0) h.push(f.prov); });
    return h;
  }
  // Mahalle sonuçları koordinatsız gelir; seçilince yalnızca o ilin dosyası istenir. Dosya yoksa (çevrimdışı) sakin bir mesaj gösterilir.
  function chooseCity(c) {
    if (c && c.pend && window.HDPlaces) {
      window.HDPlaces.resolve(c).then(function (full) { loadCity(full); }).catch(function () { say(MAH_OFFLINE_MSG); });
      return;
    }
    loadCity(c);
  }
  function localSearch(q) {
    return ensurePlaces().then(function () { return window.HDPlaces.search(q, 8, searchHints()); }).catch(function () { return []; });
  }
  function hideSuggest() {
    qs.id++; clearTimeout(timer); if (state.geoCtl) state.geoCtl.abort();   // yoldaki arama sonuçları listeyi geri açmasın (seçim/kapatma sonrası)
    el.suggest.hidden = true; el.suggest.textContent = ''; state.items = []; state.active = -1; el.q.setAttribute('aria-expanded', 'false');
  }
  function showSuggest(items) {
    state.items = items; state.active = -1;
    el.suggest.innerHTML = items.map(function (c, i) {
      return '<li role="option" id="s' + i + '"><button type="button" data-i="' + i + '"><b>' + esc(c.name) + '</b><span>' + esc(suggestSub(c)) + '</span></button></li>';
    }).join('');
    el.suggest.hidden = false; el.q.setAttribute('aria-expanded', 'true');
  }
  function mergeItems() {
    var loc = qs.local || [], world = qs.world || [];
    if (loc.length) world = world.filter(function (c) { return !isTr(c); });   // Türkiye il/ilçesi yerel veriden geldiyse geocoder'ın Türkiye eşleşmeleri (aynı yer, köy, mahalle) gizlenir
    return loc.concat(world).slice(0, 10);
  }
  function paintSuggest() {
    var items = mergeItems();
    if (items.length) { say(''); showSuggest(items); return; }
    if (qs.local === null || (qs.world === null && !qs.worldErr)) return;   // sonuçlardan biri hâlâ bekleniyor
    hideSuggest();
    if (qs.mahMsg) { say(MAH_OFFLINE_MSG); return; }
    say(qs.worldErr ? 'Şehir araması şu an çalışmıyor. Biraz sonra tekrar dene.' : '"' + qs.q + '" için şehir bulunamadı. Yazımı kontrol et.');
  }
  function pick(i) { var c = state.items[i]; if (!c) return; el.q.value = ''; chooseCity(c); }
  function setActive(i) {
    state.active = i;
    Array.prototype.forEach.call(el.suggest.children, function (li, k) { li.classList.toggle('act', k === i); });
    if (i >= 0) el.q.setAttribute('aria-activedescendant', 's' + i); else el.q.removeAttribute('aria-activedescendant');
  }
  (function () {   // dar ekranda (<380 px) kısa placeholder: ana anlam (şehir, ilçe, mahalle) korunur
    var mq = window.matchMedia && matchMedia('(max-width: 379px)');
    function ph() { el.q.placeholder = mq && mq.matches ? 'Şehir, ilçe, mahalle ara' : 'Şehir, ilçe veya mahalle ara'; }
    ph(); if (mq && mq.addEventListener) mq.addEventListener('change', ph);
  })();
  var timer;
  el.q.addEventListener('focus', function () { ensurePlaces().then(function () { return window.HDPlaces.load().then(function () { return window.HDPlaces.loadMahIndex().catch(function () { /* çevrimdışı: aramada sakin mesaj */ }); }); }).catch(function () { /* yazınca yeniden denenir */ }); }, { once: true });   // yerel liste yazmaya başlamadan hazır olsun
  // iOS adres otomatik doldurması ("Kadıköy İstanbul 34730 Türkiye") tek seferde uzun değer yazar ve bazen yalnızca 'change' tetikler.
  // Değer posta kodu/ülke ekinden arındırılır; otomatik doldurma/yapıştırma ise 300 ms beklemeden hemen işlenir.
  function cleanQuery(v) {
    return v.replace(/\b\d{5}\b/g, ' ').replace(/\b(türkiye|turkiye|turkey)\b/gi, ' ').replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function runQuery(immediate) {
    clearTimeout(timer);
    var q = cleanQuery(el.q.value), id;
    if (q.length < 2) { qs.id++; if (state.geoCtl) state.geoCtl.abort(); hideSuggest(); qs.last = ''; return; }
    if (q === qs.last && !el.suggest.hidden) return;   // aynı değer için input + change art arda gelirse ikinci kez işleme
    qs.last = q; id = ++qs.id;
    qs.q = q; qs.local = null; qs.world = null; qs.worldErr = false;
    localSearch(q).then(function (r) { if (id !== qs.id) return; qs.local = r; qs.mahMsg = !!(r && (r._blocked || r._mahFail) && !r.length); paintSuggest(); });   // yerel sonuçlar hemen
    function geo() {
      if (state.geoCtl) state.geoCtl.abort();
      var ctl = state.geoCtl = new AbortController();
      geocode(q, 12, ctl.signal).then(function (items) { if (id !== qs.id) return; qs.world = items; paintSuggest(); })
        .catch(function (e) { if (e.name === 'AbortError' || id !== qs.id) return; qs.world = []; qs.worldErr = true; paintSuggest(); });
    }
    if (immediate) geo(); else timer = setTimeout(geo, 300);
  }
  el.q.addEventListener('input', function (e) {
    var t = e && e.inputType;
    runQuery(!!t && t !== 'insertText' && t !== 'deleteContentBackward' && t !== 'deleteContentForward' && t !== 'insertCompositionText');   // yapıştırma/otomatik doldurma/öneri seçimi: hemen
  });
  el.q.addEventListener('change', function () { runQuery(true); });   // bazı otomatik doldurmalar yalnızca change tetikler
  el.q.addEventListener('keydown', function (e) {
    var n = state.items.length;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); setActive((state.active + 1) % n); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); setActive((state.active - 1 + n) % n); }
    else if (e.key === 'Escape') { hideSuggest(); }
  });
  el.form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearTimeout(timer);
    if (state.items.length) { pick(state.active >= 0 ? state.active : 0); return; }
    var q = cleanQuery(el.q.value);
    if (q.length < 2) return;
    localSearch(q).then(function (loc) {   // liste henüz çıkmadan Enter: önce yerel Türkiye sonucu, yoksa geocoder'ın ilk sonucu
      if (loc.length) { el.q.value = ''; chooseCity(loc[0]); return; }
      return geocode(q, 12).then(function (items) {
        if (items.length) { el.q.value = ''; loadCity(items[0]); } else say('"' + q + '" için şehir bulunamadı. Yazımı kontrol et.');
      });
    }).catch(function () { say('Şehir araması şu an çalışmıyor. Biraz sonra tekrar dene.'); });
  });
  el.suggest.addEventListener('click', function (e) { var b = e.target.closest('[data-i]'); if (b) pick(+b.dataset.i); });
  document.addEventListener('click', function (e) { if (!e.target.closest('.top')) hideSuggest(); });

  // ---------- Türkiye il → ilçe seçimi (places.js + locations-tr.json ilk dokunuşta yüklenir) ----------
  window.HD = { load: function (c) { el.q.value = ''; loadCity(c); }, current: function () { return state.city; }, say: say };
  var placesLoad = null;
  function ensurePlaces() {
    if (window.HDPlaces) return Promise.resolve();
    if (placesLoad) return placesLoad;
    placesLoad = (injectInline('lazy-places-js', 'js') ? Promise.resolve() : loadExternal('places.js', 'js'))
      .then(function () { if (!window.HDPlaces) throw new Error('places.js eksik'); })
      .catch(function (e) { placesLoad = null; throw e; });
    return placesLoad;
  }
  $('locBtn').innerHTML = uiIcon('pin', 20);
  $('locBtn').addEventListener('click', function () {
    var b = this;
    ensurePlaces().then(function () { window.HDPlaces.open(b); })
      .catch(function () { say('İl/ilçe listesi yüklenemedi. Bağlantını kontrol edip tekrar dene.'); });
  });

  // Saatlik ayrıntı paneli (hourly.js): veri/durum erişimi yalnızca bu dar arayüzle; panel kendi isteği atmaz
  var panelCtx = {
    state: state, $: $, esc: esc, round: round, num: num, deg: deg, hm: hm, parts: parts, describe: describe, weatherIcon: weatherIcon, uiIcon: uiIcon,
    windFrom: windFrom, uvClass: uvClass, UV_CLASSES: UV_CLASSES, reduceMotion: reduceMotion, stamp: stamp, cityId: cityId, app: el.app, store: store, feedbackSnap: fbSnapshot, cityTitle: cityTitle
  };
  if (window.HDHourly) window.HDHourly.init(panelCtx);
  if (window.HDDetail) window.HDDetail.init(panelCtx);
  if (window.HDFeedback) window.HDFeedback.init(panelCtx);
  if (window.HDPollen) window.HDPollen.init(panelCtx);
  if (window.HDStars) window.HDStars.init(panelCtx);
  if (window.HDObs) window.HDObs.init(panelCtx);
  if (window.HDReliab) window.HDReliab.init(panelCtx);
  if (window.HDTrack) window.HDTrack.init(panelCtx);
  if (window.HDHistory) window.HDHistory.init(panelCtx);
  if (window.HDBird) window.HDBird.init(panelCtx);


  // ---------- Başlangıç ----------
  $('searchIcon').innerHTML = uiIcon('search', 18);
  renderFavs();
  setTimeout(hideSplash, 12000);  // son çare: ağ zaman aşımı (8 sn) zaten hata/önbellek gösterir
  var startCity = store(LAST_KEY) || DEFAULT_CITY;
  if (startCity.gps) startCity = Object.assign({}, startCity, { name: 'Son bilinen konum' });   // eski GPS noktası, yeni konum alınana kadar 'güncel' diye gösterilmez
  var warm = loadWx(startCity);
  if (warm && Date.now() - warm.t <= FRESH_MS && navigator.onLine !== false) {
    // Taze önbellek: ağ beklenmeden hemen çiz, arka planda sessizce yenile
    applyFresh(startCity, warm.data, { noReveal: true, fromCache: true, t: warm.t });
    hideSplash();
    loadCity(startCity, { silent: true });
  } else loadCity(startCity, { cold: true });

  // ---------- Açılışta mevcut konum ----------
  // Her yeni açılışta önce son kullanılan konum hızlıca açılır; arka planda tarayıcının kendi konum izni/sistemiyle mevcut konum alınır.
  // Başarılıysa o koordinata geçilir (tüm konuma bağlı modüller loadCity → render zinciriyle yenilenir). Hata/ret/zaman aşımı/çevrimdışı: sessizce mevcut davranış.
  // Favorilere dokunulmaz. Kullanıcı bu arada kendi seçim yaptıysa (ya da arama/panel açıksa) konum sonucu uygulanmaz. Yalnızca açılışta; sonradan otomatik geri dönüş yok.
  var GEO_KEY = 'hd2:geo';
  function locating(on) { document.documentElement.classList.toggle('locating', !!on); }
  function userBusy() { return !!state.userNav || (el.q && (el.q.value || document.activeElement === el.q)) || !!document.querySelector('.sheet-wrap.open'); }
  function applyLocation(lat, lon, force) {
    var L = window.HDLocate, tries = 0;
    (function go() {
      if (boot.booting && tries++ < 150) { setTimeout(go, 150); return; }   // açılış animasyonu bitsin
      if (!force && userBusy()) return;
      var d = L.decide(lat, lon, state.city, state.favs);
      if (d.act === 'keep') {
        if (state.city && state.city.gps && state.city.name !== 'Mevcut konum') loadCity(Object.assign({}, state.city, { name: 'Mevcut konum' }), { silent: true });   // doğrulandı: artık güncel konum
        if (force) { try { localStorage.removeItem(MANUAL_KEY); } catch (e) { } }
        return;
      }
      var cold = !state.data;
      if (d.act === 'fav') { if (force) { try { localStorage.removeItem(MANUAL_KEY); } catch (e) { } } loadCity(d.city, { auto: true, cold: cold }); return; }
      var c = L.makeCity(lat, lon);   // ad tahmini yok: yalnızca 'Mevcut konum'; veri gerçek koordinatla gelir
      if (state.city && cityId(state.city) === c.id) return;
      loadCity(c, force ? {} : { auto: true, cold: !state.data });
    })();
  }
  // startLocate(force): force=true yalnızca kullanıcı "Mevcut konumumu kullan" düğmesine bastığında (kullanıcı dokunuşu → izin penceresi serbest).
  // Otomatik (açılış) çağrı: izin 'granted' ise sessizce; ilk kullanımda bir kez sorar; reddedilmişse ya da kullanıcı kendi şehrini seçmişse HİÇ konum istemez (pil/izin penceresi yok).
  function startLocate(force) {
    var L = window.HDLocate;
    if (!L || !navigator.geolocation) return;
    if (navigator.onLine === false) { if (force) say('Çevrimdışısın; mevcut konum alınamadı.'); return; }
    var manual = null; try { manual = localStorage.getItem(MANUAL_KEY); } catch (e) { manual = null; }
    if (!force && !L.autoUpdate(manual)) return;
    var rec = null; try { rec = store(GEO_KEY); } catch (e) { rec = null; }
    var mark = function (patch) { var r = Object.assign({}, rec || {}, patch); rec = r; try { store(GEO_KEY, r); } catch (e) { } };
    var ask = function (st) {
      if (!force && !L.shouldAsk(st, rec, Date.now())) return;
      if (force && st === 'denied') { say('Konum izni kapalı. iPhone: Ayarlar → Gizlilik → Konum Servisleri → Safari/EYRIVO bölümünden açabilirsin.'); return; }
      locating(true); var lt = setTimeout(function () { locating(false); }, 12000);
      if (!(rec && rec.asked)) mark({ asked: Date.now() });
      try {
        navigator.geolocation.getCurrentPosition(function (p) {
          clearTimeout(lt); locating(false);
          var c = p && p.coords; if (!c || !L.validCoords(c.latitude, c.longitude, c.accuracy)) { if (force) say('Konum alınamadı.'); return; }
          mark({ ok: Date.now(), deny: undefined });
          applyLocation(c.latitude, c.longitude, force);
        }, function (err) {
          clearTimeout(lt); locating(false);
          if (err && err.code === 1) mark({ deny: Date.now() });   // reddedildi: otomatik olarak bir daha sorulmaz
          if (force) say(err && err.code === 1 ? 'Konum izni verilmedi.' : 'Konum alınamadı.');
        }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
      } catch (e) { clearTimeout(lt); locating(false); }
    };
    if (navigator.permissions && navigator.permissions.query) navigator.permissions.query({ name: 'geolocation' }).then(function (r) { ask(r.state); }, function () { ask(''); });
    else ask('');
  }
  window.HD.locate = function () { startLocate(true); };
  startLocate(false);
})();
