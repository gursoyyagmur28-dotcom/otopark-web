// Backend sunucusunun temel API adresi (FastAPI sunucusunun IP, port ve /api ön eki)
const API_BASE = "http://10.41.145.28:8000/api";    

// Tüm HTTP isteklerini tek merkezden yöneten yardımcı asenkron fonksiyon
async function request(path, options = {}) {
  // Gönderilen veri FormData (örneğin kamera görüntüsü dosyası) mı diye kontrol eder
  const isFormData = options.body instanceof FormData;
  // FormData değilse JSON başlığı ekler; dışarıdan gelen özel başlıkları da birleştirir
  const headers = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers || {}),
  };

  // Belirtilen endpoint'e fetch ile HTTP isteği atar
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  // Sunucudan dönen yanıtın içerik tipini (JSON mu düz metin mi) okur
  const contentType = res.headers.get("content-type") || "";
  // Yanıt JSON ise parse eder, değilse metin olarak alır (hata olursa null döner)
  const data = contentType.includes("application/json")
    ? await res.json().catch(() => null)
    : await res.text().catch(() => null);

  // HTTP durum kodu 200-299 aralığında değilse hata fırlatır
  if (!res.ok) {
    // FastAPI'nin döndürdüğü detail/message alanını veya HTTP durum kodunu hata mesajı yapar
    const detail =
      (data && (data.detail || data.message)) ||
      (typeof data === "string" && data) ||
      `HTTP ${res.status}`;
    throw new Error(detail);
  }

  // Başarılı yanıt verisini çağıran fonksiyona döndürür
  return data;
}

// Uygulama genelinde kullanılacak tüm API uç noktalarını toplayan nesne
const api = {
  // Kullanıcı girişi (POST /api/login)
  login: (body) =>
    request("/login", { method: "POST", body: JSON.stringify(body) }),

  // Şifre değiştirme isteği (POST /api/users/change-password)
  changePassword: (body) =>
    request("/users/change-password", { method: "POST", body: JSON.stringify(body) }),

  // Aktif personellerin listesini getirir (GET /api/personnel)
  personnelList: () => request("/personnel"),

  // Yeni personel ekler (POST /api/personnel)
  createPersonnel: (body) =>
    request("/personnel", { method: "POST", body: JSON.stringify(body) }),

  // Belirtilen ID'li personeli pasife alır/siler (DELETE /api/personnel/{id})
  deletePersonnel: (targetUserId, actorUserId) =>
    request(
      `/personnel/${encodeURIComponent(targetUserId)}?user_id=${encodeURIComponent(actorUserId)}`,
      { method: "DELETE" }
    ),

  // Şu an otoparkta ('PARKTA') olan araçları getirir (GET /api/vehicles/active)
  activeVehicles: () => request("/vehicles/active"),

  // Otoparka yeni araç girişi yapar (POST /api/vehicles/entry)
  enterVehicle: (body) =>
    request("/vehicles/entry", { method: "POST", body: JSON.stringify(body) }),

  // Parktaki bir aracın plaka, slot, marka veya tür bilgisini günceller (PUT /api/vehicles/{recordId})
  updateVehicle: (recordId, body) =>
    request(`/vehicles/${encodeURIComponent(recordId)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  // Aracın otopark çıkışını yapar ve fatura oluşturur (POST /api/vehicles/exit)
  exitVehicle: (body) =>
    request("/vehicles/exit", { method: "POST", body: JSON.stringify(body) }),

  // Tüm park yerlerinin (slotların) dolu/boş durumunu getirir (GET /api/slots)
  slots: () => request("/slots"),

  // Kesilmiş tüm faturaları listeler (GET /api/invoices)
  invoices: () => request("/invoices"),

  // Günlük, haftalık, aylık, yıllık ve son 4 aylık ciro raporunu getirir (GET /api/reports/financial)
  financial: () => request("/reports/financial"),

  // Binek ve kamyon saatlik ücret tarifelerini getirir (GET /api/tariffs)
  tariffs: () => request("/tariffs"),

  // Saatlik ücret tarifelerini günceller (PUT /api/tariffs)
  updateTariffs: (body) =>
    request("/tariffs", { method: "PUT", body: JSON.stringify(body) }),

  // Veri seti klasöründeki plaka görsellerinin dosya adlarını listeler (GET /api/anpr/dataset)
  datasetList: () => request("/anpr/dataset"),

  // Seçilen veri seti görselinden plaka okuma isteği atar (POST /api/anpr/recognize-dataset)
  recognizeDataset: (filename) =>
    request("/anpr/recognize-dataset", {
      method: "POST",
      body: JSON.stringify({ filename }),
    }),

  // Veri setindeki görseli <img> etiketinde göstermek için tam URL üretir
  datasetImageUrl: (filename) =>
    `${API_BASE}/anpr/dataset-image/${encodeURIComponent(filename)}`,

  // Canlı kameradan alınan kareyi (Blob) FormData ile backend OCR servisine gönderir (POST /api/anpr/live-scan)
  liveScan: (blob) => {
    const formData = new FormData();
    formData.append("file", blob, "frame.jpg");
    return request("/anpr/live-scan", {
      method: "POST",
      body: formData,
    });
  },
};