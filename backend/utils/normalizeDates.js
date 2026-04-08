export const normalizeDates = (obj) => {
  if (obj === null || obj === undefined) return obj;

  if (Array.isArray(obj)) {
    return obj.map(normalizeDates);
  }

  if (typeof obj === "object") {
    const newObj = {};

    for (const key in obj) {
      const value = obj[key];

      if (value instanceof Date) {
        newObj[key] = value.toISOString();
      } else if (
        typeof value === "string" &&
        isPossibleDateField(key) &&
        isInvalidDate(value)
      ) {
        newObj[key] = null;
      } else {
        newObj[key] = normalizeDates(value);
      }
    }

    return newObj;
  }

  return obj;
};

const isInvalidDate = (value) => {
  if (!value) return true;

  const date = new Date(value);

  return isNaN(date.getTime());
};

const isPossibleDateField = (key) => {
  return (
    key.includes("date") ||
    key.includes("Date") ||
    key.includes("at") ||
    key.includes("At") ||
    key.includes("time") ||
    key.includes("Time")
  );
};
