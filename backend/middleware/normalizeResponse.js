import { normalizeNumbers } from "../utils/normalizeNumbers.js";
// import { normalizeDates } from "../utils/normalizeDates.js";

export const normalizeResponse = (req, res, next) => {
  const originalJson = res.json;

  res.json = function (data) {

    if (res.statusCode >= 400) {
      return originalJson.call(this, data);
    }

    let normalized = normalizeNumbers(data);
    // normalized = normalizeDates(normalized);

    return originalJson.call(this, normalized);
  };

  next();
};
