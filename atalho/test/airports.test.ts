import { describe, expect, it } from 'vitest';
import { matchAirports } from '../src/web/AirportPicker';

const airports = [
  { code: 'GRU', city: 'São Paulo–Guarulhos', tier: 'hub' as const },
  { code: 'REC', city: 'Recife', tier: 'regional' as const },
  { code: 'FLN', city: 'Florianópolis', tier: 'regional' as const },
];

describe('airport search', () => {
  it('matches city names without accents, and codes from the start', () => {
    expect(matchAirports(airports, 'sao').map((a) => a.code)).toEqual(['GRU']);
    expect(matchAirports(airports, 'florianopolis').map((a) => a.code)).toEqual(['FLN']);
    expect(matchAirports(airports, 're').map((a) => a.code)).toEqual(['REC']);
    expect(matchAirports(airports, '  ')).toHaveLength(3);
    expect(matchAirports(airports, 'xyz')).toEqual([]);
  });
});

describe('airport search order', () => {
  it('puts names that start with the text first', () => {
    const list = ['Cabo Frio', 'Rio–Santos Dumont'].map((city, i) => ({ code: ['CFB', 'SDU'][i], city, tier: 'other' as const }));
    expect(matchAirports(list, 'rio').map((a) => a.code)).toEqual(['SDU', 'CFB']);
  });
});
