#!/usr/bin/env node
// Remove the previous packaging artifacts before a fresh desktop build.
//
// WHY a script instead of `rm -rf` in package.json: `force` ignores "missing",
// not "could not delete". A `.DS_Store` the Finder just wrote into dist/ (or a
// file another process still holds) makes `rm -rf` fail with ENOTEMPTY and
// aborts the packaging; Node's rmSync can retry, a shell cannot.
//
// Shared by `build:desktop`, which both `desktop:dist` (arm64 release path)
// and `desktop:dist:x64` (local Intel build) run, so the cleanup rules live
// in exactly one place.
import { rmSync } from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };

for (const target of [path.join(ROOT, "dist"), path.join(ROOT, ".next", "standalone")]) {
	console.log(`[clean-dist] ${path.relative(ROOT, target)}`);
	rmSync(target, OPTIONS);
}