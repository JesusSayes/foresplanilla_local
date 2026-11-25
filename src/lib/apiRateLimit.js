// Control de llamadas a la API: gap mínimo entre llamadas, reintentos con backoff
// exponencial ante rate-limit (429) y semáforo para limitar la concurrencia.

let _lastApiAt = 0;
const MIN_API_GAP = 400; // ms entre llamadas — máx ~2.5 req/seg

export const withRetry = async (fn, retries = 5) => {
  for (let attempt = 0; attempt <= retries; attempt++) {
    // Throttle global: esperar el gap mínimo desde la última llamada API
    const wait = MIN_API_GAP - (Date.now() - _lastApiAt);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    _lastApiAt = Date.now();

    try {
      return await fn();
    } catch (err) {
      // Detección robusta de rate-limit en múltiples formatos de error
      const msg = String(err?.message || err?.response?.data?.message || err?.response?.data?.detail || err || "").toLowerCase();
      const status = err?.response?.status || err?.status || err?.statusCode || err?.code;
      const isRateLimit = msg.includes("rate limit") || msg.includes("429")
        || msg.includes("too many") || msg.includes("throttl") || status === 429 || status === "429";
      if (!isRateLimit || attempt === retries) throw err;
      // Backoff exponencial: 1s, 2s, 4s, 8s, 16s
      await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt)));
    }
  }
};

// Procesa un array con concurrencia limitada para evitar rate-limit de la API
export const mapWithConcurrency = async (items, mapper, concurrency = 1) => {
  const results = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      results[i] = await mapper(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
};

// Semáforo global para limitar llamadas API concurrentes (usado dentro de Promise.all)
export const createLimiter = (maxConcurrent = 1) => {
  let active = 0;
  const queue = [];
  const drain = () => { while (active < maxConcurrent && queue.length) { active++; queue.shift()(); } };
  return (fn) => new Promise((resolve, reject) => {
    const run = () => fn()
      .then(r => { resolve(r); active--; drain(); })
      .catch(e => { reject(e); active--; drain(); });
    if (active < maxConcurrent) { active++; run(); }
    else queue.push(run);
  });
};

export const apiLimiter = createLimiter(2);