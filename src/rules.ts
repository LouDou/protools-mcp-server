import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config.js';

/**
 * Recognising an instrument from a track or file name, and what the user's
 * rules say such a track gets.
 */

export interface InstrumentRule {
  name: string;
  keywords?: string[];
  folder?: string;
  color?: string;
  height?: string;
  output_bus?: string;
}

const BUILT_IN: InstrumentRule[] = Object.entries({
  Kick: ['kick', 'kik', 'bd', 'bass drum'],
  Snare: ['snare', 'snr', 'sd'],
  'Hi-Hat': ['hihat', 'hi hat', 'hat', 'hh'],
  Toms: ['tom', 'floor tom', 'rack tom'],
  Overheads: ['overhead', 'oh', 'cymbal', 'crash', 'ride'],
  'Drum Room': ['room', 'drum room'],
  Percussion: ['perc', 'percussion', 'shaker', 'tambourine', 'tamb', 'conga', 'bongo', 'clap', 'cowbell'],
  Drums: ['drum', 'kit', 'loop', 'break'],
  Bass: ['bass', '808', 'sub bass'],
  'Acoustic Guitar': ['acoustic', 'acgtr', 'acoustic guitar', 'ac gtr'],
  Guitar: ['guitar', 'gtr', 'egtr', 'electric guitar', 'lead guitar'],
  Piano: ['piano', 'pno'],
  Keys: ['keys', 'rhodes', 'wurli', 'wurlitzer', 'organ', 'clav', 'keyboard'],
  Synth: ['synth', 'pad', 'arp', 'pluck'],
  Strings: ['strings', 'violin', 'viola', 'cello', 'contrabass', 'harp'],
  Brass: ['brass', 'trumpet', 'trombone', 'horn', 'tuba'],
  Woodwind: ['woodwind', 'flute', 'clarinet', 'oboe', 'bassoon', 'sax', 'saxophone'],
  'Backing Vocal': ['bv', 'bvs', 'bgv', 'bgvs', 'backing vox', 'backing vocal', 'backing', 'harmony', 'choir', 'ooh', 'aah'],
  'Lead Vocal': ['lead vox', 'lead vocal', 'ld vox', 'vox', 'vocal', 'voc'],
  FX: ['fx', 'sfx', 'riser', 'impact', 'sweep', 'noise'],
}).map(([name, keywords]) => ({ name, keywords }));

export const defaultRulesPath = () => path.join(getConfigDir(), 'rules.json');

/** The user's rules, or none if the default file does not exist. Throws if a file is malformed. */
export function loadRules(file?: string): InstrumentRule[] {
  const source = file ?? defaultRulesPath();
  if (path.extname(source).toLowerCase() !== '.json') throw new Error('The rules file must be a .json file.');
  if (!fs.existsSync(source)) {
    if (file) throw new Error(`No rules file at ${file}.`);
    return [];
  }
  let rules: any;
  try {
    rules = JSON.parse(fs.readFileSync(source, 'utf8'))?.instruments;
  } catch {
    // The parser's message quotes the file, which may not be a rules file at all.
    throw new Error(`${source} could not be read as JSON.`);
  }
  if (!Array.isArray(rules) || rules.some((r) => typeof r?.name !== 'string' || !r.name)) {
    throw new Error(`${source} must hold { "instruments": [{ "name": "...", "keywords": [...] }] }.`);
  }
  return rules;
}

function words(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .flatMap((w) => (/^\d+$/.test(w) ? [w] : w.split(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/)))
    .filter(Boolean);
}

/** How well a keyword fits: whole words beat run-together ones, longer beats shorter; 0 is no match. */
function fit(nameWords: string[], keyword: string): number {
  const wanted = words(keyword);
  if (wanted.length === 0) return 0;
  const letters = wanted.join('').length;
  const same = (a: string, b: string) => a === b || a === `${b}s`;
  for (let i = 0; i + wanted.length <= nameWords.length; i++) {
    if (wanted.every((w, j) => same(nameWords[i + j], w))) return 100 + letters;
  }
  // "LEADVOX", "SNRTOP": a word that starts or ends with the keyword.
  const joined = wanted.join('');
  if (joined.length >= 3 && nameWords.some((w) => w.startsWith(joined) || w.endsWith(joined))) return letters;
  return 0;
}

function bestMatch(rules: InstrumentRule[], nameWords: string[]): InstrumentRule | null {
  let best: InstrumentRule | null = null;
  let score = 0;
  for (const rule of rules) {
    for (const keyword of [rule.name, ...(rule.keywords ?? [])]) {
      const s = fit(nameWords, keyword);
      if (s > score) {
        score = s;
        best = rule;
      }
    }
  }
  return best;
}

/**
 * The rule for a name: the user's own first, then the built-in list. A built-in
 * instrument takes on the settings of a user rule with the same name.
 */
export function matchRule(name: string, userRules: InstrumentRule[]): InstrumentRule | null {
  const nameWords = words(name);
  const own = bestMatch(userRules, nameWords);
  if (own) return own;
  const known = bestMatch(BUILT_IN, nameWords);
  return known && (userRules.find((r) => r.name.toLowerCase() === known.name.toLowerCase()) ?? known);
}
