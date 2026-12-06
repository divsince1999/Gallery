/* eslint-disable @typescript-eslint/no-require-imports */
// Offline compilation smoke check: isolated copy, synthetic configuration, no .env.
// Font assets are stubbed using Next's own test hook. This is not a deployment test.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
if (fs.existsSync(path.join(root, '.next')) && fs.lstatSync(path.join(root, '.next')).isSymbolicLink()) {
  throw new Error('Refusing build cleanup through a linked .next directory');
}
fs.mkdirSync(path.join(root, '.next'), { recursive: true });
const sandbox = fs.mkdtempSync(path.join(root, '.next', 'reliability-build-'));
const modules = path.join(sandbox, 'node_modules');
try {
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'next.config.ts', 'postcss.config.mjs']) {
    fs.copyFileSync(path.join(root, file), path.join(sandbox, file));
  }
  for (const dir of ['src', 'public']) {
    if (fs.existsSync(path.join(root, dir))) fs.cpSync(path.join(root, dir), path.join(sandbox, dir), {
      recursive: true, filter: (source) => !path.basename(source).startsWith('.env'),
    });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), modules, 'junction');
  const blocker = path.join(sandbox, 'block-network.cjs');
  fs.writeFileSync(blocker, `const deny = () => { throw new Error('OFFLINE_BUILD_NETWORK_DENIED'); };
    require('node:net').Socket.prototype.connect = deny;
    require('node:tls').connect = deny;
    for (const name of ['node:http', 'node:https']) {
      const transport = require(name); transport.request = transport.get = deny;
    }
    globalThis.fetch = deny;
  `);
  const fonts = path.join(sandbox, 'mock-fonts.cjs');
  fs.writeFileSync(fonts, `module.exports = new Proxy({}, { get: () =>
    "@font-face { font-family: 'Offline'; font-style: normal; font-weight: 100 900; src: url(https://offline.invalid/mock.woff2) format('woff2'); }"
  });`);
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'COMSPEC', 'PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, {
    NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NODE_OPTIONS: '--require=' + JSON.stringify(blocker),
    NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fonts,
    DATABASE_URL: 'postgresql://offline:offline@127.0.0.1:9/offline',
    DIRECT_URL: 'postgresql://offline:offline@127.0.0.1:9/offline',
    NEXTAUTH_URL: 'https://offline.invalid', NEXTAUTH_SECRET: 'offline-build-only-not-a-real-secret',
    R2_ACCOUNT_ID: '00000000000000000000000000000000',
    R2_ACCESS_KEY_ID: 'offline-only', R2_SECRET_ACCESS_KEY: 'offline-only',
    R2_BUCKET_NAME: 'offline-private', R2_PUBLIC_BUCKET_NAME: 'offline-public',
  });
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'build', '--webpack'], {
    cwd: sandbox, env, stdio: 'inherit', timeout: 240000,
  });
  if (result.error) console.error(result.error.code);
  process.exitCode = result.status ?? 1;
} finally {
  // Remove the junction itself before recursively deleting the isolated copy.
  if (fs.existsSync(modules)) {
    if (!fs.lstatSync(modules).isSymbolicLink()) throw new Error('Unexpected module path; refusing cleanup');
    fs.unlinkSync(modules);
  }
  const resolved = path.resolve(sandbox);
  if (path.dirname(resolved) !== path.join(root, '.next') || !path.basename(resolved).startsWith('reliability-build-')) {
    throw new Error('Unexpected build path; refusing recursive cleanup');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}
