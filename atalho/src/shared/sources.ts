/** Sources whose prices come from a cache of other people's searches, not a search we just ran. */
export const isCachedSource = (provider: string) => provider === 'travelpayouts';

/** A cached source's fare is only shown this long after we fetched it. */
export const CACHED_FARE_HOURS = 48;
