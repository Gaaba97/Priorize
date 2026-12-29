// Faz o Priorize abrir como app mesmo sem internet. Com internet, os arquivos vêm
// sempre do site, então publicar na main atualiza também os apps instalados.
// As listas não passam por aqui: quem cuida delas é o Firestore.
const CACHE = "priorize-1";
const SHELL = ["dashboard.html", "index.html", "dashboard.css", "dashboard.js", "dados.js", "prazos.js",
  "tela.js", "historico.js", "estatisticas.js", "app.js", "google.png", "Favicon.ico"];
const FIREBASE = "https://www.gstatic.com/firebasejs/";

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(SHELL.map(file => new Request(file, { cache: "no-cache" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("priorize-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const { request } = e;
  if (request.method !== "GET") return;
  if (request.url.startsWith(FIREBASE)) e.respondWith(cacheFirst(e));
  else if (request.url.startsWith(self.registration.scope)) e.respondWith(networkFirst(e));
});

function keep(e, key, response) {
  if (!response.ok) return;
  const copy = response.clone();
  e.waitUntil(caches.open(CACHE).then(cache => cache.put(key, copy)));
}

// O endereço do Firebase traz a versão, então o conteúdo nunca muda.
async function cacheFirst(e) {
  const saved = await caches.match(e.request);
  if (saved) return saved;
  const response = await fetch(e.request);
  keep(e, e.request, response);
  return response;
}

// O ?v= fica fora da chave, para guardar só a versão mais nova de cada arquivo.
async function networkFirst(e) {
  const key = e.request.url.split(/[?#]/)[0];
  try {
    const response = await fetch(e.request.url, { cache: "no-cache" });
    keep(e, key, response);
    return response;
  } catch (error) {
    const saved = await caches.match(key);
    if (saved) return saved;
    throw error;
  }
}
