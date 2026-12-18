# Otopark Kontrol Otomasyonu - Web Arayüzü

Flutter kullanılmadan, saf HTML / CSS / JavaScript ile yazılmış arayüz.
Backend (FastAPI, `backend/main.py`) değiştirilmeden bu arayüzle çalışır.

## Dosyalar

- `index.html`: giriş ekranı (personel / yönetici)
- `dashboard.html`: panel, kroki, aktif araçlar, faturalar, finans
- `css/style.css`: tüm görünüm
- `js/api.js`: backend istekleri (`API_BASE` adresi burada)
- `js/login.js`: giriş mantığı
- `js/dashboard.js`: ekran ve iş mantığı

## Çalıştırma

1. Backend'i çalıştırın (`uvicorn main:app --reload --port 8000`).
2. Bu klasörde basit bir sunucu başlatın:
   ```
   python -m http.server 5500
   ```
3. Tarayıcıda `http://localhost:5500` adresini açın.

`index.html` dosyasına çift tıklayarak da açabilirsiniz, ama ANPR görselleri ve
bazı tarayıcılar için yerel sunucu kullanmak daha güvenilirdir.

Backend farklı bir bilgisayarda çalışıyorsa `js/api.js` içindeki `API_BASE`
değerini (ör. `http://192.168.1.10:8000/api`) değiştirin.
