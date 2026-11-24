// Cliente HTTP del backend local. Deliberadamente NO usa el SDK de Base44:
// las decisiones de autorización (por ejemplo, la elegibilidad de horas extras)
// las resuelve el backend local.
const BASE_URL = (import.meta.env?.VITE_LOCAL_API_URL || "").replace(/\/+$/, "");

const request = async (method, path, body) => {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || data?.message || `El backend local respondió HTTP ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
};

export const localClient = {
  post: (path, body) => request("POST", path, body),
};