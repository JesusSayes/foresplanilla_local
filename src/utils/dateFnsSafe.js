import { format } from "date-fns";

export const formatSafe = (date, pattern, options = {}) => {

  if (!date) return "";

  const d = new Date(date);

  if (isNaN(d.getTime())) return "";

  return format(d, pattern, options);
};
