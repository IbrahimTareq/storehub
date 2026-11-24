import { readFileSync } from 'node:fs';

// Both src/index.ts and the bundled dist/*.js sit one level below package.json.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const VERSION: string = pkg.version;
