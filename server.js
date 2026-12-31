
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const path = require("path");
const crypto = require("crypto");
const blogger = require("./blogger");

const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "2mb" }));

// ==============================
// KONFIGURASI ADMIN
// ==============================

const ADMIN_USERNAME = process.env.ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

const sessions = new Map();
const loginAttempts = new Map();
const aiAttempts = new Map();

const SESSION_DURATION = 24 * 60 * 60 * 1000;

// ==============================
// FUNGSI KEAMANAN
// ==============================

function safeEqual(a, b) {
  const x = crypto.createHash("sha256")
    .update(String(a)).digest();

  const y = crypto.createHash("sha256")
    .update(String(b)).digest();

  return crypto.timingSafeEqual(x, y);
}

function getToken(req) {
  const cookies = req.headers.cookie || "";

  const match = cookies.match(
    /(?:^|;\s*)seputarinfo_session=([a-f0-9]{64})(?:;|$)/
  );

  return match ? match[1] : "";
}

function getSession(req) {
  const token = getToken(req);
  const session = sessions.get(token);

  if (!session) return null;

  if (Date.now() >= session.expires) {
    sessions.delete(token);
    return null;
  }

  return session;
}

function requireAuth(req, res, next) {
  const session = getSession(req);

  if (!session) {
    if (req.path.startsWith("/api/")) {
      return res.status(401).json({
        success: false,
        message: "Silakan login terlebih dahulu."
      });
    }

    return res.redirect("/login");
  }

  req.session = session;
  next();
}

// ==============================
// PEMBATASAN PERMINTAAN
// ==============================

function rateLimit(store, key, max, duration) {
  const now = Date.now();

  let record = store.get(key);

  if (!record || now >= record.expires) {
    record = {
      count: 0,
      expires: now + duration
    };

    store.set(key, record);
  }

  if (record.count >= max) return false;

  record.count++;
  return true;
}

setInterval(() => {
  const now = Date.now();

  for (const store of [
    sessions,
    loginAttempts,
    aiAttempts
  ]) {
    for (const [key, value] of store) {
      if (now >= value.expires) {
        store.delete(key);
      }
    }
  }
}, 60000).unref();

// ==============================
// HEALTH CHECK
// ==============================

app.get("/health", (req, res) => {
  res.json({
    status: "healthy"
  });
});

// ==============================
// HALAMAN LOGIN
// ==============================

app.get("/login", (req, res) => {
  res.set("Cache-Control", "no-store");

  if (getSession(req)) {
    return res.redirect("/");
  }

  res.sendFile(
    path.join(__dirname, "public", "login.html")
  );
});

// ==============================
// API LOGIN
// ==============================

app.post("/api/login", (req, res) => {
  res.set("Cache-Control", "no-store");

  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
    return res.status(503).json({
      success: false,
      message: "Admin belum dikonfigurasi."
    });
  }

  const allowed = rateLimit(
    loginAttempts,
    req.ip,
    5,
    15 * 60 * 1000
  );

  if (!allowed) {
    return res.status(429).json({
      success: false,
      message: "Terlalu banyak percobaan. Tunggu 15 menit."
    });
  }

  const username = String(req.body?.username || "");
  const password = String(req.body?.password || "");

  const userValid = safeEqual(
    username,
    ADMIN_USERNAME
  );

  const passwordValid = safeEqual(
    password,
    ADMIN_PASSWORD
  );

  if (!userValid || !passwordValid) {
    return res.status(401).json({
      success: false,
      message: "Username atau password salah."
    });
  }

  sessions.delete(getToken(req));

  const token = crypto.randomBytes(32)
    .toString("hex");

  sessions.set(token, {
    username: ADMIN_USERNAME,
    expires: Date.now() + SESSION_DURATION
  });

  loginAttempts.delete(req.ip);

  res.cookie("seputarinfo_session", token, {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    maxAge: SESSION_DURATION,
    path: "/"
  });

  res.json({
    success: true,
    message: "Login berhasil."
  });
});

// ==============================
// PROTEKSI DASHBOARD DAN API
// ==============================

app.use(requireAuth);

app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// ==============================
// API LOGOUT
// ==============================

app.post("/api/logout", (req, res) => {
  sessions.delete(getToken(req));

  res.clearCookie("seputarinfo_session", {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/"
  });

  res.json({
    success: true,
    message: "Logout berhasil."
  });
});

// ==============================
// DASHBOARD
// ==============================

app.use(
  express.static(
    path.join(__dirname, "public")
  )
);

app.get("/", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

// ==============================
// STATUS APLIKASI
// ==============================

app.get("/api/status", (req, res) => {
  res.json({
    success: true,
    app: "SEPUTARINFO AI AUTO POST",
    status: "running",
    blog: "https://seputarinfo.eu.org",
    timezone: "Asia/Jakarta",
    dailyTarget: 2,
    aiConfigured: Boolean(
      process.env.GEMINI_API_KEY
    ),
    authenticated: true
  });
});

// ==============================
// GENERATOR ARTIKEL AI
// ==============================

let aiBusy = false;

app.post("/api/ai/test", async (req, res) => {
  const topic = String(
    req.body?.topic || ""
  ).trim();

  if (!topic || topic.length > 300) {
    return res.status(400).json({
      success: false,
      message: "Topik wajib diisi, maksimal 300 karakter."
    });
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({
      success: false,
      message: "GEMINI_API_KEY belum dikonfigurasi."
    });
  }

  if (aiBusy) {
    return res.status(429).json({
      success: false,
      message: "AI sedang bekerja. Silakan tunggu."
    });
  }

  const allowed = rateLimit(
    aiAttempts,
    "admin",
    10,
    60 * 60 * 1000
  );

  if (!allowed) {
    return res.status(429).json({
      success: false,
      message: "Batas 10 permintaan AI per jam tercapai."
    });
  }

  aiBusy = true;

  try {
    const { GoogleGenAI } =
      await import("@google/genai");

    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY
    });

    const response =
      await ai.models.generateContent({
        model:
          process.env.GEMINI_MODEL ||
          "gemini-3.8-flash",

        contents: `
Kamu adalah penulis profesional blog SeputarInfo.

Buat artikel dalam bahasa Indonesia.

Topik: ${topic}

Ketentuan:
- Judul menarik dan informatif.
- Pendahuluan.
- Minimal 4 subjudul.
- Isi artikel informatif dan natural.
- Tidak mengarang fakta.
- Tambahkan kesimpulan.
- Panjang sekitar 400-500 kata.

Ini adalah pengujian mesin AI.
        `,

        config: {
          maxOutputTokens: 4096
        }
      });

    const article = response.text || "";

    if (!article.trim()) {
      throw new Error("AI tidak menghasilkan teks.");
    }

    const wordCount = article
      .trim()
      .split(/\s+/).length;

    res.json({
      success: true,
      message: "Artikel berhasil dibuat!",
      wordCount,
      article
    });

  } catch (error) {
    console.error(
      "Gemini Error:",
      error.message
    );

    res.status(500).json({
      success: false,
      message: "Gagal menghasilkan artikel. Periksa konfigurasi AI."
    });

  } finally {
    aiBusy = false;
  }
});

// ==============================
// SERVER
// ==============================

// ==============================
// BLOGGER API INTEGRATION
// ==============================

// TEST KONEKSI BLOGGER
app.get("/api/blogger/status", async (req, res) => {
  try {
    const result = await blogger.testConnection();

    res.json({
      success: true,
      message: "Blogger berhasil terhubung!",
      blog: result
    });

  } catch (error) {
    console.error("Blogger Error:", error.message);

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// SIMPAN ARTIKEL SEBAGAI DRAFT
app.post("/api/blogger/draft", async (req, res) => {
  try {
    const { title, content, labels } = req.body || {};

    const result = await blogger.saveDraft({
      title,
      content,
      labels
    });

    res.json({
      success: true,
      message: "Draft berhasil disimpan!",
      post: result
    });

  } catch (error) {
    console.error("Draft Error:", error.message);

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// PUBLIKASIKAN ARTIKEL
app.post("/api/blogger/publish", async (req, res) => {
  try {
    const { title, content, labels, confirm } =
      req.body || {};

    if (confirm !== true) {
      return res.status(400).json({
        success: false,
        message: "Konfirmasi publikasi diperlukan."
      });
    }

    const result = await blogger.publishArticle({
      title,
      content,
      labels
    });

    res.json({
      success: true,
      message: "Artikel berhasil dipublikasikan!",
      post: result
    });

  } catch (error) {
    console.error("Publish Error:", error.message);

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// PUBLIKASIKAN DRAFT
app.post("/api/blogger/publish-draft", async (req, res) => {
  try {
    const { postId, confirm } = req.body || {};

    if (confirm !== true || !postId) {
      return res.status(400).json({
        success: false,
        message: "Post ID dan konfirmasi diperlukan."
      });
    }

    const result = await blogger.publishDraft(postId);

    res.json({
      success: true,
      message: "Draft berhasil dipublikasikan!",
      post: result
    });

  } catch (error) {
    console.error("Publish Draft Error:", error.message);

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

require("./article")(app);
const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    "SEPUTARINFO AI AUTO POST berjalan pada port " +
    PORT
  );
});
