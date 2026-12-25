# EYRIVO 0.9.2 — Meteorolojik doğruluk ve geri bildirim (ÖNİZLEME; ana sürüme birleştirilmedi)
- **Tahmin güveni kartı:** iki AYRI kavram. (1) Ensemble kararlılığı: ECMWF IFS 51 üyesinin sıcaklık/yağış/rüzgârda ayrışması → Yüksek/Orta/Düşük + sade gerekçe; yağışta üyeler ıslak/kuru diye ikiye bölünürse "Düşük". (2) Model uyumu: ECMWF, GFS, ICON, Météo-France, UK Met Office aynı günü benzer görüyor mu (sıcaklık, yağış, hamle). İkisi de doğruluk yüzdesi DEĞİLDİR; eşikler sezgisel/kalibre edilmemiştir. Yeterli veri yoksa "Güven seviyesi hesaplanamadı". Çelişen modeller gizlenmez (tablo).
- **Ağ:** kart veriyi yalnızca dokununca indirir (≈70 KB), 3 saat önbelleğe alır; çevrimdışıyken istek yok; veri tasarrufu açıkken otomatik yenileme yok. Ana tahmin kaynağı değişmedi.
- **Tahmin geçmişi altyapısı:** her taze tahminin günlük özeti DEĞİŞTİRİLEMEZ biçimde kaydedilir (≈1 km konum, oluşturma zamanı, geçerlilik günü, 0/1/2 gün öngörü). Rapor (7/30/90 gün) yalnızca yeterli doğrulanmış gün olunca ve ERA5 YENİDEN ANALİZİYLE (istasyon ölçümü değil) hesaplanır; yağış isabet / yanlış alarm / kaçırma ayrı; yeterli veri yokken yüzde gösterilmez. Kullanıcı gözlemleri ayrı katmandır.
- **Yağış zamanlaması:** günlük özet artık "yağış yaklaşıyor", devam/dinme saati, şiddetlenebilir/zayıflayabilir, aralıklı ve ikinci dalga ifadelerini saatlik veriyle üretir; zamanlama belirsizse söyler. Dakika hassasiyeti YOK (Türkiye'de 15 dk veri gerçek değil). Radar geçmişi tahmin olarak kullanılmaz. Bildirim kuralları değişmedi.
- **Geri bildirim (şema 2, VARSAYILAN KAPALI):** yeni seçenekler (hamle, gök gürültüsü, güneş önerisi) ve "Faydalı oldu mu?" modül geri bildirimi YALNIZCA config'te `HD_FB_SCHEMA = 2` verilirse açılır; çünkü canlı Worker bunları reddeder. Worker değişiklikleri `worker/src/feedback.js` içinde hazır ve testli, canlıya DAĞITILMADI. `OBS_ENABLED`, `config.js` ve canlı Worker değişmedi.
- Performans: açılışta ağ isteği artmadı (dış istek 5 → 5, boşta 0, çevrimdışı 0); yerel dosya +2 (reliab.js, track.js).
- **0.9.2 tamamlama (revizyon):** (1) `worker/test/maplayers.test.mjs` Harita V2 mimarisine göre yeniden yazıldı (eski testler 0.8.x noktasal API'sini sınıyordu; eski dosya eski modülle 13/13 geçiyor, yani gerçek regresyon yok; aynı 13 konu yeni API ile 13/13 + `tests/map.test.js` 24 grup + tarayıcı 50/50). (2) Geri bildirim şema 2 AYRI test Worker'ında (`worker/wrangler.test.toml`, yerel workerd + yerel KV) uçtan uca denendi; canlı Worker/KV'ye dokunulmadı. (3) "Faydalı oldu mu?" bağlantıları ilgili panellerin altına eklendi (hava kalitesi, polen, yıldız gözlem, kuş göçü, harita, bildirimler, sürüş, günlük yaşam, hissedilen, basınç, görüş, yağış zamanlaması); şema 2 kapalıyken hiçbiri görünmez. Yeni modül kimliği: `aq`.

# EYRIVO 0.9.1 — Çevrimdışı hata düzeltmesi
- **Kök neden:** son başarılı hava verisi 24 saatten eskiyse çevrimdışı açılışta hiç gösterilmiyor, "veri alınamıyor" ekranı çıkıyordu.
- Son başarılı veri artık 14 güne kadar saklanır ve "Son kaydedilen veri gösteriliyor. Son güncelleme: 25 Aralık 12:27" uyarısıyla gösterilir.
- Yerel depolama kotası dolarsa en eski şehir atılıp yeniden denenir (son şehir her zaman saklanır).
- Çevrimdışıyken ağ denenmez (iOS fetch asılması); doğrudan son veri.
- Bağlantı dönünce (online, öne gelme, sayfa gösterimi, 30 sn aralık) eski veri / hata ekranı sessizce güncellenir; uyarı kalkar.
- Çevrimdışıyken harita kartı canlı veriye ulaşılamadığını yazar.

# EYRIVO 0.9.0 — Harita V2, Manrope, konum izni
- **Harita V2:** altı katman (Sıcaklık, Radar, Yağış, Rüzgâr, Bulut, Basınç), elle zaman çizgisi (Oynat yok), 512 px radar (yumuşatma kapalı, opaklık 0.72), tam ekran, stil yüklenmeden katman eklenirken oluşan hatalara karşı koruma.
- **Ortak yazı tipi:** Manrope (OFL, yerel WOFF2 değişken, latin + latin-ext, tabular rakamlar); çevrimdışı önbellekte. Logo ve kart düzenleri değişmedi.
- **Konum izni:** izin penceresi gereksiz yere tekrar açılmaz; reddedilmişse bir daha sorulmaz; elle seçilen şehir korunur; "Mevcut konumumu kullan" düğmesi; son GPS şehri "Son bilinen konum" olarak gösterilir.
- Bildirim altyapısı, Worker, `config.js` ve OBS_ENABLED değişmedi.

# EYRIVO 0.8.1 — Kuş Göç Takvimi
- **Kuş Göç Takvimi:** bölgede yılın bu döneminde beklenebilen göç hareketini gösteren MEVSİMSEL REHBER. Canlı kuş konumu/sayısı yok; "yakınınızda…" iddiası yok.
- **Veri:** `bird-migration-tr.json` (yerel, ~9 KB, sürümlü): 5 bölge (İstanbul/Boğaz, Marmara, Hatay/Belen, Doğu Karadeniz, Türkiye geneli), aylık, grup düzeyinde (Leylekler, Yırtıcı kuşlar, Pelikanlar, Turnalar, Su kuşları). Seviye üretim yöntemi, güven düzeyi ve kaynak kimlikleri dosyanın içinde yazılı. Harici API yok; çevrimdışı çalışır.
- **Bölge eşleme:** koordinat tabanlı kaba kutu eşlemesi (ilçe tahmini yok); sınıra yakınsa kesin sınır iddiası yapılmaz; Türkiye dışı konumda modül görünmez.
- **Kart:** yalnızca göç hareketi olan aylarda (Düşük/Orta/Yoğun) görünür; sakin ve yalnızca kışlama aylarında gizlidir.
- **Panel:** dönem + seviye, öne çıkan gruplar (takip edilebilir; yalnızca cihazda), 12 aylık yatay şerit, yıllık özet, kısa hava bilgisi (betimleyici), kaynaklar.
- Bildirim eklenmedi; yalnızca gelecekteki bildirimlere uygun olay yapısı (`events()`). Worker'a dokunulmadı. OBS_ENABLED varsayılan kapalı.

# EYRIVO 0.8.1 — Geçmişe Yolculuk
- **Geçmişe Yolculuk:** seçili takvim günü (varsayılan bugün) için son 10 yılın aynı günü: en sıcak / en soğuk / en yağışlı / ortalama gündüz sıcaklığı, yıl listesi (sıcaklık, hava, yağış, kar), tek sade grafik, bugünün tahmini ile son 10 yıl ortalaması.
- **Veri:** Open-Meteo Historical Weather (Archive) API `https://archive-api.open-meteo.com/v1/archive` (ERA5, ücretsiz, anahtarsız, CC BY 4.0). Konum başına TEK istek (önceki 10 takvim yılı); gün değiştirmek ağ isteği atmaz. İstenen alanlar: `temperature_2m_max/min`, `precipitation_sum`, `snowfall_sum`, `wind_speed_10m_max`, `weather_code`.
- **Önbellek:** koordinat (2 ondalık) başına en çok 3 konum, 30 gün (Ocak başında 1 gün). Çevrimdışıyken eldeki kayıt "Önbellekten gösteriliyor · Son güncelleme" ile gösterilir; kayıt yoksa kart gizlenir.
- **Lazy:** ana hava çizildikten ~2 sn sonra, ayrı istekle. Hata/zaman aşımı (25 sn)/boş yanıt/eksik yıl ana ekranı bozmaz; geç gelen eski konum cevabı yeni konuma yazılmaz.
- **Dil:** "rekor", "iklim normali" yok; yalnızca "son 10 yılın en sıcak 5 Ekim’i" gibi örneklem içi ifadeler. Karşılaştırma ≥ 5 yıl veri varsa gösterilir.
- **29 Şubat:** yalnızca artık yıllar; eksik yıllar 28 Şubat/1 Mart ile doldurulmaz.
- OBS_ENABLED varsayılan kapalı; Worker'a dokunulmadı.

# EYRIVO 0.8.1 — bölgesel gözlem özeti
- Geri bildirim döngüsü kapandı: gözlemler Worker'da toplulaştırılır; yeterli sayıda güncel ve tutarlı gözlem varsa ana ekranda "Bölgedeki son gözlemler" kartı ve "Bölgesel Gözlemler" paneli görünür. Tahmin ve gözlem iki ayrı katmandır; gözlem tahmini değiştirmez.
- Eşikler (sabit, ayarlanabilir): son 30 dk · aynı bölge · en az 5 farklı cihaz · baskın cevap ≥ %70. Eşik yoksa kart hiç görünmez.
- Bölge: mahalle · ilçe, yoksa ilçe, yoksa ~5 km hücre (11 km değil).
- Aynı cihazın tekrarı: günlük dönen rastgele anonim jeton (sunucuda hash'lenir, ham saklanmaz); bir cihaz bir kategoride tek oy.
- Geri bildirim sonrası "Teşekkürler. Gözlemini kaydettik." + seçilen gözlem + kısa kullanım notu.
- Worker: `OBS_ENABLED=1` ile açılır (varsayılan kapalı). Cron/bildirim kuralları değişmedi.

# EYRIVO 0.8.0 — sürüm notları

## 0.8.0'da yeni
- **Geri bildirim sistemi:** "Hava doğru mu?" ve "Bu öneri uygun mu?" yalnızca butonlarla; yazı ve kullanıcı bilgisi yok. Worker'da anonim `/feedback` ucu (günlük sınır, 90 gün saklama).
- **Akıllı öneri tutarlılığı:** ana ekran, saatlik ve öneri kartları aynı ortak bağlamı kullanır.
- **Polen / Alerji:** Open-Meteo + CAMS; 3 seviye (Düşük/Orta/Yüksek, CAMS/EEA tür eşikleri), ham tanecik/m³ ayrıntıda; veri yoksa kart gösterilmez.
- **Yıldız Gözlem:** "Bu gece yıldızları görmek için hava uygun mu?" Meteorolojik gözlem uygunluğu (0–10, en çok 9), gerçek astronomik alacakaranlığa göre en iyi zaman, Ay evresi/aydınlanma/doğuş-batış (yerel hesap, harici API yok), saatlik şerit. Işık kirliliği dahil değildir.
- Hava kalitesi kartındaki eski Polen bölümü kaldırıldı; hava kalitesi isteğinden polen alanları çıkarıldı. Saatlik isteğe bulut katmanları eklendi (aynı istek).
- 0.7.3'teki tüm özellikler korunur.

## Cloudflare Worker
Geri bildirim uçları için Worker güncellendi (yalnızca ekleme). Bildirim cron'u ve ciddi hava uyarısı kuralları değişmedi.


## 0.9.2 platform uyumluluk düzeltmesi
- Masaüstünde (fare) yatay şeritler (saatlik tahmin vb.) gizli kaydırma çubuklu olduğundan fareyle kaydırılamıyordu (24 saatin ~10'u görünür). Artık fareyle sürükleyerek kaydırılır; sürükleme bir saate dokunma sayılmaz. Dokunmatik davranış ve tasarım aynı.
- Güncelleme: sw.js her zaman sunucudan doğrulanır (updateViaCache none); kayıt sırasında zaten başlamış kurulum kaçırılmaz; "Güncelle" bekleyen sürümü etkinleştiremezse yalnızca kabuk önbelleği temizlenip ağdan yenilenir (kullanıcı verisi korunur); açık sekme için kontrol aralığı 10 dk.
- Ana ekran yerleşimi: ortak boşluk sistemi (kartlar arası 12 px, kart içi 10 px, iç boşluk 14/16 px; ≤360 px'te 12/12). Bağımsız kartlar (Tahmin güveni, Yıldız Gözlem, Polen, Kuş Göçü, Gözlem, Geçmiş) aynı ikon/başlık/durum/açıklama hizasında; Tahmin güveni bölümleri ayırıcıyla ayrıldı.
