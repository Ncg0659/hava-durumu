// 0.9.2: tahmin geçmişi kaydı (değişmez) + doğruluk değerlendirmesi (yeterli veri eşiği, yağış isabet/yanlış alarm/kaçırma ayrı)
'use strict';
const assert = require('node:assert/strict');
const K = require('../track.js'), I = require('../insights.js');
let n = 0; const t = (name, fn) => { fn(); n++; };
function data(day0, rain) {
  const time = [], T = [], P = [], PP = [], G = [];
  for (let d = -1; d < 3; d++) for (let h = 0; h < 24; h++) { const dt = new Date(Date.parse(day0 + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10); time.push(dt + 'T' + String(h).padStart(2, '0') + ':00'); T.push(10 + h / 4); P.push(rain && d === 0 && h === 10 ? 3 : 0); PP.push(20); G.push(30 + h); }
  return { current: { time: day0 + 'T12:00' }, hourly: { time, temperature_2m: T, precipitation: P, precipitation_probability: PP, wind_gusts_10m: G } };
}
const city = { lat: 41.0123, lon: 28.9791 };
t('anlık görüntü: bugün/yarın/öbür gün, konum 2 ondalık, öncesi yok', () => {
  const r = K.snapshot(city, data('2026-12-10', true), Date.parse('2026-12-10T09:00:00Z'));
  assert.deepEqual(r.map((x) => x.l), [0, 1, 2]); assert.equal(r[0].id, '41.01,28.98'); assert.equal(r[0].p, 3); assert.equal(r[0].d, '2026-12-10'); assert.equal(r[0].gust, 53); assert.ok(r[0].c.startsWith('2026-12-10'));
  assert.deepEqual(K.snapshot(null, {}, 0), []); assert.deepEqual(K.snapshot(city, { hourly: {} }, 0), []);
});
t('değişmez: aynı konum+gün+öngörü süresi için ilk kayıt kalır', () => {
  const a = K.append([], K.snapshot(city, data('2026-12-10', true), Date.parse('2026-12-10T09:00:00Z')));
  const b = K.append(a, K.snapshot(city, data('2026-12-10', false), Date.parse('2026-12-10T15:00:00Z')));
  assert.equal(b.length, a.length); assert.equal(b.find((x) => x.l === 0).p, 3, 'sonradan gelen farklı tahmin üzerine yazmaz');
  const c = K.append(b, K.snapshot(city, data('2026-12-11', false), Date.parse('2026-12-11T09:00:00Z')));   // ertesi günün 0. öngörüsü yeni kayıt
  assert.deepEqual(c.filter((x) => x.d === '2026-12-11').map((x) => x.l).sort(), [0, 1]);   // aynı gün için farklı öngörü süreleri ayrı kayıt
});
t('sınırlar: konum başına en çok 60, en eski gün atılır', () => {
  let log = []; for (let i = 0; i < 40; i++) log = K.append(log, K.snapshot(city, data(new Date(Date.parse('2026-01-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10), false), 0));
  assert.equal(log.length, 60); assert.ok(log[0].d > '2026-01-05');
});
function logFor(days, mk) { let log = []; for (let i = 0; i < days; i++) { const d = new Date(Date.parse('2026-10-01T00:00:00Z') + i * 86400000).toISOString().slice(0, 10); log = K.append(log, K.snapshot(city, data(d, mk(i)), Date.parse(d + 'T06:00:00Z'))); } return log; }
function obsFor(log, f) { const o = {}; log.forEach((r) => { o[r.d] = f(r); }); return { '41.01,28.98': o }; }
t('yetersiz veri: eşik altında "enough:false"; oranlar yok', () => {
  const log = logFor(3, () => true), r = K.evaluate(log, obsFor(log, () => ({ tmax: 12, tmin: 8, precip: 4, gust: 40 })), '2026-12-20', 30);
  assert.equal(r.enough, false); assert.ok(r.n < r.need);
});
t('yeterli veri: sıcaklık sapması, isabet/yanlış alarm/kaçırma ayrı', () => {
  const log = logFor(30, (i) => i % 2 === 0);   // çift günler "yağış tahmin edildi" (3 mm)
  // gözlem: çift günlerin yarısı tuttu, tek günlerin bir kısmı kaçırıldı
  const obs = obsFor(log, (r) => { const i = Math.round((Date.parse(r.d) - Date.parse('2026-10-01')) / 86400000); return { tmax: 12.5 - 1, tmin: 8, precip: (i % 4 === 0 ? 5 : i % 3 === 0 ? 2 : 0), gust: 40 }; });
  const r = K.evaluate(log, obs, '2026-12-20', 90); assert.equal(r.enough, true);
  const p = r.byLead[0].precip; assert.ok(p.hit > 0 && p.falseAlarm > 0 && p.miss > 0); assert.equal(p.hit + p.falseAlarm + p.miss + p.correctNeg, p.n);
  assert.ok(p.pod !== null && p.far !== null); assert.ok(r.all.temp.n > 0); assert.equal(typeof r.all.temp.mae, 'number');
});
t('çok az olay: isabet/yanlış alarm oranı verilmez (null)', () => {
  const log = logFor(30, (i) => i === 3), r = K.evaluate(log, obsFor(log, () => ({ tmax: 15, tmin: 8, precip: 0, gust: 40 })), '2026-12-20', 90);
  assert.equal(r.byLead[0].precip.pod, null); assert.equal(r.byLead[0].precip.far, null);
});
t('ERA5 gecikmesi: son 6 gün doğrulanmaz; kaynak etiketi istasyon demez', () => {
  const log = logFor(30, () => false), obs = obsFor(log, () => ({ tmax: 15, tmin: 8, precip: 0, gust: 40 }));
  const r = K.evaluate(log, obs, '2026-10-20', 30); const late = K.wanted(log, '2026-10-20'); assert.ok(late['41.01,28.98'].to <= '2026-10-14');
  assert.match(r.source, /yeniden analiz/); assert.ok(!/istasyon ölçümü\b(?! değil)/.test(r.source));
});
t('arşiv ayrıştırma + adres', () => {
  const o = K.parseArchive({ daily: { time: ['2026-12-01'], temperature_2m_max: [9.1], temperature_2m_min: [3], precipitation_sum: [0.4], wind_gusts_10m_max: [38] } });
  assert.deepEqual(o['2026-12-01'], { tmax: 9.1, tmin: 3, precip: 0.4, gust: 38 }); assert.equal(K.parseArchive({}), null);
  assert.match(K.archiveUrl('41.01,28.98', '2026-12-01', '2026-12-02'), /archive-api\.open-meteo\.com.*start_date=2026-12-01/);
});
// ---- yağış zamanlaması (insights) ----
function hourly(day, wet, prec) {   // 24 saat; wet: yağışlı saat dizini kümesi
  const h = { time: [], temperature_2m: [], weather_code: [], precipitation_probability: [], precipitation: [], wind_speed_10m: [], uv_index: [], is_day: [] };
  for (let i = 0; i < 24; i++) { h.time.push(day + 'T' + String(i).padStart(2, '0') + ':00'); h.temperature_2m.push(14); h.weather_code.push(wet.has(i) ? 61 : 3); h.precipitation_probability.push(wet.has(i) ? 80 : 5); h.precipitation.push(wet.has(i) ? (prec ? prec[i] : 1) : 0); h.wind_speed_10m.push(8); h.uv_index.push(0); h.is_day.push(1); }
  return h;
}
function sum(wet, nowIdx, prec) {
  const day = '2026-12-10', h = hourly(day, wet, prec), dl = { time: [day], sunrise: [day + 'T07:00'], sunset: [day + 'T17:00'], temperature_2m_max: [15], temperature_2m_min: [10] };
  return I.daySummary({ h: h, dl: dl, j: 0, nowIdx: nowIdx, curTemp: 14, aq: null });
}
t('yaklaşıyor: 1–2 saat içinde başlayacak', () => assert.match(sum(new Set([15, 16]), 14), /Yağış yaklaşıyor: yaklaşık 15:00 sıralarında/));
t('devam ediyor + dinme saati; eğilim: şiddetlenebilir / zayıflayabilir', () => {
  const up = sum(new Set([14, 15, 16]), 14, Object.assign({}, { 14: 0.4, 15: 2, 16: 3 })); assert.match(up, /Şu an yağış var/); assert.match(up, /şiddetlenebilir/); assert.match(up, /17:00 sıralarında dinmesi/);
  const dn = sum(new Set([14, 15, 16]), 14, { 14: 3, 15: 1, 16: 0.5 }); assert.match(dn, /zayıflayabilir/);
});
t('ikinci dalga: ≥3 saat kuru aradan sonra yeniden yağış', () => {
  assert.match(sum(new Set([10, 11, 12, 18, 19]), 10), /yeniden yağış ihtimali var/); assert.ok(!/yeniden/.test(sum(new Set([10, 11, 13]), 10)), '2 saatlik boşluk ikinci dalga sayılmaz');
});
t('aralıklı: boşluklu uzun dönem; zamanlama belirsizse not', () => {
  assert.match(sum(new Set([9, 10, 12, 13, 15, 16]), 5), /aralıklı/);
  const h = new Set([15]); const r = sum(h, 5); assert.ok(typeof r === 'string');
});
t('dakika hassasiyeti yok: hiçbir metin dakika içermez', () => { ['x'].forEach(() => { const s = sum(new Set([15, 16]), 14); assert.ok(!/:\d[1-9]/.test(s) && !/\bdakika\b/.test(s)); }); });
console.log('track.test.js: ' + n + ' grup geçti');
