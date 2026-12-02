// Runs before `npm run build`, `npm run dist` and `npm run desktop` (npm pre-scripts).
// Installs the npm dependencies (which include the Tauri CLI) when they are missing, and stops early with
// install commands when Bun, Rust or the platform's build tools (MSVC on Windows, the Xcode Command Line Tools on macOS)
// are missing, instead of failing halfway through cargo.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim(); } catch { return null; } };

const mac = process.platform === 'darwin';
if (process.platform !== 'win32' && !mac) {
  console.error('The desktop app builds on Windows and macOS. On this system, run the companion with: node companion/server.mjs');
  process.exit(1);
}

// build.rs copies this Bun into the app, so the version that builds is the version that ships (OMP's SDK runs on it).
// 1.4.4 at least: Bun 1.3.x never sends a byte written to a node:http 'upgrade' socket, so the screen WebSocket hangs.
const bunVersion = run('bun', ['--version']);
const bunInstall = mac ? 'curl -fsSL https://bun.sh/install | bash' : 'powershell -c "irm bun.sh/install.ps1 | iex"';
if (bunVersion === null) {
  problems.push(`Bun is missing. Install it from https://bun.sh or: ${bunInstall}`);
} else if (bunVersion.split('.').map(Number).reduce((a, n) => a * 1000 + (n || 0), 0) < 1004004) {
  problems.push(`Bun ${bunVersion} is too old (the app needs 1.4.4 or newer). Upgrade with: bun upgrade, then delete src-tauri/binaries/ so the new Bun is bundled.`);
}

if (!['@tauri-apps/cli', '@oh-my-pi/pi-coding-agent'].every(p => existsSync(path.join(root, 'node_modules', p, 'package.json')))) {
  console.log('npm dependencies (Tauri CLI, OMP SDK) are missing; running npm ci…');
  // npm ci installs exactly the committed package-lock.json and never rewrites it, so a fresh clone stays clean.
  // npm_execpath is npm's own CLI when this runs as an npm script; calling it through node avoids npm.cmd shell quoting.
  const [cmd, args] = process.env.npm_execpath ? [process.execPath, [process.env.npm_execpath, 'ci']] : ['npm', ['ci']];
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: !process.env.npm_execpath });
  if (result.status !== 0) { console.error('npm ci failed; fix the error above and run the build again.'); process.exit(1); }
}

if (run('cargo', ['--version']) === null) {
  // rustup installs into ~/.cargo/bin, but terminals opened before the install do not have it on PATH yet.
  const installed = existsSync(path.join(os.homedir(), '.cargo', 'bin', mac ? 'cargo' : 'cargo.exe'));
  problems.push(installed
    ? 'Rust is installed but cargo is not on PATH in this terminal. Close it, open a new terminal and run the build again. If it still fails, run: rustup default stable'
    : `Rust is missing. Install it, then open a new terminal: ${mac ? "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh" : 'winget install --id Rustlang.Rustup -e'}`);
}

if (mac) {
  // Rust links with Apple's clang and builds the AppKit/WebKit bindings against the macOS SDK; the bundler's codesign,
  // hdiutil and xattr come with macOS. xcode-select -p fails without asking to install anything when they are missing.
  const developerDir = run('xcode-select', ['-p']);
  if (!developerDir || !existsSync(developerDir)) problems.push('The Xcode Command Line Tools are missing (Rust needs their linker and the macOS SDK). Install them: xcode-select --install');
} else {
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const msvc = existsSync(vswhere) && run(vswhere, ['-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath']);
  if (!msvc) problems.push('The MSVC C++ build tools are missing (Rust needs their linker). Install them: winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"');
}

if (problems.length) {
  console.error(`\nThe desktop app cannot be built yet:\n\n${problems.map(p => `- ${p}`).join('\n')}\n`);
  process.exit(1);
}
