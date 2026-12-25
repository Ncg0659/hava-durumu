// 0.9.2: ensemble kararlılığı + model uyumu (saf hesaplar). Anahtar adları gerçek Open-Meteo yanıtıyla doğrulandı (51 üye: <değişken>, <değişken>_memberNN).
'use strict';
const assert = require('node:assert/strict');
const R = require('../reliab.js'), AdvEns = require('../advanced/ensemble.js');
let n = 0; const t = (name, fn) => { fn(); n++; };
function times(days) { const o = []; for (let d = 0; d < days; d++) for (let h = 0; h < 24; h++) o.push('2026-12-2' + (5 + d) + 'T' + String(h).padStart(2, '0') + ':00'); return o; }
// 51 üyeli ensemble: sd = üyeler arası sıcaklık yayılımı; wet = ıslak üye sayısı (1. gün)
function ens(sd, wet, days) {
  const T = times(days || 3), h = { time: T }, N = 51;
  for (let m = 0; m < N; m++) {
    const sfx = m === 0 ? '' : '_member' + String(m).padStart(2, '0'), off = ((m % 5) - 2) * sd / 1.41;
    h['temperature_2m' + sfx] = T.map(() => 10 + off); h['wind_speed_10m' + sfx] = T.map(() => 12);
    h['precipitation' + sfx] = T.map((x, i) => (i < 24 && m < wet) ? 0.5 : 0);   // ıslak üye: gün toplamı 12 mm
  }
  return { hourly: h };
}
t('51 üye anahtar kalıbı: yüksek kararlılık, düşük yayılım', () => {
  const r = R.ensemble(ens(0.3, 0)); assert.equal(r.ok, true); assert.equal(r.members, 51); assert.equal(r.level, 'high'); assert.equal(r.days.length, 3);
  assert.match(r.reason, /aynı sonucu/);
});
t('sıcaklık yayılımı büyükse düşük/orta', () => {
  assert.equal(R.ensemble(ens(2.2, 0)).level, 'medium'); assert.equal(R.ensemble(ens(5, 0)).level, 'low');
  assert.match(R.ensemble(ens(5, 0)).reason, /sıcaklık/);
});
t('yağış: üyeler ikiye bölünürse (ıslak oranı 0.25–0.75) düşük + açıklama', () => {
  const r = R.ensemble(ens(0.3, 25)); assert.equal(r.days[0].level, 'low'); assert.equal(r.days[0].split, true); assert.match(r.reason, /ikiye ayrılıyor/);
});
t('hepsi ıslak/hepsi kuru → yağış bölünmesi yok', () => { assert.equal(R.ensemble(ens(0.3, 51)).days[0].split, false); assert.equal(R.ensemble(ens(0.3, 0)).days[0].split, false); });
t('yetersiz üye / veri yok → "Güven seviyesi hesaplanamadı", sayı yok', () => {
  const j = ens(0.3, 0); Object.keys(j.hourly).forEach((k) => { if (/_member(0[5-9]|[1-5]\d)$/.test(k)) delete j.hourly[k]; });
  const r = R.ensemble(j); assert.equal(r.ok, false); assert.equal(r.text, 'Güven seviyesi hesaplanamadı');
  assert.equal(R.ensemble(null).ok, false); assert.equal(R.ensemble({ hourly: { time: [] } }).ok, false);
});
t('gün sayısı: en çok 3; eksik saatli gün atlanır', () => {
  assert.equal(R.ensemble(ens(0.3, 0, 5)).days.length, 3);
  const j = ens(0.3, 0, 2); j.hourly.time = j.hourly.time.slice(0, 30); Object.keys(j.hourly).forEach((k) => { if (k !== 'time') j.hourly[k] = j.hourly[k].slice(0, 30); });
  assert.equal(R.ensemble(j).days.length, 1);
});
t('advanced/ensemble.js ile aynı kademeyi verir (tutarlılık)', () => {
  const j = ens(2.2, 0), a = AdvEns.parse(j); assert.ok(a.data); assert.equal(a.data.days[0].confidence, R.ensemble(j).days[0].level);
});
// çoklu model
function multi(over) {
  const T = times(3), h = { time: T }; over = over || {};
  R.CFG.mod.models.forEach((m, i) => {
    const o = over[m] || {}; h['temperature_2m_' + m] = T.map(() => 10 + (o.dt || 0) + i * 0.2); h['precipitation_' + m] = T.map((x, k) => (k < 24 ? (o.rain || 0) / 24 : 0)); h['wind_gusts_10m_' + m] = T.map(() => 30 + (o.dg || 0));
  }); return { hourly: h };
}
t('modeller uyumlu → yüksek', () => { const r = R.agreement(multi()); assert.equal(r.ok, true); assert.equal(r.level, 'high'); assert.equal(r.models.length, 5); });
t('modeller yağışta ayrışırsa düşük + bağımsız model kavramı', () => {
  const r = R.agreement(multi({ gfs_seamless: { rain: 6 }, icon_seamless: { rain: 5 } })); assert.equal(r.level, 'low'); assert.equal(r.days[0].split, true); assert.match(r.reason, /yağışın olup olmayacağında/);
});
t('bir model farklı sıcaklık → orta/düşük; çelişen tahmin gizlenmez (tablo tüm modelleri içerir)', () => {
  const r = R.agreement(multi({ ukmo_seamless: { dt: 3 } })); assert.ok(['medium', 'low'].includes(r.level)); assert.equal(r.models.length, 5);
});
t('3\'ten az model → hesaplanamadı; eksik model atlanır ve listelenir', () => {
  const j = multi(); ['gfs_seamless', 'icon_seamless', 'ukmo_seamless'].forEach((m) => delete j.hourly['temperature_2m_' + m]);
  const r = R.agreement(j); assert.equal(r.ok, false); assert.equal(r.text, 'Güven seviyesi hesaplanamadı');
  const j2 = multi(); delete j2.hourly.precipitation_ukmo_seamless; const r2 = R.agreement(j2); assert.equal(r2.ok, true); assert.deepEqual(r2.skipped, ['ukmo_seamless']);
});
t('önbellek: küçük özet, 3 saat tazelik, geleceğe ait zaman damgası geçersiz', () => {
  const c = R.compact(R.ensemble(ens(0.3, 0)), R.agreement(multi()), 1000); assert.ok(JSON.stringify(c).length < 2500);
  assert.equal(R.fresh(c, 1000 + 3 * 3600 * 1000 - 1), true); assert.equal(R.fresh(c, 1000 + 3 * 3600 * 1000 + 1), false); assert.equal(R.fresh(c, 500), false);
});
t('yüzde/doğruluk sayısı üretilmez', () => { const s = JSON.stringify([R.ensemble(ens(0.3, 0)), R.agreement(multi())]); assert.ok(!/accuracy|dogruluk|percent/i.test(s)); });
console.log('reliab.test.js: ' + n + ' grup geçti');
