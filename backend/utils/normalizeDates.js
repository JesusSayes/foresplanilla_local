export const normalizeDates = (obj) => {

  if (obj === null || obj === undefined) return obj;

  if (Array.isArray(obj)) {
    return obj.map(normalizeDates);
  }

  if (typeof obj !== "object") {
    return obj;
  }

  if (obj instanceof Date) {
    return isNaN(obj.getTime()) ? null : obj.toISOString();
  }

  const newObj = {};

  for (const key in obj) {

    const value = obj[key];

    if (value === null || value === undefined) {
      newObj[key] = value;
      continue;
    }

    // Date real
    if (value instanceof Date) {
      newObj[key] = isNaN(value.getTime())
        ? null
        : value.toISOString();
      continue;
    }

    // string que ya parece fecha -> no tocar
    if (typeof value === "string") {
      newObj[key] = value;
      continue;
    }

    // objeto anidado
    if (typeof value === "object") {
      newObj[key] = normalizeDates(value);
      continue;
    }

    newObj[key] = value;
  }

  return newObj;
};
