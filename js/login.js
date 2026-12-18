// Tarayıcı hafızasındaki (localStorage) kayıtlı temayı okur, yoksa 'light' temasını sayfaya uygular
document.documentElement.setAttribute(
  "data-theme",
  localStorage.getItem("otopark_theme") || "light"
);

// HTML üzerindeki form, input, etiket, hata kutusu ve rol sekmelerini seçer
const form = document.getElementById("login-form");
const usernameInput = document.getElementById("username");
const passwordInput = document.getElementById("password");
const usernameLabel = document.getElementById("username-label");
const errorBox = document.getElementById("login-error");
const submitBtn = document.getElementById("login-btn");
const roleTabs = document.querySelectorAll(".role-tab");

// Varsayılan giriş rolünü 'admin' olarak tutar
let selectedRole = "admin";

// Personel veya Yönetici sekmesine basıldığında arayüz metinlerini ve renk temasını günceller
function setRole(role) {
  // Gelen değer 'admin' ise 'admin', değilse 'personel' yapar
  selectedRole = role === "admin" ? "admin" : "personel";
  // CSS tarafında rol bazlı renk değişimi için body'nin data-login-role özelliğini günceller
  document.body.dataset.loginRole = selectedRole;
  // Seçili sekmeye 'active' sınıfı ekler, diğerinden kaldırır
  roleTabs.forEach((t) => t.classList.toggle("active", t.dataset.role === selectedRole));
  const isAdmin = selectedRole === "admin";
  // Seçilen role göre etiket, placeholder ve giriş butonu metnini değiştirir
  usernameLabel.textContent = isAdmin ? "YÖNETİCİ KODU" : "PERSONEL NUMARASI";
  submitBtn.textContent = isAdmin ? "Yönetici Girişi Yap" : "Personel Girişi Yap";
  // Sekme değişince varsa eski hata mesajını gizler
  hideError();
}

// Hata kutusuna mesaj yazar ve görünür hale getirir
function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove("hidden");
}

// Hata kutusunu gizler
function hideError() {
  errorBox.classList.add("hidden");
}

// Giriş isteği sürerken butonu pasif yapar ve yazısını değiştirir
function setLoading(loading) {
  submitBtn.disabled = loading;
  submitBtn.textContent = loading
    ? "Giriş yapılıyor..."
    : selectedRole === "admin"
    ? "Yönetici Girişi Yap"
    : "Personel Girişi Yap";
}

// Personel / Yönetici sekmelerine tıklama olayını bağlar
roleTabs.forEach((tab) => tab.addEventListener("click", () => setRole(tab.dataset.role)));

// "Hızlı Test Doldurma" butonlarına basıldığında ilgili rolü seçip örnek kullanıcı adı/şifre yazar
document.querySelectorAll("[data-quick]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const role = btn.dataset.quick;
    setRole(role);
    usernameInput.value = role === "admin" ? "admin" : "1001";
    passwordInput.value = role === "admin" ? "admin" : "1001";
  });
});

// Giriş formu gönderildiğinde (submit) çalışır
form.addEventListener("submit", async (e) => {
  // Sayfanın klasik form gönderimiyle yenilenmesini engeller
  e.preventDefault();
  hideError();

  // Kullanıcı adı ve şifreyi input'lardan alır
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  // Boş alan varsa istek atmadan uyarı gösterir
  if (!username || !password) {
    showError("Lütfen kullanıcı adı ve şifre girin.");
    return;
  }

  setLoading(true);
  try {
    // Backend'e giriş isteği gönderir
    const loggedUser = await api.login({ username, password });
    // Veritabanından dönen kullanıcının rolünü küçük harfe çevirir
    const dbRole = String(loggedUser.role || "").toLowerCase();

    // Kullanıcının veritabanındaki rolü ile seçtiği sekme uyuşmuyorsa girişi reddeder
    if (dbRole !== selectedRole) {
      showError(
        selectedRole === "personel"
          ? 'Bu alandan sadece Personel girişi yapılabilir! Yönetici girişi için "Yönetici" sekmesini seçin.'
          : "Bu alandan sadece Yönetici girişi yapılabilir! Personel bilgileriyle buradan giriş yapamazsınız."
      );
      return;
    }

    // Giriş başarılıysa kullanıcı bilgilerini tarayıcı oturumuna (sessionStorage) kaydeder
    sessionStorage.setItem("otopark_user", JSON.stringify(loggedUser));
    // Ana panel sayfasına yönlendirir
    location.href = "dashboard.html";
  } catch (err) {
    // Hatalı şifre veya bağlantı hatası durumunda mesaj gösterir
    showError(err.message || "Hatalı kullanıcı bilgisi veya şifre! (Sunucu bağlantısını kontrol edin)");
  } finally {
    // İşlem bitince butonu tekrar aktif hale getirir
    setLoading(false);
  }
});

// Kullanıcı zaten oturum açmışsa login sayfasında bekletmeden doğrudan dashboard'a yönlendirir
if (sessionStorage.getItem("otopark_user")) {
  location.href = "dashboard.html";
}

// Sayfa ilk açıldığında varsayılan olarak 'admin' sekmesini aktif eder
setRole("admin");