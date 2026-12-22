// Builds the app and installer. Rust records source paths for error messages, which would put the
// builder's user name inside the published app, so those paths are replaced with neutral ones.
const { execFileSync } = require('child_process'), path = require('path'), os = require('os'), root = path.join(__dirname, '..');
const cargo = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
const flags = [[os.homedir(), 'home'], [root, 'snowmark'], [cargo, 'cargo']].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
execFileSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'build', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') } });
