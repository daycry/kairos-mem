// In-process fallback for environments which deny node --test spawn.
import { suite } from './suite.mjs';

for (const file of suite) await import('../' + file);
