import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

const text = bytes => bytes.toString('utf8').replace(/\0[\s\S]*$/, '');
/** Read package.json in memory. Optionally collect regular skills and selected starter entries in the same pass. */
export function archiveManifest(path, skillNames, starter) {
  let manifest;
  const tar = gunzipSync(readFileSync(path), {maxOutputLength: 256 * 1024 * 1024});
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = text(header.subarray(0, 100)), prefix = text(header.subarray(345, 500));
    const size = Number.parseInt(text(header.subarray(124, 136)).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0) break;
    const entry = prefix ? `${prefix}/${name}` : name;
    if (entry === 'package/package.json') {
      manifest = JSON.parse(tar.subarray(offset + 512, offset + 512 + size).toString('utf8'));
      if (!skillNames && !starter) return manifest;
    }
    if (!header[156] || header[156] === 0x30) { // tar regular file (NUL or '0')
      const skill = /^package\/\.agents\/skills\/([a-z][a-z0-9-]*)\/SKILL\.md$/.exec(entry);
      if (skill) skillNames?.add(skill[1]);
      if (starter && entry.startsWith('package/examples/')) starter(entry.slice(17), tar.subarray(offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (manifest) return manifest;
  throw new Error('Not an npm package archive containing package/package.json.');
}
export const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
/** The integrity value npm records in a lockfile for a tarball. */
export const integrity = path => `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}`;
