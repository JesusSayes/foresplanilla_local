export const normalizeNumbers = (obj) => {
  if (obj === null || obj === undefined) return obj;

  if (Array.isArray(obj)) {
    return obj.map(normalizeNumbers);
  }

  if (typeof obj === "object") {
    const newObj = {};

    for (const key in obj) {
      const value = obj[key];

      // SOLO Decimal de Prisma
      if (
        value &&
        typeof value === "object" &&
        value.constructor?.name === "Decimal"
      ) {
        newObj[key] = Number(value);
      } else {
        newObj[key] = normalizeNumbers(value);
      }
    }

    return newObj;
  }

  return obj;
};
