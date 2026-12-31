
const BLOGGER_API =
  "https://www.googleapis.com/blogger/v3";

const TOKEN_URL =
  "https://oauth2.googleapis.com/token";

// ==============================
// KONFIGURASI BLOGGER
// ==============================

function getConfig() {
  const config = {
    clientId: process.env.BLOGGER_CLIENT_ID,
    clientSecret: process.env.BLOGGER_CLIENT_SECRET,
    refreshToken: process.env.BLOGGER_REFRESH_TOKEN,
    blogId: process.env.BLOGGER_BLOG_ID
  };

  for (const [key, value] of Object.entries(config)) {
    if (!value || !value.trim()) {
      throw new Error(
        "Konfigurasi Blogger belum lengkap: " + key
      );
    }
  }

  return config;
}

// ==============================
// ACCESS TOKEN OTOMATIS
// ==============================

let cachedToken = null;
let tokenExpires = 0;

async function getAccessToken() {
  if (
    cachedToken &&
    Date.now() < tokenExpires - 60000
  ) {
    return cachedToken;
  }

  const config = getConfig();

  const params = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: config.refreshToken,
    grant_type: "refresh_token"
  });

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type":
        "application/x-www-form-urlencoded"
    },
    body: params,
    signal: AbortSignal.timeout(30000)
  });

  const data = await response.json();

  if (!response.ok || !data.access_token) {
    throw new Error(
      "OAuth Blogger gagal: " +
      (data.error || response.status)
    );
  }

  cachedToken = data.access_token;

  tokenExpires =
    Date.now() +
    Number(data.expires_in || 3600) * 1000;

  return cachedToken;
}

// ==============================
// BLOGGER API REQUEST
// ==============================

async function bloggerRequest(
  endpoint,
  method = "GET",
  body = null
) {
  const token = await getAccessToken();

  const options = {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    signal: AbortSignal.timeout(60000)
  };

  if (body !== null) {
    options.body = JSON.stringify(body);
  }

  const response = await fetch(
    BLOGGER_API + endpoint,
    options
  );

  const data = await response.json();

  if (!response.ok) {
    if (response.status === 401) {
      cachedToken = null;
      tokenExpires = 0;
    }

    throw new Error(
      "Blogger API " +
      response.status +
      ": " +
      (data.error?.message || "Request gagal")
    );
  }

  return data;
}

// ==============================
// TEST KONEKSI BLOGGER
// ==============================

async function testConnection() {
  const config = getConfig();

  const blog = await bloggerRequest(
    "/blogs/" +
    encodeURIComponent(config.blogId)
  );

  return {
    success: true,
    blogId: blog.id,
    name: blog.name,
    url: blog.url
  };
}

// ==============================
// BUAT ARTIKEL BLOGGER
// ==============================

async function createPost({
  title,
  content,
  labels = [],
  draft = true
}) {
  const config = getConfig();

  if (
    typeof title !== "string" ||
    !title.trim()
  ) {
    throw new Error("Judul artikel wajib diisi.");
  }

  if (
    typeof content !== "string" ||
    !content.trim()
  ) {
    throw new Error("Isi artikel wajib diisi.");
  }

  if (!Array.isArray(labels)) {
    throw new Error("Labels harus berupa array.");
  }

  const post = await bloggerRequest(
    "/blogs/" +
    encodeURIComponent(config.blogId) +
    "/posts?isDraft=" +
    (draft === false ? "false" : "true"),

    "POST",

    {
      kind: "blogger#post",
      title: title.trim(),
      content,
      labels: labels
        .filter(label => typeof label === "string")
        .map(label => label.trim())
        .filter(Boolean)
        .slice(0, 10)
    }
  );

  return {
    success: true,
    postId: post.id,
    title: post.title,
    url: post.url || null,
    status: post.status || null
  };
}

// ==============================
// SIMPAN SEBAGAI DRAFT
// ==============================

async function saveDraft(article) {
  return createPost({
    ...article,
    draft: true
  });
}

// ==============================
// PUBLIKASI ARTIKEL BARU
// ==============================

async function publishArticle(article) {
  return createPost({
    ...article,
    draft: false
  });
}

// ==============================
// PUBLIKASI DRAFT YANG SUDAH ADA
// ==============================

async function publishDraft(postId) {
  const config = getConfig();

  if (!postId) {
    throw new Error("Post ID wajib diisi.");
  }

  return bloggerRequest(
    "/blogs/" +
    encodeURIComponent(config.blogId) +
    "/posts/" +
    encodeURIComponent(String(postId)) +
    "/publish",

    "POST"
  );
}

// ==============================
// EXPORT MODULE
// ==============================

module.exports = {
  testConnection,
  createPost,
  saveDraft,
  publishArticle,
  publishDraft
};
