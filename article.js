
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const TARGETS = new Set([15000, 18000, 20000]);
const MAX_CALLS = 65;
const MAX_EXTRA = 8;
const MAX_JOBS_PER_DAY = 2;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function wordCount(text) {
  return (String(text).match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu) || []).length;
}

function jakartaDay(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date(date));
}

function parseOutline(text, count) {
  const raw = String(text).trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
    .replace(/\s*\x60\x60\x60$/, "");
  const value = JSON.parse(raw);
  const headings = Array.isArray(value.headings)
    ? value.headings.map(h => String(h).trim()).filter(Boolean)
    : [];
  if (!value.title || !value.description ||
      headings.length !== count ||
      new Set(headings.map(h => h.toLowerCase())).size !== count) {
    throw new Error("Kerangka artikel tidak valid. Coba lanjutkan pekerjaan.");
  }
  return {
    title: String(value.title).trim().slice(0, 150),
    description: String(value.description).trim().slice(0, 160),
    headings,
    labels: Array.isArray(value.labels)
      ? value.labels.map(x => String(x).trim()).filter(Boolean).slice(0, 10)
      : []
  };
}

module.exports = function registerArticleRoutes(app, options = {}) {
  // Folder harus berada di luar public.
  const directory = path.resolve(
    process.env.ARTICLE_DATA_DIR || path.join(__dirname, ".article-jobs")
  );
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  let activeId = null;

  const filename = id => path.join(directory, id + ".json");
  const validId = id => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);

  function save(job) {
    job.updatedAt = new Date().toISOString();
    const dest = filename(job.id);
    const tmp = dest + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(job), { mode: 0o600 });
    fs.renameSync(tmp, dest);
  }

  function load(id) {
    if (!validId(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(filename(id), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  function allJobs() {
    return fs.readdirSync(directory)
      .filter(name => name.endsWith(".json") && validId(name.slice(0, -5)))
      .map(name => load(name.slice(0, -5)))
      .filter(Boolean)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function count(job) {
    return job.sections.reduce((sum, s) => sum + wordCount(s.text), 0);
  }

  function status(job, full = false) {
    const words = count(job);
    const state = job.status === "running" && activeId !== job.id
      ? "paused" : job.status;
    const result = {
      success: true,
      id: job.id,
      topic: job.topic,
      category: job.category,
      target: job.target,
      status: state,
      wordCount: words,
      progress: state === "completed" ? 100
        : Math.min(99, Math.floor(words / job.target * 100)),
      sectionsDone: job.sections.length,
      sectionsPlanned: job.outline?.headings.length || 0,
      callsUsed: job.calls,
      message: state === "paused"
        ? "Server sempat berhenti. Pekerjaan dapat dilanjutkan."
        : job.message,
      updatedAt: job.updatedAt
    };
    if (full && state === "completed") {
      result.title = job.outline.title;
      result.description = job.outline.description;
      result.labels = job.outline.labels;
      result.article = job.sections.map(s =>
        "## " + s.heading + "\n\n" + s.text
      ).join("\n\n");
    }
    return result;
  }

  function providerCode(error) {
    const numeric = Number(error?.status || error?.statusCode || error?.code);
    if (Number.isInteger(numeric) && numeric >= 400 && numeric <= 599) return numeric;
    const match = String(error?.message || "").match(/"code"\s*:\s*(\d{3})/);
    return match ? Number(match[1]) : 0;
  }

  async function ask(job, prompt) {
    const model = process.env.GEMINI_MODEL;
    if (!process.env.GEMINI_API_KEY || !model) {
      throw new Error("GEMINI_API_KEY atau GEMINI_MODEL belum dikonfigurasi.");
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      if (job.calls >= MAX_CALLS) {
        throw new Error("Batas pemanggilan AI per artikel tercapai.");
      }

      job.calls++;
      save(job);

      try {
        let response;
        if (options.generate) {
          // Digunakan untuk pengujian lokal, bukan oleh endpoint publik.
          response = await options.generate(prompt);
        } else {
          const { GoogleGenAI } = await import("@google/genai");
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: { timeout: 120000 }
          });
          response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: { maxOutputTokens: 8192 }
          });
        }
        const text = typeof response === "string"
          ? response.trim() : String(response.text || "").trim();
        if (!text) throw new Error("AI tidak menghasilkan teks.");
        return text;

      } catch (error) {
        const code = providerCode(error);
        if ([429, 500, 502, 503, 504].includes(code) && attempt < 2) {
          job.message = "Gemini sementara sibuk. Mencoba kembali...";
          save(job);
          await sleep(attempt === 0 ? 10000 : 25000);
          continue;
        }
        
let detail = String(error?.message || "Unknown error");

const apiKey = process.env.GEMINI_API_KEY;

if (apiKey) {
  detail = detail.split(apiKey).join("[REDACTED]");
}

detail = detail.replace(
  /AIza[0-9A-Za-z_-]{20,}/g,
  "[REDACTED]"
);

console.error(
  "Article AI error:",
  code || "unknown",
  detail.slice(0, 800)
);

        throw new Error(code
          ? "Gemini API error " + code + ". Periksa kuota dan model."
          : "Permintaan Gemini gagal atau tidak menghasilkan teks.");
      }
    }
  }

  async function run(job) {
    try {
      job.status = "running";
      job.message = "Menyiapkan kerangka artikel...";
      save(job);

      const sectionCount = Math.ceil(job.target / 1000) + 1;
      const editorial = [
        "Bahasa Indonesia alami, jelas dan informatif.",
        "Jangan mengulang isi demi mengejar panjang artikel.",
        "Jangan mengarang statistik, kutipan, URL, atau sumber.",
        "Hindari klaim medis, hukum, dan finansial tanpa sumber yang diverifikasi.",
        "Gunakan contoh praktis yang jelas disebut sebagai ilustrasi.",
        "Tulis Markdown sederhana, bukan HTML dan bukan H1."
      ].join(" ");

      if (!job.outline) {
        const outline = await ask(job,
          "Buat kerangka artikel mendalam untuk blog SeputarInfo. " +
          "Topik: " + JSON.stringify(job.topic) + ". " +
          "Kategori: " + JSON.stringify(job.category) + ". " +
          editorial +
          "\nKeluarkan hanya JSON valid berbentuk: " +
          '{"title":"judul SEO","description":"maksimal 160 karakter","labels":["label"],"headings":["bagian 1","bagian 2"]}. ' +
          "Wajib tepat " + sectionCount +
          " heading H2 yang unik, saling melengkapi, dan terurut. " +
          "Awali dengan pengantar, akhiri dengan FAQ dan kesimpulan.");
        job.outline = parseOutline(outline, sectionCount);
        save(job);
      }

      for (let i = job.mainDone; i < job.outline.headings.length; i++) {
        const heading = job.outline.headings[i];
        job.message = "Menulis bagian " + (i + 1) + "/" +
          job.outline.headings.length + ": " + heading;
        save(job);
        const text = await ask(job,
          "Tuliskan HANYA isi bagian artikel berikut tanpa mengulang heading. " +
          "Judul artikel: " + JSON.stringify(job.outline.title) +
          "\nTopik: " + JSON.stringify(job.topic) +
          "\nDaftar seluruh bagian: " + JSON.stringify(job.outline.headings) +
          "\nBagian saat ini: " + JSON.stringify(heading) +
          "\nBagian sebelumnya berakhir: " +
          JSON.stringify(job.sections.at(-1)?.text.slice(-800) || "") +
          "\nTarget 1.100 sampai 1.350 kata yang unik dan bermanfaat. " +
          editorial + " Gunakan H3 jika diperlukan. Mulai langsung dari isi.");
        if (wordCount(text) < 250) {
          throw new Error("Bagian terlalu singkat. Lanjutkan pekerjaan setelah memeriksa model atau kuota.");
        }

        job.sections.push({ heading, text });
        job.mainDone = i + 1;
        save(job);
      }

      while (count(job) < job.target && job.extraDone < MAX_EXTRA) {
        const missing = job.target - count(job);
        job.message = "Menambah pembahasan unik. Kekurangan " + missing + " kata.";
        save(job);

        const text = await ask(job,
          "Tambahkan satu bagian baru untuk artikel: " +
          JSON.stringify(job.outline.title) +
          "\nBagian yang sudah ada: " +
          JSON.stringify(job.sections.map(s => s.heading)) +
          "\nPilih pembahasan praktis yang belum dibahas. " +
          "Target " + Math.min(1400, Math.max(650, missing + 100)) +
          " kata. Baris pertama wajib berupa heading ## yang unik, " +
          "lalu isi bagian. " + editorial);
        const lines = text.split(/\r?\n/);
        const heading = (lines.shift() || "").replace(/^#+\s*/, "").trim();
        const body = lines.join("\n").trim();

        if (!heading || wordCount(body) < 250 ||
            job.sections.some(s => s.heading.toLowerCase() === heading.toLowerCase())) {
          throw new Error("Bagian tambahan belum memenuhi ketentuan. Coba lanjutkan pekerjaan.");
        }

        // Letakkan penambahan sebelum bagian terakhir (kesimpulan).
        job.sections.splice(Math.max(0, job.sections.length - 1), 0, {
          heading, text: body
        });
        job.extraDone++;
        save(job);
      }

      if (count(job) < job.target) {
        job.status = "incomplete";
        job.message = "Target kata belum tercapai. Artikel tidak siap dipublikasikan.";
      } else {
        job.status = "completed";
        job.message = "Target kata tercapai. Periksa fakta, isi, dan sumber sebelum publikasi.";
      }
      save(job);

    } catch (error) {
      job.status = "failed";
      job.message = error.message;
      try { save(job); } catch {
        console.error("Gagal menyimpan progres artikel.");
      }
    } finally {
      activeId = null;
    }
  }

  function start(job) {
    activeId = job.id;
    job.status = "running";
    job.message = "Pekerjaan diterima.";
    try { save(job); } catch (error) {
      activeId = null;
      throw error;
    }
    setImmediate(() => { void run(job); });
  }

  // Semua route harus didaftarkan SETELAH app.use(requireAuth).
  app.get("/api/articles", (req, res) => {
    res.json({ success: true, jobs: allJobs().slice(0, 20).map(job => status(job)) });
  });

  app.post("/api/articles", (req, res) => {
    if (!req.is("application/json")) return res.status(415).json({
      success: false, message: "Gunakan JSON."
    });
    if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_MODEL) {
      return res.status(503).json({
        success: false, message: "GEMINI_API_KEY dan GEMINI_MODEL wajib dikonfigurasi."
      });
    }

    if (activeId) return res.status(409).json({
      success: false, id: activeId, message: "Masih ada artikel yang sedang dibuat."
    });
    const topic = String(req.body?.topic || "").trim();
    const category = String(req.body?.category || "Informasi").trim().slice(0, 100);
    const target = Number(req.body?.target || 15000);
    if (topic.length < 3 || topic.length > 300 || !TARGETS.has(target)) {
      return res.status(400).json({
        success: false, message: "Topik 3–300 karakter; target 15000, 18000, atau 20000."
      });
    }

    const day = jakartaDay(Date.now());
    if (allJobs().filter(job => jakartaDay(job.createdAt) === day).length >= MAX_JOBS_PER_DAY) {
      return res.status(429).json({
        success: false, message: "Batas 2 artikel baru per hari (WIB) tercapai."
      });
    }

    const job = {
      id: randomUUID(), topic, category, target, status: "running",
      sections: [], outline: null, mainDone: 0, extraDone: 0, calls: 0,
      createdAt: new Date().toISOString()
    };
    start(job);
    res.status(202).json(status(job));
  });

  app.get("/api/articles/:id", (req, res) => {
    const job = load(req.params.id);
    if (!job) return res.status(404).json({
      success: false, message: "Pekerjaan artikel tidak ditemukan."
    });
    res.json(status(job, true));
  });

  app.post("/api/articles/:id/resume", (req, res) => {
    const job = load(req.params.id);
    if (!job) return res.status(404).json({
      success: false, message: "Pekerjaan artikel tidak ditemukan."
    });
    if (activeId || status(job).status === "completed" ||
        job.calls >= MAX_CALLS || job.extraDone >= MAX_EXTRA) {
      return res.status(409).json({
        success: false, message: "Pekerjaan tidak dapat dilanjutkan saat ini."
      });
    }
    start(job);
    res.status(202).json(status(job));
  });
};
