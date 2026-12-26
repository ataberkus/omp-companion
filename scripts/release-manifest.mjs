// Release helpers for .github/workflows/release.yml (they work locally too).
//
//   node scripts/release-manifest.mjs version <x.y.z>
//     writes the release version into src-tauri/tauri.conf.json, package.json and src-tauri/Cargo.toml (the runner's
//     checkout only; nothing is committed back)
//
//   node scripts/release-manifest.mjs manifest <latest.json> <dir> <version> <base url> <notes file>
//     renames the files in <dir> as GitHub names release assets (spaces become dots), then adds every platform it
//     finds there to <latest.json> (created, or started over when it is for another version):
//       *_x64-setup.exe + .sig          windows-x86_64, windows-x86_64-nsis
//       *_aarch64.app.tar.gz + .sig     darwin-aarch64, darwin-aarch64-app
//       *_x64.app.tar.gz + .sig         darwin-x86_64, darwin-x86_64-app
//       omp-update-windows-x86_64.json  windows-x86_64-fast (scripts/pack-update.mjs)
//     the same keys and URLs tauri-action wrote before the jobs ran side by side.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeManifest } from './pack-update.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');


// A promotion cannot run tests against main in place of checking the original build.
// The workflow also compares every asset to that run's checksums before publishing.
export function verifyPromotion(tag, commit, run, release, stable) {
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag) || release.tag_name !== tag || !release.prerelease || release.draft) {
    throw new Error('Select a published beta.');
  }
  if (run.path !== '.github/workflows/release.yml' || !['push', 'workflow_dispatch'].includes(run.event)
    || run.head_branch !== 'main' || run.conclusion !== 'success' || run.head_sha !== commit) {
    throw new Error('This tag does not match a successful Release run on main.');
  }
  if (stable) {
    if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(stable)) throw new Error('Unexpected stable tag.');
    const previous = stable.slice(1).split('.').map(Number);
    const change = tag.slice(1).split('.').map((v, i) => Number(v) - previous[i]).find(Boolean);
    if (!(change > 0)) throw new Error('The beta must be newer than stable.');
  }
}

export function setVersion(version, dir = root) {
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error(`Not a release version: "${version}"`);
  for (const [file, re] of [
    ['src-tauri/tauri.conf.json', /^(\s*"version"\s*:\s*)"[^"]*"/m],
    ['package.json', /^(  "version"\s*:\s*)"[^"]*"/m],
    ['src-tauri/Cargo.toml', /^(version\s*=\s*)"[^"]*"/m],
  ]) {
    const full = path.join(dir, file);
    const text = fs.readFileSync(full, 'utf8');
    if (!re.test(text)) throw new Error(`No version field found in ${file}`);
    fs.writeFileSync(full, text.replace(re, (_, lead) => `${lead}"${version}"`));
  }
}

const PLATFORMS = [
  [/_x64-setup\.exe$/, ['windows-x86_64', 'windows-x86_64-nsis']],
  [/_aarch64\.app\.tar\.gz$/, ['darwin-aarch64', 'darwin-aarch64-app']],
  [/_x64\.app\.tar\.gz$/, ['darwin-x86_64', 'darwin-x86_64-app']],
];

export function buildManifest(latest, dir, version, baseUrl, now = new Date(), notes = '') {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  for (const name of fs.readdirSync(dir)) {
    if (name.includes(' ')) fs.renameSync(path.join(dir, name), path.join(dir, name.replaceAll(' ', '.')));
  }
  const files = fs.readdirSync(dir);
  const out = latest?.version === version ? latest : { version, notes, pub_date: now.toISOString(), platforms: {} };
  out.platforms ??= {};
  for (const [re, keys] of PLATFORMS) {
    const matches = files.filter(f => re.test(f));
    if (matches.length > 1) throw new Error(`More than one file for ${keys[0]}: ${matches.join(', ')}`);
    if (!matches.length) continue;
    const [file] = matches;
    if (!files.includes(`${file}.sig`)) throw new Error(`${file} has no .sig: installed apps would refuse it.`);
    const entry = { signature: fs.readFileSync(path.join(dir, `${file}.sig`), 'utf8').trim(), url: new URL(encodeURIComponent(file), base).href };
    for (const key of keys) out.platforms[key] = { ...entry };
  }
  const fragment = path.join(dir, 'omp-update-windows-x86_64.json');
  if (fs.existsSync(fragment)) mergeManifest(out, JSON.parse(fs.readFileSync(fragment, 'utf8')), base);
  if (!Object.keys(out.platforms).length) throw new Error(`No release files found in ${dir}`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === 'version') {
      setVersion(args[0]);
      console.log(`release-manifest: version ${args[0]}`);
    } else if (cmd === 'promote') {
      const [tag, commit, runFile, releaseFile, stableFile] = args;
      const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
      verifyPromotion(tag, commit, read(runFile), read(releaseFile), read(stableFile)[0]?.tagName);
    } else if (cmd === 'manifest') {
      const [latestFile, dir, version, baseUrl, notesFile] = args;
      if (!latestFile || !dir || !version || !baseUrl || !notesFile) throw new Error('usage: release-manifest.mjs manifest <latest.json> <dir> <version> <base url> <notes file>');
      const latest = fs.existsSync(latestFile) ? JSON.parse(fs.readFileSync(latestFile, 'utf8')) : null;
      const notes = fs.readFileSync(notesFile, 'utf8').trim();
      if (!notes) throw new Error('Release notes are empty.');
      const out = buildManifest(latest, dir, version, baseUrl, new Date(), notes);
      fs.writeFileSync(latestFile, JSON.stringify(out, null, 2));
      console.log(`release-manifest: ${latestFile} lists ${Object.keys(out.platforms).join(', ')} for ${version}`);
    } else throw new Error('usage: release-manifest.mjs version <x.y.z> | manifest <latest.json> <dir> <version> <base url> <notes file>');
  } catch (e) {
    console.error(`release-manifest: ${e.message}`);
    process.exit(1);
  }
}
