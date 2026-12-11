// ISO 3166-1 alpha-2 ↔ English name, for countries the regions cover.
// Providers return country names; regions are defined by ISO code.

export const COUNTRY_NAMES: Record<string, string> = {
  PT: 'Portugal', ES: 'Spain', FR: 'France', IT: 'Italy', GB: 'United Kingdom', IE: 'Ireland', NL: 'Netherlands',
  BE: 'Belgium', LU: 'Luxembourg', DE: 'Germany', AT: 'Austria', CH: 'Switzerland', CZ: 'Czechia', PL: 'Poland',
  HU: 'Hungary', SK: 'Slovakia', SI: 'Slovenia', HR: 'Croatia', GR: 'Greece', RO: 'Romania', BG: 'Bulgaria',
  DK: 'Denmark', SE: 'Sweden', NO: 'Norway', FI: 'Finland', IS: 'Iceland', EE: 'Estonia', LV: 'Latvia',
  LT: 'Lithuania', MT: 'Malta', CY: 'Cyprus', TR: 'Türkiye', RS: 'Serbia', BA: 'Bosnia and Herzegovina',
  ME: 'Montenegro', AL: 'Albania', MK: 'North Macedonia',
  US: 'United States', CA: 'Canada', MX: 'Mexico', PA: 'Panama', CR: 'Costa Rica', CU: 'Cuba',
  DO: 'Dominican Republic', PR: 'Puerto Rico', JM: 'Jamaica', BS: 'Bahamas', GT: 'Guatemala',
  AR: 'Argentina', UY: 'Uruguay', PY: 'Paraguay', CL: 'Chile', PE: 'Peru', BO: 'Bolivia', CO: 'Colombia',
  EC: 'Ecuador', VE: 'Venezuela', GY: 'Guyana', SR: 'Suriname', GF: 'French Guiana',
  JP: 'Japan', CN: 'China', KR: 'South Korea', TH: 'Thailand', VN: 'Vietnam', SG: 'Singapore', MY: 'Malaysia',
  ID: 'Indonesia', PH: 'Philippines', IN: 'India', AE: 'United Arab Emirates', QA: 'Qatar', IL: 'Israel',
  JO: 'Jordan', HK: 'Hong Kong', TW: 'Taiwan',
  ZA: 'South Africa', MA: 'Morocco', EG: 'Egypt', AO: 'Angola', CV: 'Cape Verde', SN: 'Senegal', KE: 'Kenya',
  TZ: 'Tanzania', ET: 'Ethiopia', MZ: 'Mozambique', TN: 'Tunisia', NG: 'Nigeria',
  AU: 'Australia', NZ: 'New Zealand', FJ: 'Fiji', PF: 'French Polynesia', NC: 'New Caledonia',
  BR: 'Brazil',
};

const ALIASES: Record<string, string> = {
  'czech republic': 'CZ', turkey: 'TR', 'united states of america': 'US', usa: 'US', uk: 'GB',
  'great britain': 'GB', england: 'GB', scotland: 'GB', holland: 'NL', 'the netherlands': 'NL',
  'cabo verde': 'CV', 'republic of korea': 'KR', korea: 'KR', brasil: 'BR',
};

const BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(COUNTRY_NAMES).map(([iso, name]) => [name.toLowerCase(), iso]),
);

export function countryIso(nameOrIso: string | null | undefined): string | null {
  if (!nameOrIso) return null;
  const s = nameOrIso.trim();
  if (/^[A-Z]{2}$/.test(s) && COUNTRY_NAMES[s]) return s;
  const k = s.toLowerCase();
  return BY_NAME[k] ?? ALIASES[k] ?? null;
}

export function countryName(iso: string | null | undefined): string {
  return (iso && COUNTRY_NAMES[iso]) || iso || '';
}
