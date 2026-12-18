// Oturum açmış kullanıcıyı sessionStorage'dan okur; yoksa giriş sayfasına (index.html) yönlendirir
const storedUser = sessionStorage.getItem("otopark_user");
if (!storedUser) {
  location.href = "index.html";
}
// Kullanıcı nesnesini JSON'dan parse eder ve yönetici (admin) olup olmadığını belirler
const user = JSON.parse(storedUser || "null");
const isAdmin = !!user && user.role === "admin";

// Tema tercihinin localStorage'da tutulduğu anahtar adı
const THEME_KEY = "otopark_theme";

// Uygulamanın tüm sunucu verilerini ve tarife/finans durumunu tutan merkezi state nesnesi
const state = {
  vehicles: [],
  slots: [],
  invoices: [],
  personnel: [],
  financial: {
    daily_revenue: 0,
    weekly_revenue: 0,
    monthly_revenue: 0,
    yearly_revenue: 0,
    last_4_months: [],
  },
  tariffs: { binek_saatlik: 40, kamyon_saatlik: 60 },
};

// Tek ve çoklu DOM seçici kısayol yardımcıları
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// XSS saldırılarına karşı HTML özel karakterlerini güvenli entity'lere çevirir
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Sayısal tutarı Türkçe para formatında (örneğin 1.250,00 ₺) biçimlendirir
function money(n) {
  return Number(n || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₺";
}

// Kuruş/ondalık sayıları 2 basamağa yuvarlar
function round2(n) {
  return Math.round(n * 100) / 100;
}

// Ekranın alt kısmında geçici bilgi veya hata bildirimi (toast) gösterir
function toast(message, isError = false) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = String(message ?? "");
  t.classList.remove("hidden", "error");
  t.classList.add("toast");
  if (isError) {
    t.classList.add("error");
  }
  // Önceki zamanlayıcı varsa sıfırlayıp 3 saniye sonra bildirimi gizler
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    t.classList.add("hidden");
  }, 3000);
}

// İstatistik kartı HTML şablonu üretir
function statCard(icon, label, value) {
  return `<div class="stat">
    <div class="stat-icon">${icon}</div>
    <div class="muted small">${esc(label)}</div>
    <div class="stat-value">${esc(value)}</div>
  </div>`;
}

// Personel seçim listesi (<option>) HTML'i üretir
function personnelOptionsHtml(selectedId = user.id) {
  const list = state.personnel.length ? state.personnel : [user];
  return list
    .map((p) => {
      const sel = Number(p.id) === Number(selectedId) ? "selected" : "";
      return `<option value="${esc(p.id)}" ${sel}>${esc(p.title)} (${esc(p.username)})</option>`;
    })
    .join("");
}

// Ortak modal pencere oluşturur ve aksiyon butonlarına tıklama olaylarını bağlar
function openModal({ title, body, actions = [] }) {
  const root = $("#modal-root");
  root.innerHTML = `
    <div class="modal-overlay">
      <div class="modal">
        <h3>${esc(title)}</h3>
        <div class="modal-body">${body}</div>
        <div class="modal-actions"></div>
      </div>
    </div>`;

  const modal = root.querySelector(".modal");
  const actionsBox = modal.querySelector(".modal-actions");

  actions.forEach((a) => {
    const btn = document.createElement("button");
    btn.className = "btn " + (a.cls || "");
    btn.textContent = a.label;
    btn.addEventListener("click", async () => {
      // onClick tanımlı değilse modalı kapatır (İptal / Kapat butonları gibi)
      if (!a.onClick) {
        closeModal();
        return;
      }
      // Çift tıklamayı önlemek için butonu işlem süresince kilitler
      btn.disabled = true;
      try {
        await a.onClick(modal);
      } finally {
        if (document.body.contains(btn)) btn.disabled = false;
      }
    });
    actionsBox.appendChild(btn);
  });

  return modal;
}

// Açık olan modal penceresini DOM'dan kaldırır
function closeModal() {
  $("#modal-root").innerHTML = "";
}

// Kullanıcının şifresini değiştirmesini sağlayan modalı açar
function openChangePasswordModal() {
  openModal({
    title: "Şifre Değiştir",
    body: `
      <label>Mevcut Şifre
        <input id="pw-current" type="password">
      </label>
      <label>Yeni Şifre (En az 4 karakter)
        <input id="pw-new" type="password">
      </label>
      <label>Yeni Şifre (Tekrar)
        <input id="pw-confirm" type="password">
      </label>`,
    actions: [
      { label: "İptal" },
      {
        label: "Şifreyi Güncelle",
        cls: "primary",
        onClick: async (modal) => {
          const current_password = modal.querySelector("#pw-current").value;
          const new_password = modal.querySelector("#pw-new").value.trim();
          const confirm_password = modal.querySelector("#pw-confirm").value.trim();

          // Form doğrulama kontrolleri
          if (!current_password || !new_password) {
            toast("Mevcut ve yeni şifre zorunludur.", true);
            return;
          }
          if (new_password.length < 4) {
            toast("Yeni şifre en az 4 karakter olmalıdır.", true);
            return;
          }
          if (new_password !== confirm_password) {
            toast("Yeni şifreler eşleşmiyor.", true);
            return;
          }

          try {
            await api.changePassword({
              user_id: user.id,
              current_password,
              new_password,
            });
            closeModal();
            toast("Şifreniz başarıyla güncellendi.");
          } catch (err) {
            toast(err.message || "Şifre değiştirilemedi!", true);
          }
        },
      },
    ],
  });
}

// Yeni personel/yönetici ekleme modalını açar
function openAddPersonnelModal() {
  openModal({
    title: "Yeni Personel Ekle",
    body: `
      <label>Ad Soyad / Unvan
        <input id="p-title">
      </label>
      <label>Kullanıcı Adı
        <input id="p-username">
      </label>
      <label>Şifre
        <input id="p-password" type="password">
      </label>
      <label>Yetki Rolü
        <select id="p-role">
          <option value="personel">Personel</option>
          <option value="admin">Yönetici (Admin)</option>
        </select>
      </label>`,
    actions: [
      { label: "İptal" },
      {
        label: "Kaydet",
        cls: "primary",
        onClick: async (modal) => {
          const title = modal.querySelector("#p-title").value.trim();
          const username = modal.querySelector("#p-username").value.trim();
          const password = modal.querySelector("#p-password").value.trim();
          const role = modal.querySelector("#p-role").value;

          if (!title || !username || !password) {
            toast("Tüm alanları doldurun.", true);
            return;
          }
          if (password.length < 4) {
            toast("Şifre en az 4 karakter olmalıdır.", true);
            return;
          }

          try {
            await api.createPersonnel({ title, username, password, role });
            closeModal();
            toast(`${username} kullanıcısı eklendi.`);
            await loadAll();
          } catch (err) {
            toast(err.message || "Personel eklenemedi!", true);
          }
        },
      },
    ],
  });
}

// Personel silme onay modalını açar ve onaylanırsa API üzerinden siler
function handleDeletePersonnel(person) {
  if (!person) return;
  if (Number(person.id) === Number(user.id)) {
    toast("Kendi aktif hesabınızı silemezsiniz.", true);
    return;
  }

  openModal({
    title: "Emin misiniz?",
    body: `<p><strong>${esc(person.title)} (${esc(person.username)})</strong> adlı personeli silmek istediğinize emin misiniz?</p>`,
    actions: [
      { label: "Hayır" },
      {
        label: "Evet",
        cls: "primary",
        onClick: async () => {
          try {
            await api.deletePersonnel(person.id, user.id);
            state.personnel = state.personnel.filter((p) => Number(p.id) !== Number(person.id));
            renderPersonnel();
            closeModal();
            toast(`${person.username} silindi.`);
          } catch (err) {
            closeModal();
            toast(err.message || "Personel silinemedi!", true);
          }
        },
      },
    ],
  });
}

// Yeni araç giriş penceresini (önceden seçili slot, plaka, kaynak etiketi veya araç türü ile) açar
function openEntryModal(preSlot = null, prefillPlate = "", sourceLabel = "", preVehicleType = "") {
  let slotCode = preSlot;
  // Slot verilmediyse ilk boş park yerini bulur
  if (!slotCode) {
    const vacant = state.slots.find((s) => Number(s.is_occupied) === 0);
    if (!vacant) {
      toast("Boş park yeri kalmadı!", true);
      return;
    }
    slotCode = vacant.slot_code;
  }

  const normalizedType =
    preVehicleType === "Binek" || preVehicleType === "Kamyon" ? preVehicleType : "";

  openModal({
    title: `${sourceLabel ? `${sourceLabel} - ` : ""}${
      normalizedType ? `${normalizedType} Girişi` : "Yeni Araç Girişi"
    }`,
    body: `
      <label>Plaka
        <input id="f-plate" value="${esc(prefillPlate)}" >
      </label>
      <label>Marka / Model
        <input id="f-model" list="model-list">
        <datalist id="model-list">
          <option value="Togg">
          <option value="Fiat">
          <option value="Renault">
          <option value="Toyota">
          <option value="Volkswagen">
          <option value="Ford">
          <option value="Mercedes">
          <option value="Audi">
          <option value="BMW">
          <option value="Ferrari">
        </datalist>
      </label>
      <label>Araç Türü
        <select id="f-type">
          <option value="" ${!normalizedType ? "selected" : ""} disabled>-- Araç Türü Seçin --</option>
          <option value="Binek" ${normalizedType === "Binek" ? "selected" : ""}>Binek</option>
          <option value="Kamyon" ${normalizedType === "Kamyon" ? "selected" : ""}>Kamyon</option>
        </select>
      </label>
      <p class="muted small">Park yeri: <strong>${esc(slotCode)}</strong></p>
      <p class="muted small">Görevli: <strong>${esc(user.full_name || user.title || user.username || "")}</strong></p>`,
    actions: [
      { label: "İptal" },
      {
        label: "Giriş Yap",
        cls: "primary",
        onClick: async (modal) => {
          const plate = modal.querySelector("#f-plate").value.trim().toUpperCase();
          const model = modal.querySelector("#f-model").value.trim();
          const vehicle_type = modal.querySelector("#f-type").value;

          if (!plate || !model || !vehicle_type) {
            toast("Lütfen plaka, marka ve araç türünü seçin.", true);
            return;
          }
          try {
            await api.enterVehicle({
              plate,
              model,
              vehicle_type,
              slot_code: slotCode,
              user_id: user.id,
            });
            closeModal();
            toast(`${plate} (${model}, ${vehicle_type}) ${slotCode} slotuna giriş yaptı.`);
            await loadAll();
          } catch (err) {
            toast(err.message || "Kayıt yapılamadı!", true);
          }
        },
      },
    ],
  });
}

// Araç düzenleme modalında seçilebilecek mevcut ve boş slot <option> listesini üretir
function getEditableSlotOptions(currentSlotCode) {
  const sorted = [...state.slots].sort((a, b) =>
    String(a.slot_code || "").localeCompare(String(b.slot_code || ""), "tr", {
      numeric: true,
    })
  );

  const candidates = sorted.filter(
    (s) => s.slot_code === currentSlotCode || Number(s.is_occupied) === 0
  );

  if (!candidates.some((s) => s.slot_code === currentSlotCode) && currentSlotCode) {
    candidates.unshift({ slot_code: currentSlotCode, is_occupied: 1 });
  }

  return candidates
    .map((s) => {
      const selected = s.slot_code === currentSlotCode ? "selected" : "";
      const tag = s.slot_code === currentSlotCode ? " (Mevcut)" : " (Boş)";
      return `<option value="${esc(s.slot_code)}" ${selected}>${esc(s.slot_code)}${tag}</option>`;
    })
    .join("");
}

// Parktaki aracın plaka, slot, marka ve tür bilgilerini düzenleme modalını açar
function openEditVehicleModal(v) {
  const initialModel =
    v.model === "Kamera Algılama" || v.model === "Belirtilmedi" ? "" : v.model;
  const slotOptions = getEditableSlotOptions(v.slot_code);

  openModal({
    title: `Araç Düzenle (${v.plate})`,
    body: `
      <p class="muted small">
        Giriş: <strong>${esc(v.entry_time_str || "-")}</strong> • Süre: <strong>${esc(v.duration_str || "-")}</strong>
      </p>
      <label>Plaka
        <input id="e-plate" value="${esc(v.plate || "")}">
      </label>
      <label>Park Yeri (Slot)
        <select id="e-slot">${slotOptions}</select>
      </label>
      <label>Marka / Model
        <input id="e-model" value="${esc(initialModel)}">
      </label>
      <label>Araç Türü
        <select id="e-type">
          <option value="Binek" ${v.vehicle_type === "Binek" ? "selected" : ""}>Normal Binek</option>
          <option value="Kamyon" ${v.vehicle_type === "Kamyon" ? "selected" : ""}>Kamyon / Ağır Vasıta</option>
        </select>
      </label>`,
    actions: [
      { label: "İptal" },
      {
        label: "Kaydet",
        cls: "primary",
        onClick: async (modal) => {
          const plate = modal.querySelector("#e-plate").value.trim().toUpperCase();
          const slot_code = modal.querySelector("#e-slot").value;
          const model = modal.querySelector("#e-model").value.trim();
          const vehicle_type = modal.querySelector("#e-type").value;

          if (!plate) {
            toast("Lütfen plaka girin.", true);
            return;
          }
          if (!slot_code) {
            toast("Lütfen park yeri seçin.", true);
            return;
          }
          if (!model) {
            toast("Lütfen marka girin.", true);
            return;
          }
          try {
            await api.updateVehicle(v.record_id, {
              plate,
              slot_code,
              model,
              vehicle_type,
            });
            closeModal();
            toast(`${plate} (${slot_code}) bilgileri güncellendi.`);
            await loadAll();
          } catch (err) {
            toast(err.message || "Güncelleme başarısız!", true);
          }
        },
      },
    ],
  });
}

// Araç çıkış ve ödeme modalını açar; KDV (%20) kırılımını gösterir ve ödeme sonrası fatura keser
function openCheckoutModal(v, autoShowInvoice = true) {
  const total = Number(v.current_fee);
  const sub = round2(total / 1.2);
  const tax = round2(total - sub);

  openModal({
    title: `Çıkış & Ödeme (${v.plate})`,
    body: `
      <div class="summary">
        <div><span>Plaka / Slot:</span><strong>${esc(v.plate)} (${esc(v.slot_code)})</strong></div>
        <div><span>Marka / Tür:</span><strong>${esc(v.model)} • ${esc(v.vehicle_type)}</strong></div>
        <div><span>Süre:</span><strong>${esc(v.duration_str)}</strong></div>
        <div><span>Matrah (Net):</span><strong>${money(sub)}</strong></div>
        <div><span>KDV (%20):</span><strong>${money(tax)}</strong></div>
        <div class="grand"><span>GENEL TOPLAM:</span><strong>${money(total)}</strong></div>
      </div>
      <p class="muted small">Tahsilat Personeli: <strong>${esc(user.full_name || user.title || user.username || "")}</strong></p>
      <label>Ödeme Türü Seçin
        <select id="f-pay">
          <option value="" selected disabled>-- Ödeme Türü Seçin --</option>
          <option value="Kredi Kartı / POS">💳 Kredi Kartı</option>
          <option value="Nakit">💵 Nakit</option>
          <option value="FAST / Havale">📱 FAST / Havale</option>
        </select>
      </label>`,
    actions: [
      { label: "İptal" },
      {
        label: "Ödemeyi Onayla & Fatura Kes",
        cls: "primary",
        onClick: async (modal) => {
          const payment_method = modal.querySelector("#f-pay").value;
          if (!payment_method) {
            toast("Lütfen önce ödeme türünü seçin!", true);
            return;
          }
          try {
            const inv = await api.exitVehicle({
              record_id: v.record_id,
              payment_method,
              user_id: user.id,
            });
            closeModal();
            toast(`Çıkış yapıldı (${payment_method}) ve fatura oluşturuldu.`);
            await loadAll();
            if (autoShowInvoice && inv) {
              showInvoice(inv);
            }
          } catch (err) {
            toast(err.message || "Çıkış işlemi başarısız oldu!", true);
          }
        },
      },
    ],
  });
}

// Çıkış yanıtı ile fatura listesi öğesindeki farklı alan adlarını tek standart formata çevirir
function normalizeInvoice(inv) {
  return {
    invoice_no: inv.invoice_no,
    plate: inv.plate,
    model: inv.model,
    duration: inv.duration_str ?? inv.duration_text,
    payment_method: inv.payment_method,
    operator: inv.operator,
    sub_total: inv.sub_total ?? inv.subtotal_amount,
    tax: inv.tax ?? inv.tax_amount,
    total_fee: inv.total_fee,
    date: inv.exit_time ?? inv.invoice_date,
  };
}

// E-Arşiv fatura fişi/belgesi HTML'ini üretir
function invoiceHtml(n) {
  return `
    <div class="invoice">
      <div class="inv-head">
        <strong>OTOPARK A.Ş.</strong>
        <div class="muted small">Akıllı Otopark Otomasyonu</div>
        <span class="badge">E-ARŞİV FATURA</span>
      </div>
      <p>Fatura No: ${esc(n.invoice_no)}<br>Tarih / Saat: ${esc(n.date)}</p>
      <p>Araç: ${esc(n.plate)} (${esc(n.model)})<br>
         Ödeme Şekli: ${esc(n.payment_method)}<br>
         Görevli: ${esc(n.operator)}</p>
      <p>Hizmet: Otopark Parklanma<br>Toplam Süre: ${esc(n.duration)}</p>
      <div class="summary">
        <div><span>Matrah (Net):</span><strong>${money(n.sub_total)}</strong></div>
        <div><span>KDV (%20):</span><strong>${money(n.tax)}</strong></div>
        <div class="grand"><span>ÖDENEN TUTAR:</span><strong>${money(n.total_fee)}</strong></div>
      </div>
    </div>`;
}

// Faturayı modal içinde gösterir ve "Yazdır" butonuyla tarayıcı yazdırma penceresini açar
function showInvoice(inv) {
  const n = normalizeInvoice(inv);
  openModal({
    title: "Fatura",
    body: invoiceHtml(n),
    actions: [
      { label: "Kapat" },
      {
        label: "🖨️ Yazdır",
        cls: "primary",
        onClick: () => {
          $("#print-area").innerHTML = invoiceHtml(n);
          window.print();
        },
      },
    ],
  });
}

// Veri setindeki hazır görsellerden plaka okuyup giriş modalına aktarabilen ANPR modalını açar
async function openAnprModal() {
  let images = [];
  try {
    images = (await api.datasetList()).images || [];
  } catch (err) {
    toast(err.message, true);
    return;
  }
  if (!images.length) {
    toast("dataset_plates klasöründe görsel bulunamadı.", true);
    return;
  }

  const options = images.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");

  const modal = openModal({
    title: "Veri Setinden Plaka Tara",
    body: `
      <label>Veri Seti Görseli
        <select id="f-img">${options}</select>
      </label>
      <img id="anpr-preview" class="preview" alt="Görsel">
      <p id="anpr-result" class="muted">Plaka algılama bekleniyor...</p>`,
    actions: [
      { label: "Kapat" },
      {
        label: "Plakayı Oku",
        onClick: async (m) => {
          const name = m.querySelector("#f-img").value;
          const result = m.querySelector("#anpr-result");
          result.textContent = "Okunuyor...";
          try {
            const res = await api.recognizeDataset(name);
            m.dataset.plate = res.detected_plate || "";
            result.textContent = `Algılanan Plaka: ${res.detected_plate || "(okunamadı)"}`;
          } catch (err) {
            result.textContent = "Hata: " + err.message;
          }
        },
      },
      {
        label: "Giriş Bilgilerini Doldur",
        cls: "primary",
        onClick: async (m) => {
          const plate = normalizePlateText(m.dataset.plate);
          if (!plate) {
            toast("Önce plakayı okutun.", true);
            return;
          }
          const vacant = state.slots.find((s) => Number(s.is_occupied) === 0);
          if (!vacant) {
            toast("Boş park yeri kalmadı!", true);
            return;
          }
          closeModal();
          openEntryModal(vacant.slot_code, plate, "ANPR Giriş");
        },
      },
    ],
  });

  // Seçilen görsel değiştikçe önizleme <img> kaynağını günceller
  const select = modal.querySelector("#f-img");
  const preview = modal.querySelector("#anpr-preview");
  preview.onerror = () => (preview.alt = "Görsel yüklenemedi");
  const updatePreview = () => (preview.src = api.datasetImageUrl(select.value));
  select.addEventListener("change", updatePreview);
  updatePreview();
}

// Canlı kamera tarama döngüsü için kilit bayrağı ve son okunan plaka/zaman bilgileri
let liveBusy = false;
let lastLivePlate = "";
let lastLiveTime = 0;
// Aynı plakayı 10 saniye içinde tekrar tekrar modal açarak tetiklemeyi önleyen bekleme süresi
const LIVE_COOLDOWN_MS = 10000;

// Plaka karşılaştırmalarında boşluk ve özel karakterleri temizleyip büyük harfe çevirir
function normalizePlateText(raw) {
  return String(raw || "").replace(/[^A-Z0-9]/gi, "").toUpperCase();
}

// Canlı kameradan plaka yakalandığında araç parktaysa çıkış modalını, değilse giriş modalını açar
async function handleLivePlate(detectedPlate) {
  const plate = normalizePlateText(detectedPlate);
  if (!plate) return;

  // Zaten açık bir modal varsa üzerine yeni modal açmaz
  if ($("#modal-root .modal-overlay")) return;

  const now = Date.now();
  if (plate === lastLivePlate && now - lastLiveTime < LIVE_COOLDOWN_MS) {
    return;
  }
  lastLivePlate = plate;
  lastLiveTime = now;

  const activeVehicle = state.vehicles.find(
    (v) => normalizePlateText(v.plate) === plate
  );

  if (activeVehicle) {
    openCheckoutModal(activeVehicle, true);
  } else {
    const vacant = state.slots.find((s) => Number(s.is_occupied) === 0);
    if (!vacant) {
      toast(`${plate} algılandı fakat boş park yeri yok!`, true);
      return;
    }
    openEntryModal(vacant.slot_code, plate, "Kamera Algılama");
  }
}

// Kamera kutusu ve üst kapsayıcısına CSS düzen sınıflarını ekler
function enhanceCameraLayout() {
  const video = $("#live-camera-video");
  if (!video) return;

  const box = $("#live-camera-box") || video.closest(".card") || video.parentElement;
  if (box) {
    box.classList.add("camera-box-square");
    if (box.parentElement) {
      box.parentElement.classList.add("camera-stage-row");
    }
  }
  video.classList.add("camera-wide-video");
}

// Tarayıcı kamerasını başlatır ve her 1 saniyede bir kareyi JPEG olarak backend OCR'a gönderir
async function startLiveCameraLoop() {
  enhanceCameraLayout();
  const video = $("#live-camera-video");
  const statusEl = $("#live-camera-status");
  if (!video) return;

  // Kare yakalamak için görünmez bir <canvas> elemanı oluşturur
  let canvas = $("#live-camera-canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "live-camera-canvas";
    canvas.style.display = "none";
    document.body.appendChild(canvas);
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    if (statusEl) {
      statusEl.textContent = "Bu tarayıcıda kamera desteği bulunamadı.";
    }
    return;
  }

  try {
    if (statusEl) statusEl.textContent = "Kamera izni isteniyor...";

    // Cihaza bağlı video giriş aygıtlarını kontrol eder
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((d) => d.kind === "videoinput");
    if (cameras.length === 0) {
      if (statusEl) {
        statusEl.textContent = "Bağlı kamera bulunamadı ";
      }
      return;
    }

    // Kamera akışını başlatır ve <video> öğesine bağlar
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: { ideal: "environment" },
      },
      audio: false,
    });

    video.srcObject = stream;
    await video.play().catch(() => {});
    if (statusEl) statusEl.textContent = "Canlı kamera aktif — plaka bekleniyor...";

    // Her 1000 ms'de bir mevcut kareyi canvas'a çizip JPEG Blob olarak /api/anpr/live-scan'a yollar
    setInterval(async () => {
      if (liveBusy || !video.videoWidth || !video.videoHeight) return;
      liveBusy = true;
      try {
        const targetW = Math.min(640, video.videoWidth);
        const targetH = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * targetW));
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.65)
        );
        if (!blob) return;

        const data = await api.liveScan(blob);
        const foundPlate = data && (data.detected_plate || data.plate);
        if (foundPlate) {
          if (statusEl) statusEl.textContent = `Algılanan Plaka: ${foundPlate}`;
          await handleLivePlate(foundPlate);
        }
      } catch (_) {
        // Anlık ağ/OCR hatalarında döngüyü kesmeden devam eder
      } finally {
        liveBusy = false;
      }
    }, 1000);
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Kamera açılamadı (${err.name}): ${err.message}`;
    }
  }
}

// Panel sekmesindeki özet istatistik kartlarını (doluluk, binek, kamyon, günlük kazanç, boş slot) çizer
function renderOverview() {
  enhanceCameraLayout();
  const occupied = state.vehicles.length;
  const total = state.slots.length || 80;
  const rate = Math.round((occupied / total) * 100);
  const binek = state.vehicles.filter((v) => v.vehicle_type === "Binek").length;
  const kamyon = state.vehicles.filter((v) => v.vehicle_type === "Kamyon").length;

  const uyari = document.getElementById("dolulukUyarisi");
  if (uyari) {
    if (rate < 20) {
      uyari.textContent = `Uyarı: Otopark doluluğu %20'nin altında (Şu an %${rate})`;
      uyari.style.display = "block";
    } else {
      uyari.style.display = "none";
    }
  }

  const cards = [
    ["📊", "Doluluk Oranı", `%${rate}`],
    ["🚗", "Binek Araç", `${binek} Araç`],
    ["🚚", "Kamyon / Ağır", `${kamyon} Araç`],
  ];
  // Günlük kazanç kartı yalnızca yönetici (admin) rolüne gösterilir
  if (isAdmin) cards.push(["💰", "Günlük Kazanç", money(state.financial && state.financial.daily_revenue)]);
  cards.push(["🅿️", "Boş Kapasite", `${Math.max(0, total - occupied)} Slot`]);

  $("#stats").innerHTML = cards.map(([i, l, v]) => statCard(i, l, v)).join("");
}

// Kat planı (grid) üzerinde uyarı banner alanının varlığını garanti eder
function ensureGridAlertBanner() {
  const container = $("#grid");
  if (!container) return;

  const gridSection = container.closest(".view") || container.parentElement;
  if (!gridSection) return;

  let alertEl = $("#grid-red-alert");
  if (!alertEl) {
    alertEl = document.createElement("div");
    alertEl.id = "grid-red-alert";
    alertEl.className = "grid-red-alert";
    container.parentElement.insertBefore(alertEl, container);
  }
}

// Park slotlarını kod sırasına göre dizip dolu (kırmızı) veya boş (yeşil) kutular halinde çizer
function renderGrid() {
  const container = $("#grid");
  if (!container) return;

  ensureGridAlertBanner();
  container.classList.add("slot-unified-grid");

  const sortedSlots = [...state.slots].sort((a, b) =>
    String(a.slot_code || "").localeCompare(String(b.slot_code || ""), "tr", {
      numeric: true,
    })
  );

  container.innerHTML = sortedSlots
    .map((s) => {
      const occupied = Number(s.is_occupied) === 1;
      // Sadece boş slotlara tıklanarak giriş açılabilmesi için data-slot niteliği eklenir
      const attr = occupied ? "" : `data-slot="${esc(s.slot_code)}"`;
      return `<div class="slot ${occupied ? "occupied" : "free"}" ${attr} title="${esc(s.slot_code)}${occupied && s.plate ? " - " + esc(s.plate) : ""}">
        <div class="slot-code">${esc(s.slot_code)}</div>
        <div class="slot-state">${occupied ? esc(s.plate || "DOLU") : "BOŞ"}</div>
      </div>`;
    })
    .join("");
}

// Tarih metninden YYYY-MM-DD kısmını ayıklar
function normalizeDateStr(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.split(/[T ]/)[0];
}

// Zaman metninden HH:MM kısmını ayıklar
function normalizeTimeStr(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/(\d{2}:\d{2})/);
  return m ? m[1] : "";
}

// Bugünün tarihini YYYY-MM-DD formatında döndürür
function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Şu anki saati HH:00 formatında döndürür
function getCurrentHourPrefix() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:00`;
}

// Kayıt tarihinin seçilen YYYY-MM-DD filtresiyle eşleşip eşleşmediğini kontrol eder
function matchesDateQuery(rawDateStr, qDate) {
  const q = String(qDate || "").trim();
  if (!q) return true;
  return normalizeDateStr(rawDateStr) === q;
}

// Kayıt saatinin seçilen HH:MM veya HH:00 (tüm o saat dilimi) filtresiyle eşleşmesini kontrol eder
function matchesTimeQuery(rawTimeStr, qTime) {
  const q = String(qTime || "").trim();
  if (!q) return true;
  const hhmm = normalizeTimeStr(rawTimeStr);
  if (!hhmm) return false;
  if (q.endsWith(":00")) {
    return hhmm.startsWith(q.slice(0, 3));
  }
  return hhmm === q;
}

// Aktif araç listesini plaka, marka, tür, giriş tarihi ve giriş saatine göre filtreler
function getFilteredVehicles() {
  const qPlateNorm = normalizePlateText($("#v-filter-plate")?.value || "");
  const qPlateRaw = ($("#v-filter-plate")?.value || "").trim().toUpperCase();
  const qModel = ($("#v-filter-model")?.value || "").trim().toLowerCase();
  const qType = ($("#v-filter-type")?.value || "").trim().toLowerCase();
  const qDate = ($("#v-filter-date")?.value || "").trim();
  const qTime = ($("#v-filter-time")?.value || "").trim();

  return state.vehicles.filter((v) => {
    const plateRaw = String(v.plate || "").toUpperCase();
    const plateNorm = normalizePlateText(v.plate || "");
    const model = String(v.model || "").toLowerCase();
    const vType = String(v.vehicle_type || "").toLowerCase();
    const entryStr = String(v.entry_time_str || v.entry_time || "");

    if (qPlateRaw && !plateRaw.includes(qPlateRaw) && !(qPlateNorm && plateNorm.includes(qPlateNorm))) {
      return false;
    }
    if (qModel && !model.includes(qModel)) return false;
    if (qType && vType !== qType) return false;
    if (!matchesDateQuery(entryStr, qDate)) return false;
    if (!matchesTimeQuery(entryStr, qTime)) return false;
    return true;
  });
}

// Filtrelenmiş aktif araçları tablo satırları olarak ekrana basar
function renderVehicles() {
  const box = $("#vehicle-list");
  if (!box) return;

  const filtered = getFilteredVehicles();

  const thead = `
    <thead>
      <tr>
        <th>Plaka</th>
        <th>Marka</th>
        <th>Cins</th>
        <th>Park Yeri</th>
        <th>Giriş Tarih / Saat</th>
        <th>Geçen Süre</th>
        <th>İşlem</th>
      </tr>
    </thead>`;

  const tbody = filtered.length
    ? `<tbody>${filtered
        .map((v) => {
          const origIdx = state.vehicles.indexOf(v);
          return `
          <tr>
            <td><strong>${esc(v.plate)}</strong></td>
            <td>${esc(v.model)}</td>
            <td>${esc(v.vehicle_type)}</td>
            <td><strong>${esc(v.slot_code)}</strong></td>
            <td>${esc(v.entry_time_str || "-")}</td>
            <td>${esc(v.duration_str || "-")}</td>
            <td>
              <div class="row">
                <button class="btn small" data-edit="${origIdx}">Düzenle</button>
                <button class="btn small primary" data-checkout="${origIdx}">Çıkış</button>
              </div>
            </td>
          </tr>`;
        })
        .join("")}</tbody>`
    : `<tbody><tr><td colspan="7" class="table-empty">Kriterlere uygun araç bulunamadı.</td></tr></tbody>`;

  box.innerHTML = `<div class="table-wrap"><table class="data-table">${thead}${tbody}</table></div>`;
}

// Fatura listesini fatura no, plaka, tarih, saat ve ödeme yöntemine göre filtreler
function getFilteredInvoices() {
  const qNo = ($("#i-filter-no")?.value || "").trim().toUpperCase();
  const qPlateNorm = normalizePlateText($("#i-filter-plate")?.value || "");
  const qPlateRaw = ($("#i-filter-plate")?.value || "").trim().toUpperCase();
  const qDate = ($("#i-filter-date")?.value || "").trim();
  const qTime = ($("#i-filter-time")?.value || "").trim();
  const qPay = ($("#i-filter-pay")?.value || "").trim().toLowerCase();

  return state.invoices.filter((inv) => {
    const invNo = String(inv.invoice_no || "").toUpperCase();
    const plateRaw = String(inv.plate || "").toUpperCase();
    const plateNorm = normalizePlateText(inv.plate || "");
    const dtStr = String(inv.exit_time ?? inv.invoice_date ?? "");
    const pay = String(inv.payment_method || "").toLowerCase();

    if (qNo && !invNo.includes(qNo)) return false;
    if (qPlateRaw && !plateRaw.includes(qPlateRaw) && !(qPlateNorm && plateNorm.includes(qPlateNorm))) {
      return false;
    }
    if (!matchesDateQuery(dtStr, qDate)) return false;
    if (!matchesTimeQuery(dtStr, qTime)) return false;
    if (qPay && pay !== qPay) return false;
    return true;
  });
}

// Fatura tarih/saat bilgisini düzenli 'YYYY-MM-DD HH:MM' biçimine getirir
function formatInvoiceDateTime(raw) {
  const s = String(raw || "").trim();
  if (!s) return "-";
  const dPart = normalizeDateStr(s);
  const tPart = normalizeTimeStr(s);
  if (dPart && tPart) return `${dPart} ${tPart}`;
  return s;
}

// Filtrelenmiş faturaları tablo olarak ekrana basar
function renderInvoices() {
  const box = $("#invoice-list");
  if (!box) return;

  const filtered = getFilteredInvoices();

  const thead = `
    <thead>
      <tr>
        <th>Fatura No</th>
        <th>Plaka</th>
        <th>Tarih / Saat</th>
        <th>Ödeme</th>
        <th>Tutar</th>
        <th>İşlem</th>
      </tr>
    </thead>`;

  const tbody = filtered.length
    ? `<tbody>${filtered
        .map((inv) => {
          const origIdx = state.invoices.indexOf(inv);
          const dtFormatted = formatInvoiceDateTime(inv.exit_time ?? inv.invoice_date ?? "");
          return `
          <tr>
            <td><strong>${esc(inv.invoice_no)}</strong></td>
            <td><strong>${esc(inv.plate)}</strong></td>
            <td>${esc(dtFormatted)}</td>
            <td>${esc(inv.payment_method)}</td>
            <td><strong>${money(inv.total_fee)}</strong></td>
            <td><button class="btn small" data-invoice="${origIdx}">Fatura Gör</button></td>
          </tr>`;
        })
        .join("")}</tbody>`
    : `<tbody><tr><td colspan="6" class="table-empty">Kriterlere uygun fatura bulunamadı.</td></tr></tbody>`;

  box.innerHTML = `<div class="table-wrap"><table class="data-table">${thead}${tbody}</table></div>`;
}

// Yönetici için aktif personel listesini ekrana basar
function renderPersonnel() {
  if (!isAdmin) return;
  const listEl = $("#personnel-list");
  if (!listEl) return;

  if (!state.personnel.length) {
    listEl.innerHTML = `<p class="muted">Aktif personel bulunmuyor.</p>`;
    return;
  }

  listEl.innerHTML = state.personnel
    .map((p) => {
      const isSelf = Number(p.id) === Number(user.id);
      const roleLabel = p.role === "admin" ? "Yönetici" : "Personel";
      return `
        <div class="item">
          <div class="avatar ${p.role === "admin" ? "purple" : "orange"}">
            ${p.role === "admin" ? "🛡️" : "👤"}
          </div>
          <div class="item-body">
            <strong>${esc(p.title)} (${esc(p.username)})</strong>
            <div class="muted small">Rol: ${esc(roleLabel)} • Durum: Aktif</div>
          </div>
          ${
            isSelf
              ? `<span class="muted small">Aktif Hesap</span>`
              : `<button class="btn small" data-delete-personnel-id="${esc(p.id)}">Sil</button>`
          }
        </div>`;
    })
    .join("");
}

// Son 4 aylık ciro kartlarını, önceki aya göre yüzde değişimi ve 4 aylık toplamı çizer
function renderLast4MonthsRevenue() {
  const grid = $("#revenue-4m-grid");
  const totalEl = $("#revenue-4m-total");
  if (!grid || !totalEl) return;

  const backendMonths = Array.isArray(state.financial?.last_4_months)
    ? state.financial.last_4_months
    : [];

  let months = [];
  if (backendMonths.length) {
    months = backendMonths.slice(-4).map((m) => ({
      label: m.label || m.month_label || "-",
      amount: Number(m.amount ?? m.total ?? 0),
    }));
  } else {
    // Backend veri sağlamazsa son 4 ayı oluşturup mevcut faturalardan toplar
    const now = new Date();
    for (let i = 3; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({
        year: d.getFullYear(),
        month: d.getMonth(),
        label: d.toLocaleDateString("tr-TR", { month: "short", year: "numeric" }),
        amount: 0,
      });
    }

    state.invoices.forEach((inv) => {
      const rawDate = inv.exit_time ?? inv.invoice_date;
      const amount = Number(inv.total_fee ?? inv.amount ?? 0);
      if (!rawDate || Number.isNaN(amount)) return;

      const datePart = normalizeDateStr(rawDate);
      const parts = datePart.split("-");
      if (parts.length < 2) return;
      const y = Number(parts[0]);
      const mIdx = Number(parts[1]) - 1;

      const match = months.find((m) => m.year === y && m.month === mIdx);
      if (match) {
        match.amount += amount;
      }
    });
  }

  const grandTotal = months.reduce((acc, m) => acc + Number(m.amount || 0), 0);
  totalEl.textContent = money(grandTotal);

  grid.innerHTML = months
    .map((m, idx) => {
      const amt = Number(m.amount || 0);
      let diffHtml = `<span class="rev-diff neutral">Başlangıç</span>`;
      if (idx > 0) {
        const prev = Number(months[idx - 1].amount || 0);
        if (prev > 0) {
          const pct = ((amt - prev) / prev) * 100;
          const sign = pct >= 0 ? "+" : "";
          const cls = pct >= 0 ? "up" : "down";
          diffHtml = `<span class="rev-diff ${cls}">${sign}${pct.toFixed(1)}%</span>`;
        } else if (amt > 0) {
          diffHtml = `<span class="rev-diff up">+100%</span>`;
        }
      }

      return `
        <div class="rev-month-card">
          <div class="rev-month-name">${esc(m.label)}</div>
          <div class="rev-month-val">${money(amt)}</div>
          ${diffHtml}
        </div>`;
    })
    .join("");
}

// Saatlik tarife bilgilerini, yönetici tarife formunu ve günlük/haftalık/aylık/yıllık ciro kartlarını çizer
function renderTariffsAndRevenue() {
  const t = state.tariffs || { binek_saatlik: 40, kamyon_saatlik: 60 };
  const summaryEl = $("#tariff-summary");
  if (summaryEl) {
    summaryEl.innerHTML = `
      <span class="badge">🚗 Binek Saatlik: ${money(t.binek_saatlik)}</span>
      <span class="badge">🚚 Kamyon Saatlik: ${money(t.kamyon_saatlik)}</span>
    `;
  }

  const adminForm = $("#tariff-admin-form");
  if (adminForm) {
    adminForm.classList.toggle("hidden", !isAdmin);
    if (isAdmin) {
      const bInput = $("#t-binek");
      const kInput = $("#t-kamyon");
      // Kullanıcı o an input'a değer yazıyorsa üzerine yazmamak için focus kontrolü yapar
      if (bInput && document.activeElement !== bInput) bInput.value = t.binek_saatlik;
      if (kInput && document.activeElement !== kInput) kInput.value = t.kamyon_saatlik;
    }
  }

  const f = state.financial || {};
  $("#revenue").innerHTML =
    statCard("📅", "Günlük Ciro", money(f.daily_revenue)) +
    statCard("📅", "Haftalık Ciro", money(f.weekly_revenue)) +
    statCard("🗓️", "Aylık Ciro", money(f.monthly_revenue)) +
    statCard("🏛️", "Yıllık Ciro", money(f.yearly_revenue));

  renderLast4MonthsRevenue();
}

// Tüm arayüz bölümlerini güncel state verileriyle yeniden çizer
function renderAll() {
  renderOverview();
  renderGrid();
  renderVehicles();
  renderInvoices();
  renderTariffsAndRevenue();
  if (isAdmin) {
    renderPersonnel();
  }
}

// Faturaları UTF-8 BOM'lu, noktalı virgül (;) ayraçlı CSV dosyası olarak indirir
function downloadReport() {
  const rows = [["Fatura No", "Plaka", "Model", "Süre", "Ödeme", "Matrah", "KDV", "Toplam", "Tarih", "Görevli"]];
  state.invoices.forEach((i) =>
    rows.push([i.invoice_no, i.plate, i.model, i.duration_text, i.payment_method,
      i.subtotal_amount, i.tax_amount, i.total_fee, i.invoice_date, i.operator])
  );
  const csv = "\uFEFF" + rows
    .map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";"))
    .join("\r\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "finans_raporu.csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

// Backend'deki tüm verileri paralel (Promise.allSettled) olarak çekip state ve arayüzü günceller
async function loadAll() {
  const safeCall = (fn, fallback = null) => {
    try {
      return typeof fn === "function" ? fn() : Promise.resolve(fallback);
    } catch (err) {
      return Promise.reject(err);
    }
  };

  const tasks = [
    ["vehicles", safeCall(api?.activeVehicles, [])],
    ["slots", safeCall(api?.slots, [])],
    ["invoices", safeCall(api?.invoices, [])],
    ["tariffs", safeCall(api?.tariffs, state.tariffs)],
    ["personnel", safeCall(api?.personnelList, [])],
  ];
  // Finansal rapor isteği yalnızca yönetici (admin) için gönderilir
  if (isAdmin) {
    tasks.push(["financial", safeCall(api?.financial, state.financial)]);
  }

  const settled = await Promise.allSettled(tasks.map(([, p]) => p));
  const errors = [];

  settled.forEach((res, idx) => {
    const key = tasks[idx][0];
    if (res.status === "fulfilled") {
      if (key === "vehicles") state.vehicles = res.value || [];
      else if (key === "slots") state.slots = res.value || [];
      else if (key === "invoices") state.invoices = res.value || [];
      else if (key === "tariffs" && res.value) state.tariffs = res.value;
      else if (key === "personnel") state.personnel = res.value || [];
      else if (key === "financial" && res.value) state.financial = res.value;
    } else {
      errors.push(`${key}: ${res.reason?.message || "hata"}`);
    }
  });

  renderAll();

  if (errors.length) {
    toast("Bazı veriler alınamadı (" + errors.join(" | ") + ")", true);
  }
}

// Seçilen sekmeyi ve ilgili .view bölümünü aktif yapar
function showView(name) {
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
}

// Açık ('light') veya koyu ('dark') temayı uygular ve localStorage'a kaydeder
function applyTheme(theme) {
  const mode = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", mode);
  localStorage.setItem(THEME_KEY, mode);
  const btn = $("#theme-toggle-btn");
  if (btn) {
    btn.textContent = mode === "dark" ? "☀️ Açık Mod" : "🌙 Koyu Mod";
  }
}

// Üst çubuğa tema değiştirme butonunu ekler ve kayıtlı temayı başlatır
function ensureThemeButton() {
  const saved = localStorage.getItem(THEME_KEY) || "light";
  applyTheme(saved);

  if ($("#theme-toggle-btn")) return;
  const logoutBtn = $("#logout-btn");
  const btn = document.createElement("button");
  btn.id = "theme-toggle-btn";
  btn.type = "button";
  btn.className = "btn small";
  btn.textContent = saved === "dark" ? "☀️ Açık Mod" : "🌙 Koyu Mod";
  btn.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark");
  });

  if (logoutBtn && logoutBtn.parentElement) {
    logoutBtn.parentElement.insertBefore(btn, logoutBtn);
  } else {
    document.body.prepend(btn);
  }
}

// Üst çubuğa "Şifre Değiştir" butonunu ekler
function ensurePasswordButton() {
  if ($("#change-password-btn")) return;
  const logoutBtn = $("#logout-btn");
  const btn = document.createElement("button");
  btn.id = "change-password-btn";
  btn.className = "btn small";
  btn.textContent = "🔑 Şifre Değiştir";
  btn.addEventListener("click", openChangePasswordModal);

  if (logoutBtn && logoutBtn.parentElement) {
    logoutBtn.parentElement.insertBefore(btn, logoutBtn);
  } else {
    document.body.prepend(btn);
  }
}

// Yönetici rolü için "Personeller" sekmesini ve görünüm bölümünü dinamik olarak oluşturur
function ensurePersonnelSection() {
  if (!isAdmin) return;
  const tabsContainer = document.querySelector(".tabs") || $$(".tab")[0]?.parentElement;
  const viewsContainer = document.querySelector(".views") || $("#view-revenue")?.parentElement || $("main");

  if (tabsContainer && !document.querySelector('[data-view="personnel"]')) {
    const tabBtn = document.createElement("button");
    tabBtn.className = "tab";
    tabBtn.dataset.view = "personnel";
    tabBtn.textContent = "Personeller";
    tabBtn.addEventListener("click", () => showView("personnel"));
    tabsContainer.appendChild(tabBtn);
  }

  if (viewsContainer && !$("#view-personnel")) {
    const viewSection = document.createElement("section");
    viewSection.id = "view-personnel";
    viewSection.className = "view";
    viewSection.innerHTML = `
      <div class="view-head">
        <h2>Aktif Personeller</h2>
        <button id="add-personnel-btn" class="btn primary">+ Personel Ekle</button>
      </div>
      <div id="personnel-list" class="list"></div>`;
    viewsContainer.appendChild(viewSection);
  }

  $("#add-personnel-btn")?.addEventListener("click", openAddPersonnelModal);
  $("#personnel-list")?.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-delete-personnel-id]");
    if (delBtn) {
      const targetId = Number(delBtn.dataset.deletePersonnelId);
      const found = state.personnel.find((p) => Number(p.id) === targetId);
      handleDeletePersonnel(found);
    }
  });
}

// Kullanıcı rolüne (admin / personel) göre sekme ve yetki görünümlerini ayarlar
function setupRole() {
  $("#user-info").textContent = `${user.title} (${isAdmin ? "Yönetici" : "Personel"})`;
  if (!isAdmin) {
    // Personel rolünde Finans sekmesi ve bölümü kaldırılır
    document.querySelector('[data-view="revenue"]')?.remove();
    $("#view-revenue")?.remove();
  } else {
    ensurePersonnelSection();
  }
  ensurePasswordButton();
  ensureThemeButton();
}

// Filtre alanlarına ve kapsayıcı satırlarına yardımcı CSS sınıflarını ekler
function layoutFilterRow(inputIds) {
  const els = inputIds.map((id) => $(id)).filter(Boolean);
  if (!els.length) return;

  els.forEach((el) => {
    el.classList.add("sorgu-kutu");
    const lbl = el.closest("label");
    if (lbl) lbl.classList.add("sorgu-etiket");
  });

  const first = els[0];
  let row = first.parentElement;
  while (row && row !== document.body) {
    const hasAll = els.every((el) => row.contains(el));
    if (hasAll) {
      row.classList.add("sorgu-tek-satir");
      break;
    }
    row = row.parentElement;
  }
}

// Araç ve fatura filtre input/select/buton olaylarını bağlar
function bindFilters() {
  layoutFilterRow(["#v-filter-plate", "#v-filter-model", "#v-filter-type", "#v-filter-date", "#v-filter-time", "#v-filter-clear"]);
  layoutFilterRow(["#i-filter-no", "#i-filter-plate", "#i-filter-date", "#i-filter-time", "#i-filter-pay", "#i-filter-clear"]);

  ["#v-filter-plate", "#v-filter-model", "#v-filter-type", "#v-filter-date", "#v-filter-time"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener("input", renderVehicles);
    el.addEventListener("change", renderVehicles);
  });

  $("#v-filter-today")?.addEventListener("click", () => {
    const dateEl = $("#v-filter-date");
    if (dateEl) dateEl.value = getTodayIsoDate();
    renderVehicles();
  });

  $("#v-filter-now-hour")?.addEventListener("click", () => {
    const timeEl = $("#v-filter-time");
    if (timeEl) timeEl.value = getCurrentHourPrefix();
    renderVehicles();
  });

  $("#v-filter-clear")?.addEventListener("click", () => {
    ["#v-filter-plate", "#v-filter-model", "#v-filter-type", "#v-filter-date", "#v-filter-time"].forEach((sel) => {
      const el = $(sel);
      if (el) el.value = "";
    });
    renderVehicles();
  });

  ["#i-filter-no", "#i-filter-plate", "#i-filter-date", "#i-filter-time", "#i-filter-pay"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener("input", renderInvoices);
    el.addEventListener("change", renderInvoices);
  });

  $("#i-filter-today")?.addEventListener("click", () => {
    const dateEl = $("#i-filter-date");
    if (dateEl) dateEl.value = getTodayIsoDate();
    renderInvoices();
  });

  $("#i-filter-now-hour")?.addEventListener("click", () => {
    const timeEl = $("#i-filter-time");
    if (timeEl) timeEl.value = getCurrentHourPrefix();
    renderInvoices();
  });

  $("#i-filter-clear")?.addEventListener("click", () => {
    ["#i-filter-no", "#i-filter-plate", "#i-filter-date", "#i-filter-time", "#i-filter-pay"].forEach((sel) => {
      const el = $(sel);
      if (el) el.value = "";
    });
    renderInvoices();
  });
}

// Üst sekme butonlarına görünüm değiştirme olayını bağlar
$$(".tab").forEach((btn) => btn.addEventListener("click", () => showView(btn.dataset.view)));

// Yenile ve çıkış butonlarının olaylarını bağlar
$("#refresh-btn").addEventListener("click", loadAll);
$("#logout-btn").addEventListener("click", () => {
  sessionStorage.removeItem("otopark_user");
  location.href = "index.html";
});

// ANPR, yeni araç girişi, binek/kamyon girişi ve CSV rapor indirme butonlarını bağlar
$("#anpr-btn").addEventListener("click", openAnprModal);
$("#new-entry-btn")?.addEventListener("click", () => openEntryModal());
$("#new-binek-entry-btn")?.addEventListener("click", () =>
  openEntryModal(null, "", "", "Binek")
);
$("#new-kamyon-entry-btn")?.addEventListener("click", () =>
  openEntryModal(null, "", "", "Kamyon")
);
$("#report-btn")?.addEventListener("click", downloadReport);

// Yönetici tarife güncelleme butonuna tıklanınca ücretleri doğrulayıp API'ye gönderir
$("#save-tariff-btn")?.addEventListener("click", async () => {
  const binek = Number($("#t-binek")?.value);
  const kamyon = Number($("#t-kamyon")?.value);
  if (!binek || binek <= 0 || !kamyon || kamyon <= 0) {
    toast("Geçerli Binek ve Kamyon saatlik ücretleri girin.", true);
    return;
  }
  if (typeof api?.updateTariffs !== "function") {
    toast("api.updateTariffs tanımlı değil (js/api.js kontrol edin).", true);
    return;
  }
  try {
    state.tariffs = await api.updateTariffs({ binek_saatlik: binek, kamyon_saatlik: kamyon });
    renderTariffsAndRevenue();
    toast("Ücretlendirme güncellendi.");
    await loadAll();
  } catch (err) {
    toast(err.message || "Ücretlendirme güncellenemedi!", true);
  }
});

// Filtreleri ve dinamik listelerdeki delegasyon (event delegation) olaylarını başlatır
bindFilters();

$("#grid").addEventListener("click", (e) => {
  const el = e.target.closest("[data-slot]");
  if (el) openEntryModal(el.dataset.slot);
});
$("#vehicle-list").addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-edit]");
  if (editBtn) {
    openEditVehicleModal(state.vehicles[editBtn.dataset.edit]);
    return;
  }
  const btn = e.target.closest("[data-checkout]");
  if (btn) openCheckoutModal(state.vehicles[btn.dataset.checkout], true);
});
$("#invoice-list").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-invoice]");
  if (btn) showInvoice(state.invoices[btn.dataset.invoice]);
});



// Başlangıç kurulumu: rol arayüzü, ilk veri yükleme, canlı kamera ve 30 saniyede bir otomatik yenileme
setupRole();
loadAll();
startLiveCameraLoop();
setInterval(loadAll, 30000);