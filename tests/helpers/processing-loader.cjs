/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { Prisma } = require("@prisma/client");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "../..");
const forbidden = () => { throw new Error("Unexpected dependency or external operation in offline test"); };

function harness(overrides = {}, env = {}, globals = {}) {
  const logs = [];
  const defaults = { "src/lib/db.ts": { prisma: new Proxy({}, { get: forbidden }) },
    "src/lib/r2.ts": { r2Client: { send: forbidden }, R2_BUCKET_NAME: "offline-private", R2_PUBLIC_BUCKET_NAME: "offline-public" },
    "@aws-sdk/client-s3": Object.fromEntries(["GetObjectCommand", "PutObjectCommand", "DeleteObjectCommand", "HeadObjectCommand"].map((name) =>
      [name, class { constructor(input) { this.input = input; this.kind = name; } }])),
    sharp: forbidden, "next/cache": { revalidatePath() {} },
    "next/server": { NextResponse: Response, after: forbidden } };
  const cache = new Map();
  const mocks = { ...defaults, ...overrides };
  function load(file) {
    if (Object.hasOwn(mocks, file) && mocks[file] !== undefined) return mocks[file];
    if (cache.has(file)) return cache.get(file).exports;
    assert.match(file, /^(src\/lib\/|src\/app\/)/);
    assert.match(file, /\.tsx?$/);
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    const output = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    }, fileName: file }).outputText;
    const evaluated = { exports: {} };
    cache.set(file, evaluated);
    const localRequire = (name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name === "@prisma/client") return { Prisma };
      if (name === "node:crypto") return crypto;
      let resolved;
      if (name.startsWith("@/")) resolved = path.join("src", name.slice(2));
      else if (name.startsWith(".")) resolved = path.join(path.dirname(file), name);
      else return forbidden();
      resolved = resolved.replaceAll("\\", "/");
      return load(resolved + (fs.existsSync(path.join(ROOT, resolved + ".ts")) ? ".ts" : ".tsx"));
    };
    vm.runInNewContext(output, { require: localRequire, module: evaluated, exports: evaluated.exports,
      Buffer, Date, Error, URL, URLSearchParams, AbortSignal, AbortController, Response, Set, Map, Promise, setTimeout, clearTimeout,
      process: { env }, fetch: forbidden,
      console: { info: (...args) => logs.push(args), error: (...args) => logs.push(args) },
      ...globals,
    }, { filename: file });
    return evaluated.exports;
  }
  return { load, logs };
}

module.exports = { harness, forbidden };
