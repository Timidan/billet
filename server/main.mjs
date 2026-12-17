import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isMain(url) {
  return process.argv[1] && process.argv[1] !== '-' && pathToFileURL(realpathSync(process.argv[1])).href === url;
}
