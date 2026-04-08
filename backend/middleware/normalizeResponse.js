import { normalizeNumbers } from "../utils/normalizeNumbers.js";

export const normalizeResponse = (req, res, next) => {
  const originalJson = res.json;

  res.json = function (data) {

    // no tocar errores
    if (res.statusCode >= 400) {
      return originalJson.call(this, data);
    }

    const normalized = normalizeNumbers(data);

    return originalJson.call(this, normalized);
  };

  next();
};
