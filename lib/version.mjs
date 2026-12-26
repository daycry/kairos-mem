import { readFileSync } from 'node:fs';
import { CONTRACT } from './errors.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export { CONTRACT };
