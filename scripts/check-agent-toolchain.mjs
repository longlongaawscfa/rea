import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

export async function checkAgentToolchain(root = repositoryRoot) {
  const errors = [];
  const [nodePin, manifestText, lockText, guidance] = await Promise.all([
    readFile(path.join(root, ".nvmrc"), "utf8"),
    readFile(path.join(root, "package.json"), "utf8"),
    readFile(path.join(root, "package-lock.json"), "utf8"),
    readFile(path.join(root, "AGENTS.md"), "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const lock = JSON.parse(lockText);
  const pinnedNode = nodePin.trim();

  if (!versionPattern.test(pinnedNode)) errors.push(".nvmrc must contain one exact Node.js version.");
  const manager = /^(npm)@(.+)$/u.exec(manifest.packageManager ?? "");
  if (!manager || !versionPattern.test(manager[2])) {
    errors.push("package.json packageManager must pin npm to an exact version.");
  }
  if (lock.name !== manifest.name || lock.version !== manifest.version) {
    errors.push("package-lock.json root identity must match package.json.");
  }
  if (lock.packages?.[""]?.name !== manifest.name || lock.packages?.[""]?.version !== manifest.version) {
    errors.push("package-lock.json root package entry must match package.json.");
  }
  if (!Number.isInteger(lock.lockfileVersion) || lock.lockfileVersion < 1) {
    errors.push("package-lock.json must declare a positive lockfileVersion.");
  }
  const scripts = new Set(Object.keys(manifest.scripts ?? {}));
  for (const match of guidance.matchAll(/\bnpm\s+run\s+([A-Za-z0-9:_-]+)/gu)) {
    if (!scripts.has(match[1])) errors.push(`AGENTS.md references missing npm script: ${match[1]}`);
  }
  if (errors.length) throw new Error(errors.join("\n"));
  return { node: pinnedNode, packageManager: manifest.packageManager, lockfileVersion: lock.lockfileVersion };
}

async function selfTest() {
  const root = await mkdtemp(path.join(os.tmpdir(), "rea-agent-toolchain-"));
  try {
    const valid = {
      node: "24.22.1\n",
      manifest: { name: "fixture", version: "1.2.3", packageManager: "npm@11.16.0", scripts: { "check:pr": "echo ok" } },
      lock: { name: "fixture", version: "1.2.3", lockfileVersion: 3, packages: { "": { name: "fixture", version: "1.2.3" } } },
      agents: "Run npm run check:pr.\n",
    };
    const writeFixture = async (fixture) => {
      await Promise.all([
        writeFile(path.join(root, ".nvmrc"), fixture.node),
        writeFile(path.join(root, "package.json"), `${JSON.stringify(fixture.manifest)}\n`),
        writeFile(path.join(root, "package-lock.json"), `${JSON.stringify(fixture.lock)}\n`),
        writeFile(path.join(root, "AGENTS.md"), fixture.agents),
      ]);
    };
    await writeFixture(valid);
    assert.deepEqual(await checkAgentToolchain(root), { node: "24.22.1", packageManager: "npm@11.16.0", lockfileVersion: 3 });

    for (const [name, mutate, expected] of [
      ["node pin syntax", (f) => { f.node = "stable\n"; }, ".nvmrc"],
      ["npm pin syntax", (f) => { f.manifest.packageManager = "npm@latest"; }, "packageManager"],
      ["lock identity", (f) => { f.lock.packages[""].version = "9.9.9"; }, "root package entry"],
      ["referenced script", (f) => { f.agents = "Run npm run missing:task.\n"; }, "missing npm script"],
    ]) {
      const fixture = structuredClone(valid);
      mutate(fixture);
      await writeFixture(fixture);
      await assert.rejects(() => checkAgentToolchain(root), new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")), name);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--self-test")) {
    await selfTest();
    console.log("Agent toolchain self-test passed (1 valid fixture, 4 rejected mutations).");
  } else {
    console.log(JSON.stringify(await checkAgentToolchain()));
  }
}
