// Public holidays from Nager.Date (https://date.nager.at), free and keyless.
// Results are cached per year and country. Failures are not cached, so they retry later.
import { config } from '../config.js';

const cache = new Map();

async function loadYear(year, country) {
  const key = `${year}-${country}`;
  if (cache.has(key)) return cache.get(key);
  const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/${country}`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Nager.Date responded ${res.status}`);
  const list = (await res.json()).map(h => ({ date: h.date, name: h.localName || h.name }));
  cache.set(key, list);
  return list;
}

export async function upcomingHolidays(fromYMD, toYMD) {
  const country = config.holidayCountry;
  if (!country) return [];
  try {
    const years = [...new Set([fromYMD.slice(0, 4), toYMD.slice(0, 4)])];
    const lists = await Promise.all(years.map(y => loadYear(y, country)));
    return lists.flat()
      .filter(h => h.date >= fromYMD && h.date <= toYMD)
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch (err) {
    console.warn('[holidays] unavailable:', err.message);
    return [];
  }
}
