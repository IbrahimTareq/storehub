import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Both src/index.ts and the bundled dist/*.js sit one level below package.json.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const VERSION: string = pkg.version;

/** The shipped templates folder (templates/ next to package.json), from src/ or dist/. */
export const TEMPLATES_DIR: string = fileURLToPath(new URL('../templates', import.meta.url));
