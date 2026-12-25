// Açılışta mevcut konum: saf karar mantığı
'use strict';
const assert = require('node:assert/strict');
const L = require('../locate.js');
let n = 0; const t = (name, fn) => { fn(); n++; };
t('koordinat doğrulama', () => {
  assert.equal(L.validCoords(40.9, 29.0, 20), true); assert.equal(L.validCoords(NaN, 29), false); assert.equal(L.validCoords(91, 0), false); assert.equal(L.validCoords(10, 181), false);
  assert.equal(L.validCoords(0, 0), false); assert.equal(L.validCoords('40', '29'), false); assert.equal(L.validCoords(null, null), false); assert.equal(L.validCoords(40, 29, 300000), false); assert.equal(L.validCoords(40, 29, undefined), true);
});
t('konum şehri: yalnızca "Mevcut konum", 3 ondalık, il/ilçe alanı yok', () => {
  const c = L.makeCity(40.99712, 29.03456);
  assert.equal(c.lat, 40.997); assert.equal(c.lon, 29.035); assert.equal(c.gps, 1); assert.equal(c.name, 'Mevcut konum'); assert.equal(c.admin, ''); assert.equal(c.country, ''); assert.equal('prov' in c, false); assert.equal('dist' in c, false); assert.equal(c.id, 'gps:41.00,29.04');
  assert.equal(L.nearestPlace, undefined);   // ilçe adı tahmini yok
});
t('karar: mevcut şehre yakınsa değişmez; favoriye yakınsa o favori; aksi halde konum', () => {
  const cur = { lat: 40.9712, lon: 29.0512 }, favs = [{ id: 'a', lat: 40.9712, lon: 29.0512 }, { id: 'b', lat: 39.9179, lon: 32.8627 }];
  assert.equal(L.decide(40.972, 29.052, cur, favs).act, 'keep');
  const f = L.decide(39.918, 32.863, cur, favs); assert.equal(f.act, 'fav'); assert.equal(f.city.id, 'b');
  assert.equal(L.decide(38.4, 27.1, cur, favs).act, 'gps'); assert.equal(L.decide(38.4, 27.1, null, []).act, 'gps'); assert.equal(L.decide(38.4, 27.1, null, null).act, 'gps');
  const favsBefore = JSON.stringify(favs); L.decide(39.918, 32.863, cur, favs); assert.equal(JSON.stringify(favs), favsBefore);   // favoriler değişmez
});
t('izin: reddedildiyse sormaz; verildiyse sessizce; istem durumunda red 7 gün hatırlanır', () => {
  const now = Date.now();
  assert.equal(L.shouldAsk('denied', null, now), false); assert.equal(L.shouldAsk('granted', { deny: now }, now), true);
  assert.equal(L.shouldAsk('prompt', null, now), true); assert.equal(L.shouldAsk('', null, now), true);
  assert.equal(L.shouldAsk('prompt', { deny: now - 86400000 }, now), false); assert.equal(L.shouldAsk('', { deny: now - 8 * 86400000 }, now), false);   // 0.9.0: reddedilen izin otomatik hiç tekrar istenmez
  assert.equal(L.shouldAsk('prompt', { asked: now - 1000 }, now), false); assert.equal(L.shouldAsk('prompt', { ok: now - 1000 }, now), false);   // iOS ana ekran: izin 'prompt' görünse de ilk kullanımdan sonra sorulmaz
  assert.equal(L.shouldAsk('granted', { asked: now, deny: now }, now), true); assert.equal(L.shouldAsk('prompt', {}, now), true);
  assert.equal(L.autoUpdate(null), true); assert.equal(L.autoUpdate('1'), false);   // kullanıcı kendi şehrini seçtiyse açılışta GPS ile değiştirilmez
});
console.log('locate.test.js: ' + n + ' grup geçti');
