
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const path = require("path");

const app = express();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/health", (req, res) => {
  res.json({ status: "healthy" });
});

app.get("/api/status", (req, res) => {
  res.json({
    success: true,
    app: "SEPUTARINFO AI AUTO POST",
    status: "running",
    blog: "https://seputarinfo.eu.org",
    timezone: "Asia/Jakarta",
    dailyTarget: 2,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY)
  });
});

// TEST MESIN AI
app.post("/api/ai/test", async (req, res) => {
  try {
    const topic = String(req.body.topic || "").trim();

    if (!topic || topic.length > 300) {
      return res.status(400).json({
        success: false,
        message: "Topik wajib diisi, maksimal 300 karakter."
      });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        success: false,
        message: "GEMINI_API_KEY belum dikonfigurasi di server."
      });
    }

    const { GoogleGenAI } = await import("@google/genai");

    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY
    });

    const response = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL || "gemini-3.8-flash",
      contents: `
        Kamu adalah penulis profesional blog SeputarInfo.

        Buat contoh artikel dalam bahasa Indonesia.
        Topik: ${topic}

        Ketentuan:
        - Judul menarik dan informatif.
        - Pendahuluan.
        - Minimal 4 subjudul.
        - Isi artikel informatif dan natural.
        - Tidak mengarang fakta.
        - Tambahkan kesimpulan.
        - Panjang sekitar 400-500 kata.

        Ini adalah pengujian mesin AI, bukan artikel final.
      `,
      config: {
        maxOutputTokens: 1500
      }
    });

    const article = response.text || "";

    if (!article.trim()) {
      throw new Error("AI tidak menghasilkan teks.");
    }

    res.json({
      success: true,
      message: "Mesin Gemini AI berhasil bekerja!",
      article: article
    });

  } catch (error) {
    console.error("Gemini Error:", error.message);

    res.status(500).json({
      success: false,
      message: "Gagal menghasilkan artikel. Periksa konfigurasi AI."
    });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    "SEPUTARINFO AI AUTO POST berjalan pada port " + PORT
  );
});
