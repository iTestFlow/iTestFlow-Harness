import {linkSync, mkdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';

/** Publish complete bytes to an absent path without exposing a partial write. */
export function publishExclusive(file, body) {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, body, {flag: 'wx', mode: 0o600, flush: true});
    linkSync(temporary, file);
  } finally {
    try {unlinkSync(temporary);} catch (error) {if (error.code !== 'ENOENT') throw error;}
  }
}
