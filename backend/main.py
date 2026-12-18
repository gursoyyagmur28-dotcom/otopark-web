# Ortam değişkenlerine erişmek için os modülünü içe aktarır
import os
# Plaka ve fatura numarası gibi metinlerde desen eşleştirme/temizleme için re modülünü içe aktarır
import re
# Tarih ve saat hesaplamaları (park süresi, aylık/yıllık ciro aralıkları) için datetime sınıflarını içe aktarır
from datetime import datetime, timedelta
# Görüntü işleme (yeniden boyutlandırma, kırpma, gri tonlama, kontrast) için OpenCV'yi içe aktarır
import cv2
# Görüntüden metin/plaka okuma (OCR) yapmak için easyocr kütüphanesini içe aktarır
import easyocr
# Ham görüntü baytlarını sayısal matrise (numpy array) çevirmek için numpy'yi içe aktarır
import numpy as np
# Web API uç noktaları, dosya yükleme ve HTTP hata yanıtları için FastAPI bileşenlerini içe aktarır
from fastapi import FastAPI, File, HTTPException, UploadFile
# Farklı port/IP'lerden gelen tarayıcı isteklerine (CORS) izin vermek için middleware'i içe aktarır
from fastapi.middleware.cors import CORSMiddleware
# Veri setindeki görsel dosyalarını HTTP yanıtı olarak döndürmek için FileResponse'u içe aktarır
from fastapi.responses import FileResponse
# İstek/yanıt veri modellerini tanımlamak ve doğrulamak için Pydantic BaseModel'i içe aktarır
from pydantic import BaseModel
# Veritabanı bağlantısı ve ham SQL sorgularını güvenli çalıştırmak için SQLAlchemy araçlarını içe aktarır
from sqlalchemy import create_engine, text
# Benzersiz anahtar (UNIQUE) çakışmalarını yakalamak için IntegrityError'ı içe aktarır
from sqlalchemy.exc import IntegrityError

# Veritabanı bağlantı dizesini ortam değişkeninden okur; yoksa varsayılan yerel MySQL adresini kullanır
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "mysql+pymysql://root:root@localhost:3306/otopark_db?charset=utf8mb4",
)
# Bağlantı havuzu ve kopuk bağlantıları test etme (pool_pre_ping=True) ile SQLAlchemy motorunu oluşturur
engine = create_engine(DATABASE_URL, pool_pre_ping=True)

# Veri seti görsellerinin bulunduğu klasör yolunu main.py konumuna göre belirler
DATASET_DIR = os.path.join(os.path.dirname(__file__), "dataset_plates", "images_with_texts")

# FastAPI uygulama nesnesini oluşturur
app = FastAPI(title="Otopark Otomasyonu API")

# Frontend'den (farklı origin/IP) gelen tüm HTTP metotlarına ve başlıklarına CORS izni verir
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# İngilizce karakter seti ve CPU üzerinde çalışacak şekilde EasyOCR okuyucusunu başlatır
reader = easyocr.Reader(["en"], gpu=False)

# Standart Türkiye plaka formatına uygun düzenli ifade (01-81 il kodu + 1-3 harf + 2-4 rakam)
TR_PLATE_REGEX = re.compile(r"\b(0[1-9]|[1-7][0-9]|8[01])[A-Z]{1,3}[0-9]{2,4}\b")
# Kırpılmış/boşluksuz metinlerde esnek plaka eşleştirme deseni (2 rakam + 1-3 harf + 2-4 rakam)
FLEX_PLATE_REGEX = re.compile(r"[0-9]{2}[A-Z]{1,3}[0-9]{2,4}")

# Aylık ciro kartlarında kullanılacak kısa Türkçe ay adları sözlüğü
TR_MONTHS_SHORT = {
    1: "Oca",
    2: "Şub",
    3: "Mar",
    4: "Nis",
    5: "May",
    6: "Haz",
    7: "Tem",
    8: "Ağu",
    9: "Eyl",
    10: "Eki",
    11: "Kas",
    12: "Ara",
}


# Verilen yıl ve ay için ayın ilk anı (dahil) ile bir sonraki ayın ilk anını (hariç) döndürür
def _month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    # İlgili ayın 1. günü 00:00:00 başlangıç zamanı
    start = datetime(year, month, 1, 0, 0, 0)
    # Aralık ayındaysa bir sonraki yılın Ocak ayına, değilse aynı yılın bir sonraki ayına geçer
    if month == 12:
        end = datetime(year + 1, 1, 1, 0, 0, 0)
    else:
        end = datetime(year, month + 1, 1, 0, 0, 0)
    return start, end


# 'tarifeler' tablosu yoksa oluşturur ve tablo boşsa varsayılan binek/kamyon ücretlerini ekler
def init_db_tables():
    # Tek bir işlem (transaction) bloğu açarak tablo oluşturma ve varsayılan kayıt ekleme işini yapar
    with engine.begin() as conn:
        conn.execute(
            text("""
                CREATE TABLE IF NOT EXISTS tarifeler (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    binek_saatlik DECIMAL(10,2) NOT NULL DEFAULT 80.00,
                    kamyon_saatlik DECIMAL(10,2) NOT NULL DEFAULT 100.00,
                    guncellenme_tarihi TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    PRIMARY KEY (id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_turkish_ci
            """)
        )
        # Tarifeler tablosunda kayıt olup olmadığını kontrol eder
        row = conn.execute(text("SELECT id FROM tarifeler ORDER BY id ASC LIMIT 1")).mappings().first()
        # Hiç tarife kaydı yoksa varsayılan değerleri (40.00 ve 60.00) ekler
        if not row:
            conn.execute(
                text("""
                    INSERT INTO tarifeler (binek_saatlik, kamyon_saatlik)
                    VALUES (80.00, 100.00)
                """)
            )


# FastAPI uygulaması ayağa kalkarken veritabanı tarife tablosunun hazır olmasını sağlar
@app.on_event("startup")
def on_startup():
    init_db_tables()


# Açık veritabanı bağlantısı üzerinden güncel binek ve kamyon saatlik ücretlerini okur
def get_tariffs(conn) -> dict:
    init_db_tables()
    row = conn.execute(
        text("SELECT binek_saatlik, kamyon_saatlik FROM tarifeler ORDER BY id ASC LIMIT 1")
    ).mappings().first()
    # Satır bulunamazsa emniyet amaçlı varsayılan tarife sözlüğü döner
    if not row:
        return {"binek_saatlik": 80.0, "kamyon_saatlik": 100.0}
    return {
        "binek_saatlik": float(row["binek_saatlik"]),
        "kamyon_saatlik": float(row["kamyon_saatlik"]),
    }


# OCR veya ham metinden harf/rakam dışındaki karakterleri temizleyip plaka formatını yakalar
def extract_plate(raw_text: str) -> str | None:
    # Metni büyük harfe çevirir ve A-Z ile 0-9 dışındaki tüm karakterleri siler
    cleaned = re.sub(r"[^A-Z0-9]", "", str(raw_text or "").upper())
    if not cleaned:
        return None
    # Baştaki 'TR' ülke kodunu (örneğin TR34ABC123) plaka metninden ayırır
    if cleaned.startswith("TR") and len(cleaned) > 6 and cleaned[2:4].isdigit():
        cleaned = cleaned[2:]
    # Önce sıkı Türkiye plaka desenini arar
    match = TR_PLATE_REGEX.search(cleaned)
    if match:
        return match.group(0)
    # Bulamazsa daha esnek plaka desenini arar; eşleşirse döner, yoksa None verir
    flex = FLEX_PLATE_REGEX.search(cleaned)
    return flex.group(0) if flex else None


# İlgili yıl için mevcut fatura numaralarına bakıp sıradaki 'FAT-YYYY-XXXX' numarasını üretir
def generate_next_invoice_no(conn, year: int) -> str:
    rows = conn.execute(
        text("SELECT fatura_no FROM faturalar WHERE fatura_no LIKE :prefix"),
        {"prefix": f"FAT-{year}-%"},
    ).mappings().all()
    # İlk fatura numarasının 1001 olması için başlangıç tabanını 1000 tutar
    max_seq = 1000
    for r in rows:
        # Fatura numarasının sonundaki sayısal kısmı yakalar
        m = re.search(r"-(\d+)$", str(r["fatura_no"] or ""))
        if m:
            val = int(m.group(1))
            if val > max_seq:
                max_seq = val
    return f"FAT-{year}-{max_seq + 1}"


# Giriş isteği gövde modeli
class LoginIn(BaseModel):
    username: str
    password: str


# Şifre değiştirme isteği gövde modeli
class ChangePasswordIn(BaseModel):
    user_id: int
    current_password: str
    new_password: str


# Yeni personel oluşturma isteği gövde modeli
class CreatePersonnelIn(BaseModel):
    username: str
    password: str
    title: str
    role: str = "personel"


# Tarife güncelleme isteği gövde modeli
class TariffIn(BaseModel):
    binek_saatlik: float
    kamyon_saatlik: float


# Araç giriş isteği gövde modeli
class EntryIn(BaseModel):
    plate: str
    model: str
    vehicle_type: str = "Binek"
    slot_code: str
    user_id: int


# Parktaki aracı düzenleme isteği gövde modeli
class UpdateVehicleIn(BaseModel):
    plate: str | None = None
    slot_code: str | None = None
    model: str
    vehicle_type: str = "Binek"


# Araç çıkış ve fatura kesme isteği gövde modeli
class ExitIn(BaseModel):
    record_id: int
    payment_method: str
    user_id: int


# Dakika cinsinden park süresini 'X saat Y dk' veya 'Y dk' metnine çevirir
def format_duration(minutes: int) -> str:
    # En az 1 dakika olacak şekilde sınırlar ve tamsayıya çevirir
    minutes = max(1, int(minutes))
    hours, mins = divmod(minutes, 60)
    if hours > 0:
        return f"{hours} saat {mins} dk"
    return f"{mins} dk"


# Park süresini yukarı tam saate (60 dk bloklara) yuvarlayıp araç türüne göre ücret hesaplar
def calculate_fee(minutes: int, vehicle_type: str, tariffs: dict) -> float:
    # Örneğin 1 dk -> 1 blok, 60 dk -> 1 blok, 61 dk -> 2 blok
    blocks = max(1, (max(1, minutes) + 59) // 60)
    # Araç türü Kamyon ise kamyon tarifesini, değilse binek tarifesini alır
    hourly_rate = tariffs["kamyon_saatlik"] if vehicle_type == "Kamyon" else tariffs["binek_saatlik"]
    return round(blocks * hourly_rate, 2)

#     # İlk 15 dakika ücretsiz; 15 dakikayı aşan çıkışlarda toplam dakikayı 60 dk bloklara yukarı yuvarlayarak ücret hesaplar
# def calculate_fee(minutes: int, vehicle_type: str, tariffs: dict) -> float:
#     if minutes <= 15:
#         return 0.0

#     # 16..60 dk -> 1 blok, 61..120 dk -> 2 blok, 121..180 dk -> 3 blok
#     blocks = (minutes + 59) // 60

#     # Araç türü Kamyon ise kamyon tarifesini, değilse binek tarifesini alır
#     hourly_rate = tariffs["kamyon_saatlik"] if vehicle_type == "Kamyon" else tariffs["binek_saatlik"]
#     return round(blocks * hourly_rate, 2)


# Kullanıcı adı ve şifreyi kontrol edip aktif kullanıcı bilgilerini döndürür
@app.post("/api/login")
def login(payload: LoginIn):
    with engine.connect() as conn:
        row = conn.execute(
            text("""
                SELECT
                    id,
                    kullanici_adi AS username,
                    rol AS role,
                    unvan AS title
                FROM kullanicilar
                WHERE kullanici_adi = :username
                  AND sifre_ozeti = :password
                  AND aktif_mi = 1
                LIMIT 1
            """),
            {"username": payload.username.strip(), "password": payload.password},
        ).mappings().first()

    # Eşleşen aktif kullanıcı yoksa 401 Yetkisiz hatası döndürür
    if not row:
        raise HTTPException(status_code=401, detail="Geçersiz kullanıcı adı veya şifre")
    return dict(row)


# Kullanıcının mevcut şifresini doğrulayıp yeni şifre ile günceller
@app.post("/api/users/change-password")
def change_password(payload: ChangePasswordIn):
    current_pw = payload.current_password
    new_pw = payload.new_password.strip()

    # Yeni şifre uzunluğunu en az 4 karakter olacak şekilde doğrular
    if len(new_pw) < 4:
        raise HTTPException(status_code=400, detail="Yeni şifre en az 4 karakter olmalıdır")

    with engine.begin() as conn:
        # Kullanıcı satırını işlem süresince kilitler (FOR UPDATE)
        user_row = conn.execute(
            text("""
                SELECT id, sifre_ozeti
                FROM kullanicilar
                WHERE id = :uid AND aktif_mi = 1
                FOR UPDATE
            """),
            {"uid": payload.user_id},
        ).mappings().first()

        if not user_row:
            raise HTTPException(status_code=404, detail="Kullanıcı bulunamadı")

        # Mevcut şifre eşleşmiyorsa 400 hatası verir
        if user_row["sifre_ozeti"] != current_pw:
            raise HTTPException(status_code=400, detail="Mevcut şifre hatalı")

        # Şifreyi veritabanında günceller
        conn.execute(
            text("UPDATE kullanicilar SET sifre_ozeti = :new_pw WHERE id = :uid"),
            {"new_pw": new_pw, "uid": payload.user_id},
        )

    return {"ok": True, "message": "Şifre başarıyla güncellendi"}


# Aktif durumdaki tüm kullanıcı/personel kayıtlarını listeler
@app.get("/api/personnel")
def get_personnel():
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT
                    id,
                    kullanici_adi AS username,
                    rol AS role,
                    unvan AS title,
                    aktif_mi AS is_active
                FROM kullanicilar
                WHERE aktif_mi = 1
                ORDER BY id ASC
            """)
        ).mappings().all()
    return [dict(r) for r in rows]


# Yeni personel ekler veya daha önce pasife alınmış aynı kullanıcı adlı kaydı yeniden aktifleştirir
@app.post("/api/personnel")
def create_personnel(payload: CreatePersonnelIn):
    username = payload.username.strip()
    password = payload.password.strip()
    title = payload.title.strip()
    raw_role = payload.role.strip().lower()
    # Rol yalnızca 'admin' veya 'personel' olarak normalize edilir
    role = "admin" if raw_role == "admin" else "personel"

    if not username or not password or not title:
        raise HTTPException(status_code=400, detail="Kullanıcı adı, şifre ve unvan zorunludur")

    with engine.begin() as conn:
        existing = conn.execute(
            text("SELECT id, aktif_mi FROM kullanicilar WHERE kullanici_adi = :username FOR UPDATE"),
            {"username": username},
        ).mappings().first()

        if existing:
            # Zaten aktif bir kullanıcı varsa çakışma hatası döner
            if int(existing["aktif_mi"]) == 1:
                raise HTTPException(status_code=400, detail="Bu kullanıcı adı zaten kullanımda")
            # Pasif kayıt varsa bilgileri yenileyip aktif_mi = 1 yapar
            conn.execute(
                text("""
                    UPDATE kullanicilar
                    SET sifre_ozeti = :password, rol = :role, unvan = :title, aktif_mi = 1
                    WHERE id = :id
                """),
                {"password": password, "role": role, "title": title, "id": existing["id"]},
            )
            user_id = existing["id"]
        else:
            # Yeni kullanıcı satırı ekler ve oluşan ID'yi alır
            res = conn.execute(
                text("""
                    INSERT INTO kullanicilar (kullanici_adi, sifre_ozeti, rol, unvan, aktif_mi)
                    VALUES (:username, :password, :role, :title, 1)
                """),
                {"username": username, "password": password, "role": role, "title": title},
            )
            user_id = res.lastrowid

    return {"ok": True, "id": user_id, "username": username, "role": role, "title": title}


# Belirtilen personeli soft-delete (aktif_mi = 0) ile pasife alır; kendi hesabını silmeyi engeller
@app.delete("/api/personnel/{personnel_id}")
def delete_personnel(personnel_id: int, user_id: int | None = None, actor_id: int | None = None):
    effective_actor = user_id if user_id is not None else actor_id
    if effective_actor is not None and personnel_id == effective_actor:
        raise HTTPException(status_code=400, detail="Kendi aktif hesabınızı silemezsiniz")

    with engine.begin() as conn:
        row = conn.execute(
            text("SELECT id, aktif_mi FROM kullanicilar WHERE id = :pid FOR UPDATE"),
            {"pid": personnel_id},
        ).mappings().first()

        if not row or int(row["aktif_mi"]) == 0:
            raise HTTPException(status_code=404, detail="Aktif personel bulunamadı")

        conn.execute(
            text("UPDATE kullanicilar SET aktif_mi = 0 WHERE id = :pid"),
            {"pid": personnel_id},
        )

    return {"ok": True, "id": personnel_id}


# Güncel saatlik tarife ücretlerini döndürür
@app.get("/api/tariffs")
def get_tariffs_endpoint():
    with engine.connect() as conn:
        return get_tariffs(conn)


# Binek ve kamyon saatlik tarife ücretlerini günceller ve güncel tarifeyi döndürür
@app.put("/api/tariffs")
def update_tariffs_endpoint(payload: TariffIn):
    if payload.binek_saatlik <= 0 or payload.kamyon_saatlik <= 0:
        raise HTTPException(status_code=400, detail="Ücretler 0'dan büyük olmalıdır")

    with engine.begin() as conn:
        init_db_tables()
        row = conn.execute(text("SELECT id FROM tarifeler ORDER BY id ASC LIMIT 1")).mappings().first()
        if row:
            conn.execute(
                text("""
                    UPDATE tarifeler
                    SET binek_saatlik = :binek, kamyon_saatlik = :kamyon
                    WHERE id = :id
                """),
                {
                    "binek": round(float(payload.binek_saatlik), 2),
                    "kamyon": round(float(payload.kamyon_saatlik), 2),
                    "id": row["id"],
                },
            )
        else:
            conn.execute(
                text("""
                    INSERT INTO tarifeler (binek_saatlik, kamyon_saatlik)
                    VALUES (:binek, :kamyon)
                """),
                {
                    "binek": round(float(payload.binek_saatlik), 2),
                    "kamyon": round(float(payload.kamyon_saatlik), 2),
                },
            )
        return get_tariffs(conn)


# Aktif park yerlerini ve o an 'PARKTA' durumunda olan aracın plakasını birleştirerek döndürür
@app.get("/api/slots")
def get_slots():
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT
                    p.id,
                    p.yer_kodu AS slot_code,
                    p.bolum AS section,
                    p.yer_no AS slot_number,
                    CASE WHEN pk.id IS NOT NULL THEN 1 ELSE p.dolu_mu END AS is_occupied,
                    p.aktif_mi AS is_active,
                    a.plaka AS plate
                FROM park_yerleri p
                LEFT JOIN park_kayitlari pk
                    ON pk.id = (
                        SELECT pk2.id
                        FROM park_kayitlari pk2
                        WHERE pk2.park_yeri_id = p.id AND pk2.durum = 'PARKTA'
                        ORDER BY pk2.id DESC
                        LIMIT 1
                    )
                LEFT JOIN araclar a
                    ON a.id = pk.arac_id
                WHERE p.aktif_mi = 1
                ORDER BY p.id ASC
            """)
        ).mappings().all()
    return [dict(r) for r in rows]


# Şu an otoparkta ('PARKTA') olan araçları geçen süre ve anlık tahmini ücretle birlikte listeler
@app.get("/api/vehicles/active")
def get_active_vehicles():
    now = datetime.now()
    with engine.connect() as conn:
        tariffs = get_tariffs(conn)
        rows = conn.execute(
            text("""
                SELECT
                    pk.id AS record_id,
                    a.plaka AS plate,
                    a.model AS model,
                    pk.arac_tipi AS vehicle_type,
                    p.yer_kodu AS slot_code,
                    pk.giris_zamani AS entry_time
                FROM park_kayitlari pk
                JOIN araclar a ON a.id = pk.arac_id
                JOIN park_yerleri p ON p.id = pk.park_yeri_id
                WHERE pk.durum = 'PARKTA'
                ORDER BY pk.giris_zamani DESC
            """)
        ).mappings().all()

    result = []
    for r in rows:
        entry_dt = r["entry_time"]
        # Sürücü tarih alanını string döndürürse datetime'a çevirir
        if isinstance(entry_dt, str):
            entry_dt = datetime.fromisoformat(entry_dt)
        # Girişten bu yana geçen süreyi dakika cinsinden hesaplar (en az 1 dk)
        mins = max(1, int((now - entry_dt).total_seconds() // 60))
        result.append({
            "record_id": r["record_id"],
            "plate": r["plate"],
            "model": r["model"],
            "vehicle_type": r["vehicle_type"],
            "slot_code": r["slot_code"],
            "entry_time_str": entry_dt.strftime("%Y-%m-%d %H:%M"),
            "duration_str": format_duration(mins),
            "current_fee": calculate_fee(mins, r["vehicle_type"], tariffs),
        })
    return result


# Otoparka yeni araç girişi kaydeder, aracı/slotu kontrol eder ve slotu dolu (dolu_mu = 1) yapar
@app.post("/api/vehicles/entry")
def enter_vehicle(payload: EntryIn):
    plate = payload.plate.strip().upper()
    model = payload.model.strip() or "Belirtilmedi"
    slot_code = payload.slot_code.strip().upper()
    vehicle_type = payload.vehicle_type if payload.vehicle_type in ("Binek", "Kamyon") else "Binek"

    if not plate:
        raise HTTPException(status_code=400, detail="Plaka boş olamaz")

    with engine.begin() as conn:
        # İşlemi yapan kullanıcının var ve aktif olduğunu doğrular
        user_row = conn.execute(
            text("SELECT id FROM kullanicilar WHERE id = :uid AND aktif_mi = 1"),
            {"uid": payload.user_id},
        ).mappings().first()
        if not user_row:
            raise HTTPException(status_code=400, detail="Geçersiz kullanıcı")

        # Hedef park yerini satır kilidiyle okur
        slot = conn.execute(
            text("""
                SELECT id, dolu_mu, aktif_mi
                FROM park_yerleri
                WHERE yer_kodu = :slot_code
                FOR UPDATE
            """),
            {"slot_code": slot_code},
        ).mappings().first()

        if not slot or not slot["aktif_mi"]:
            raise HTTPException(status_code=404, detail="Park yeri bulunamadı")

        # Seçilen park yerinde aktif ('PARKTA') kayıt var mı kontrol eder
        active_slot_rec = conn.execute(
            text("SELECT id FROM park_kayitlari WHERE park_yeri_id = :sid AND durum = 'PARKTA' FOR UPDATE"),
            {"sid": slot["id"]},
        ).mappings().first()
        if int(slot["dolu_mu"]) == 1 or active_slot_rec:
            raise HTTPException(status_code=400, detail="Seçilen park yeri dolu")

        # Plaka 'araclar' tablosunda daha önce kayıtlı mı kontrol eder
        vehicle = conn.execute(
            text("SELECT id FROM araclar WHERE plaka = :plate FOR UPDATE"),
            {"plate": plate},
        ).mappings().first()

        if vehicle:
            vehicle_id = vehicle["id"]
            # Geçici/varsayılan model adı değilse mevcut araç modelini günceller
            if model not in ("Belirtilmedi", "Kamera Algılama"):
                conn.execute(
                    text("UPDATE araclar SET model = :model WHERE id = :id"),
                    {"model": model, "id": vehicle_id},
                )
        else:
            # Yeni aracı 'araclar' tablosuna ekler
            res = conn.execute(
                text("INSERT INTO araclar (plaka, model) VALUES (:plate, :model)"),
                {"plate": plate, "model": model},
            )
            vehicle_id = res.lastrowid

        # Aynı aracın halihazırda 'PARKTA' kaydı olup olmadığını kontrol eder
        active_rec = conn.execute(
            text("SELECT id FROM park_kayitlari WHERE arac_id = :vid AND durum = 'PARKTA' FOR UPDATE"),
            {"vid": vehicle_id},
        ).mappings().first()
        if active_rec:
            raise HTTPException(status_code=400, detail="Bu araç zaten otoparkta görünüyor")

        # Yeni park giriş kaydını 'PARKTA' durumunda ekler
        now = datetime.now()
        conn.execute(
            text("""
                INSERT INTO park_kayitlari
                    (arac_id, park_yeri_id, arac_tipi, giris_zamani, durum, olusturan_kullanici_id)
                VALUES
                    (:vehicle_id, :slot_id, :vehicle_type, :entry_time, 'PARKTA', :user_id)
            """),
            {
                "vehicle_id": vehicle_id,
                "slot_id": slot["id"],
                "vehicle_type": vehicle_type,
                "entry_time": now,
                "user_id": payload.user_id,
            },
        )

        # Park yerini dolu olarak işaretler
        conn.execute(
            text("UPDATE park_yerleri SET dolu_mu = 1 WHERE id = :slot_id"),
            {"slot_id": slot["id"]},
        )

    return {"ok": True, "plate": plate, "slot_code": slot_code}


# Parktaki bir kaydın plakasını, park yerini, markasını veya araç türünü günceller
@app.put("/api/vehicles/{record_id}")
def update_vehicle(record_id: int, payload: UpdateVehicleIn):
    model = payload.model.strip()
    vehicle_type = payload.vehicle_type if payload.vehicle_type in ("Binek", "Kamyon") else "Binek"
    new_plate = payload.plate.strip().upper() if payload.plate is not None else None
    new_slot_code = payload.slot_code.strip().upper() if payload.slot_code is not None else None

    if not model:
        raise HTTPException(status_code=400, detail="Marka / model boş olamaz")
    if payload.plate is not None and not new_plate:
        raise HTTPException(status_code=400, detail="Plaka boş olamaz")
    if payload.slot_code is not None and not new_slot_code:
        raise HTTPException(status_code=400, detail="Park yeri boş olamaz")

    with engine.begin() as conn:
        # Mevcut park kaydını, bağlı aracını ve slotunu kilitli olarak getirir
        rec = conn.execute(
            text("""
                SELECT pk.id, pk.arac_id, pk.park_yeri_id, pk.durum, a.plaka AS current_plate, p.yer_kodu AS current_slot_code
                FROM park_kayitlari pk
                JOIN araclar a ON a.id = pk.arac_id
                JOIN park_yerleri p ON p.id = pk.park_yeri_id
                WHERE pk.id = :record_id
                FOR UPDATE
            """),
            {"record_id": record_id},
        ).mappings().first()

        if not rec:
            raise HTTPException(status_code=404, detail="Park kaydı bulunamadı")
        if rec["durum"] != "PARKTA":
            raise HTTPException(status_code=400, detail="Yalnızca parktaki araçlar düzenlenebilir")

        target_arac_id = rec["arac_id"]
        final_plate = rec["current_plate"]

        # Plaka değiştirildiyse çakışma ve kayıtlı araç durumunu yönetir
        if new_plate and new_plate != rec["current_plate"]:
            duplicate_active = conn.execute(
                text("""
                    SELECT pk.id
                    FROM park_kayitlari pk
                    JOIN araclar a ON a.id = pk.arac_id
                    WHERE a.plaka = :plate
                      AND pk.durum = 'PARKTA'
                      AND pk.id != :record_id
                    FOR UPDATE
                """),
                {"plate": new_plate, "record_id": record_id},
            ).mappings().first()
            if duplicate_active:
                raise HTTPException(status_code=400, detail="Bu plaka zaten parktaki başka bir araçta kayıtlı")

            existing_plate_row = conn.execute(
                text("SELECT id FROM araclar WHERE plaka = :plate FOR UPDATE"),
                {"plate": new_plate},
            ).mappings().first()

            if existing_plate_row:
                # Yeni plaka daha önce başka bir kayıtta varsa o aracın ID'sine bağlanır
                target_arac_id = existing_plate_row["id"]
                conn.execute(
                    text("UPDATE araclar SET model = :model WHERE id = :id"),
                    {"model": model, "id": target_arac_id},
                )
            else:
                # Yoksa mevcut araç satırının plakasını ve modelini günceller
                conn.execute(
                    text("UPDATE araclar SET plaka = :plate, model = :model WHERE id = :id"),
                    {"plate": new_plate, "model": model, "id": rec["arac_id"]},
                )
            final_plate = new_plate
        else:
            # Plaka değişmediyse sadece model bilgisini günceller
            conn.execute(
                text("UPDATE araclar SET model = :model WHERE id = :id"),
                {"model": model, "id": target_arac_id},
            )

        target_slot_id = rec["park_yeri_id"]
        final_slot_code = rec["current_slot_code"]

        # Park yeri değiştirildiyse eski slotu boşaltıp yeni boş slotu dolu yapar
        if new_slot_code and new_slot_code != rec["current_slot_code"]:
            new_slot = conn.execute(
                text("""
                    SELECT id, yer_kodu, dolu_mu, aktif_mi
                    FROM park_yerleri
                    WHERE yer_kodu = :slot_code
                    FOR UPDATE
                """),
                {"slot_code": new_slot_code},
            ).mappings().first()

            if not new_slot or not new_slot["aktif_mi"]:
                raise HTTPException(status_code=404, detail="Seçilen park yeri bulunamadı")

            active_in_new_slot = conn.execute(
                text("""
                    SELECT id
                    FROM park_kayitlari
                    WHERE park_yeri_id = :sid
                      AND durum = 'PARKTA'
                      AND id != :record_id
                    FOR UPDATE
                """),
                {"sid": new_slot["id"], "record_id": record_id},
            ).mappings().first()

            if int(new_slot["dolu_mu"]) == 1 or active_in_new_slot:
                raise HTTPException(status_code=400, detail="Seçilen yeni park yeri dolu")

            # Eski slotu boşaltır, yeni slotu dolu yapar
            conn.execute(
                text("UPDATE park_yerleri SET dolu_mu = 0 WHERE id = :old_sid"),
                {"old_sid": rec["park_yeri_id"]},
            )
            conn.execute(
                text("UPDATE park_yerleri SET dolu_mu = 1 WHERE id = :new_sid"),
                {"new_sid": new_slot["id"]},
            )
            target_slot_id = new_slot["id"]
            final_slot_code = new_slot["yer_kodu"]

        # Park kaydındaki araç, slot ve araç tipi alanlarını günceller
        conn.execute(
            text("""
                UPDATE park_kayitlari
                SET arac_id = :arac_id,
                    park_yeri_id = :slot_id,
                    arac_tipi = :vehicle_type
                WHERE id = :record_id
            """),
            {
                "arac_id": target_arac_id,
                "slot_id": target_slot_id,
                "vehicle_type": vehicle_type,
                "record_id": record_id,
            },
        )

    return {
        "ok": True,
        "record_id": record_id,
        "plate": final_plate,
        "slot_code": final_slot_code,
        "model": model,
        "vehicle_type": vehicle_type,
    }


# Araç çıkışını tamamlar, süreyi/ücreti/KDV'yi hesaplar, slotu boşaltır ve fatura oluşturur
@app.post("/api/vehicles/exit")
def exit_vehicle(payload: ExitIn):
    now = datetime.now()
    # Fatura numarası benzersizlik çakışmasına karşı en fazla 3 kez tekrar dener
    for _ in range(3):
        try:
            with engine.begin() as conn:
                tariffs = get_tariffs(conn)
                rec = conn.execute(
                    text("""
                        SELECT
                            pk.id,
                            pk.park_yeri_id AS slot_id,
                            pk.arac_tipi AS vehicle_type,
                            pk.giris_zamani AS entry_time,
                            pk.durum AS status,
                            a.plaka AS plate,
                            a.model AS model
                        FROM park_kayitlari pk
                        JOIN araclar a ON a.id = pk.arac_id
                        WHERE pk.id = :record_id
                        FOR UPDATE
                    """),
                    {"record_id": payload.record_id},
                ).mappings().first()

                if not rec:
                    raise HTTPException(status_code=404, detail="Park kaydı bulunamadı")
                if rec["status"] != "PARKTA":
                    raise HTTPException(status_code=400, detail="Araç zaten çıkış yapmış")

                entry_dt = rec["entry_time"]
                if isinstance(entry_dt, str):
                    entry_dt = datetime.fromisoformat(entry_dt)

                # Toplam park süresi (dakika), metin karşılığı ve KDV dahil (%20) tutar kırılımı
                mins = max(1, int((now - entry_dt).total_seconds() // 60))
                duration_text = format_duration(mins)
                total_fee = calculate_fee(mins, rec["vehicle_type"], tariffs)
                subtotal = round(total_fee / 1.2, 2)
                tax_amount = round(total_fee - subtotal, 2)

                # Park kaydını 'TAMAMLANDI' yapar ve çıkış saatini yazar
                conn.execute(
                    text("""
                        UPDATE park_kayitlari
                        SET cikis_zamani = :exit_time, durum = 'TAMAMLANDI'
                        WHERE id = :id
                    """),
                    {"exit_time": now, "id": rec["id"]},
                )

                # Slot üzerinde başka aktif 'PARKTA' araç kalmadıysa slotu boşaltır (dolu_mu = 0)
                remaining_active = conn.execute(
                    text("""
                        SELECT COUNT(*) AS cnt
                        FROM park_kayitlari
                        WHERE park_yeri_id = :slot_id AND durum = 'PARKTA'
                    """),
                    {"slot_id": rec["slot_id"]},
                ).mappings().first()

                if int(remaining_active["cnt"] or 0) == 0:
                    conn.execute(
                        text("UPDATE park_yerleri SET dolu_mu = 0 WHERE id = :slot_id"),
                        {"slot_id": rec["slot_id"]},
                    )

                # Yeni fatura numarası üretir ve 'faturalar' tablosuna kaydı ekler
                invoice_no = generate_next_invoice_no(conn, now.year)

                conn.execute(
                    text("""
                        INSERT INTO faturalar
                            (fatura_no, park_kaydi_id, odeme_yontemi, sure_dakika, sure_metni,
                             ara_toplam, kdv_tutari, toplam_tutar, kesen_kullanici_id, fatura_tarihi)
                        VALUES
                            (:invoice_no, :park_record_id, :payment_method, :duration_minutes, :duration_text,
                             :subtotal_amount, :tax_amount, :total_fee, :issued_by_user_id, :invoice_date)
                    """),
                    {
                        "invoice_no": invoice_no,
                        "park_record_id": rec["id"],
                        "payment_method": payload.payment_method,
                        "duration_minutes": mins,
                        "duration_text": duration_text,
                        "subtotal_amount": subtotal,
                        "tax_amount": tax_amount,
                        "total_fee": total_fee,
                        "issued_by_user_id": payload.user_id,
                        "invoice_date": now,
                    },
                )

                # Faturayı kesen görevlinin unvanını getirir
                op = conn.execute(
                    text("SELECT unvan AS title FROM kullanicilar WHERE id = :uid"),
                    {"uid": payload.user_id},
                ).mappings().first()

            # Oluşan fatura özetini frontend'e döndürür
            return {
                "invoice_no": invoice_no,
                "plate": rec["plate"],
                "model": rec["model"],
                "duration_text": duration_text,
                "payment_method": payload.payment_method,
                "operator": op["title"] if op else "Görevli",
                "subtotal_amount": subtotal,
                "tax_amount": tax_amount,
                "total_fee": total_fee,
                "invoice_date": now.strftime("%Y-%m-%d %H:%M:%S"),
            }
        except IntegrityError:
            # Aynı anda oluşan fatura numarası çakışmasında döngüyü yeniden çalıştırır
            continue

    raise HTTPException(status_code=409, detail="Fatura numarası üretilirken çakışma oluştu, tekrar deneyin")


# Tüm faturaları araç ve görevli bilgileriyle birlikte en yeniden eskiye sıralı döndürür
@app.get("/api/invoices")
def get_invoices():
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT
                    f.fatura_no AS invoice_no,
                    a.plaka AS plate,
                    a.model AS model,
                    f.sure_metni AS duration_text,
                    f.odeme_yontemi AS payment_method,
                    k.unvan AS operator,
                    f.ara_toplam AS subtotal_amount,
                    f.kdv_tutari AS tax_amount,
                    f.toplam_tutar AS total_fee,
                    f.fatura_tarihi AS invoice_date
                FROM faturalar f
                JOIN park_kayitlari pk ON pk.id = f.park_kaydi_id
                JOIN araclar a ON a.id = pk.arac_id
                JOIN kullanicilar k ON k.id = f.kesen_kullanici_id
                ORDER BY f.id DESC
            """)
        ).mappings().all()

    # Decimal ve datetime değerlerini JSON uyumlu float ve string tiplerine çevirir
    return [
        {
            **dict(r),
            "subtotal_amount": float(r["subtotal_amount"]),
            "tax_amount": float(r["tax_amount"]),
            "total_fee": float(r["total_fee"]),
            "invoice_date": str(r["invoice_date"]),
        }
        for r in rows
    ]


# Günlük, haftalık, aylık, yıllık ve son 4 aylık ciro toplamlarını hesaplayıp döndürür
@app.get("/api/reports/financial")
def financial_report():
    now = datetime.now()
    # Bugünün başlangıcı (00:00:00), haftanın başlangıcı (Pazartesi 00:00:00), ay ve yıl başlangıçları
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    week_start = day_start - timedelta(days=now.weekday())
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    year_start = now.replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0)

    # İçinde bulunulan ay dahil geriye doğru 4 aylık pencereyi oluşturur
    month_slots = []
    for offset in range(3, -1, -1):
        y = now.year
        m = now.month - offset
        while m <= 0:
            m += 12
            y -= 1
        m_start, m_end = _month_bounds(y, m)
        month_slots.append({
            "year": y,
            "month": m,
            "label": f"{TR_MONTHS_SHORT.get(m, str(m))} {y}",
            "start": m_start,
            "end": m_end,
        })

    with engine.connect() as conn:
        daily = conn.execute(
            text("""
                SELECT COALESCE(SUM(toplam_tutar), 0) AS total
                FROM faturalar
                WHERE fatura_tarihi >= :day_start
            """),
            {"day_start": day_start},
        ).mappings().first()

        weekly = conn.execute(
            text("""
                SELECT COALESCE(SUM(toplam_tutar), 0) AS total
                FROM faturalar
                WHERE fatura_tarihi >= :week_start
            """),
            {"week_start": week_start},
        ).mappings().first()

        monthly = conn.execute(
            text("""
                SELECT COALESCE(SUM(toplam_tutar), 0) AS total
                FROM faturalar
                WHERE fatura_tarihi >= :month_start
            """),
            {"month_start": month_start},
        ).mappings().first()

        yearly = conn.execute(
            text("""
                SELECT COALESCE(SUM(toplam_tutar), 0) AS total
                FROM faturalar
                WHERE fatura_tarihi >= :year_start
            """),
            {"year_start": year_start},
        ).mappings().first()

        last_4_months = []
        for slot in month_slots:
            row = conn.execute(
                text("""
                    SELECT COALESCE(SUM(toplam_tutar), 0) AS total
                    FROM faturalar
                    WHERE fatura_tarihi >= :m_start AND fatura_tarihi < :m_end
                """),
                {"m_start": slot["start"], "m_end": slot["end"]},
            ).mappings().first()
            last_4_months.append({
                "year": slot["year"],
                "month": slot["month"],
                "label": slot["label"],
                "amount": float(row["total"] or 0),
            })

    return {
        "daily_revenue": float(daily["total"] or 0),
        "weekly_revenue": float(weekly["total"] or 0),
        "monthly_revenue": float(monthly["total"] or 0),
        "yearly_revenue": float(yearly["total"] or 0),
        "last_4_months": last_4_months,
    }


# Veri seti klasöründeki desteklenen uzantılara sahip görsel dosya isimlerini listeler
@app.get("/api/anpr/dataset")
def anpr_dataset():
    if not os.path.isdir(DATASET_DIR):
        return {"images": []}
    exts = (".jpg", ".jpeg", ".png", ".webp")
    files = sorted(
        f for f in os.listdir(DATASET_DIR)
        if f.lower().endswith(exts) and os.path.isfile(os.path.join(DATASET_DIR, f))
    )
    return {"images": files}


# Veri setindeki belirli bir görseli tarayıcıya dosya olarak döndürür (path traversal'a karşı basename alır)
@app.get("/api/anpr/dataset-image/{name}")
def anpr_dataset_image(name: str):
    safe_name = os.path.basename(name)
    full_path = os.path.join(DATASET_DIR, safe_name)
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Görsel bulunamadı")
    return FileResponse(full_path)


# Veri setinden plaka okuma isteği gövde modeli
class DatasetRecognizeIn(BaseModel):
    filename: str


# Seçilen veri seti görselinin dosya adından plaka metnini çıkarıp döndürür
@app.post("/api/anpr/recognize-dataset")
def anpr_recognize_dataset(payload: DatasetRecognizeIn):
    safe_name = os.path.basename(payload.filename)
    stem = os.path.splitext(safe_name)[0].replace("_", " ").replace("-", " ").strip().upper()
    return {"detected_plate": stem}


# OCR sırasında izin verilen plaka karakter kümesi
PLATE_ALLOWLIST = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"


# Canlı kameradan gelen JPEG karesini OpenCV ile ön işleyip EasyOCR ile plaka arar
@app.post("/api/anpr/live-scan")
async def anpr_live_scan(file: UploadFile = File(...)):
    # Yüklenen dosyanın ham baytlarını okur ve OpenCV görüntüsüne decode eder
    raw_bytes = await file.read()
    arr = np.frombuffer(raw_bytes, np.uint8)
    frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(status_code=400, detail="Görüntü okunamadı")

    # Genişlik 800 pikselden büyükse en-boy oranını koruyarak küçültür
    h, w = frame.shape[:2]
    if w > 800:
        scale = 800 / w
        frame = cv2.resize(frame, (800, max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        h, w = frame.shape[:2]

    # Görüntünün alt %65'lik kısmını kırpıp 1.6x büyütür, gri tonlamaya ve kontrast ayarlı hale çevirir
    lower = frame[int(h * 0.35):h, 0:w]
    zoomed = (
        cv2.resize(lower, None, fx=1.6, fy=1.6, interpolation=cv2.INTER_LINEAR)
        if lower.size > 0
        else frame
    )
    gray = cv2.cvtColor(zoomed, cv2.COLOR_BGR2GRAY)
    enhanced = cv2.convertScaleAbs(gray, alpha=1.25, beta=8)

    # Önce işlenmiş kırpılmış görüntüyü, sonuç çıkmazsa orijinal kareyi OCR ile tarar
    for candidate in (enhanced, frame):
        ocr_results = reader.readtext(
            candidate,
            allowlist=PLATE_ALLOWLIST,
            paragraph=False,
            detail=1,
        )
        joined_parts = []
        for _, detected_str, score in ocr_results:
            if score >= 0.15 and detected_str:
                cleaned_part = str(detected_str).strip()
                joined_parts.append(cleaned_part)
                plate = extract_plate(cleaned_part)
                if plate:
                    return {"detected": True, "detected_plate": plate, "plate": plate}
        # Parçalar tek başına plaka vermediyse birleştirilmiş metinde plaka desenini arar
        if len(joined_parts) >= 2:
            plate = extract_plate(" ".join(joined_parts))
            if plate:
                return {"detected": True, "detected_plate": plate, "plate": plate}

    return {"detected": False, "detected_plate": None, "plate": None}
    
 