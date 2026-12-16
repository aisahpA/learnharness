#!/usr/bin/env node
// Local-only Intel (macOS x64) desktop build.
//
// WHY a script instead of a one-line npm script: the architecture guard has
// to run BEFORE the cleanup of dist/ and .next/standalone — a refusal must
// not already have destroyed a previous good build.
//
// It does NOT restate the build steps: `npm run build:desktop` is the same
// sequence `desktop:dist` runs (build, provider smoke, standalone payload,
// server smoke). Upstream keeps adding to that sequence; sharing the one
// script means this build follows those changes instead of silently
// packaging a stale copy of them. Only packaging differs here: x64 instead
// of arm64, and ad-hoc signed (no Developer ID certificate, no notarization).
// Ad-hoc signing is what lets macOS TCC show the microphone permission prompt
// for a locally built app; an unsigned build receives silent audio instead.
//
// Usage: npm run desktop:dist:x64
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const APP = path.join(ROOT, "dist", "mac", "LearnHarness.app");

/** Run one step from the repo root; abort the whole build on a nonzero exit. */
function step(command) {
	console.log(`[desktop:dist:x64] ${command}`);
	const result = spawnSync(command, { cwd: ROOT, stdio: "inherit", shell: true });
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status ?? 1);
}

// 1) Refuse a host/target architecture mismatch before touching any output.
step("node scripts/before-pack.cjs x64");

// 2) The shared desktop build: cleanup, Next build, standalone payload and
//    both smoke runs. Identical to the first half of `desktop:dist`.
step("npm run build:desktop");

// 3) Package: unpacked .app only (dir target), ad-hoc signed, never published.
//    Identity and hardenedRuntime live in electron-builder.mac-x64.yml.
step(
	[
		"CSC_IDENTITY_AUTO_DISCOVERY=false electron-builder",
		"--config electron-builder.mac-x64.yml --mac --x64",
		"--config.mac.notarize=false",
		"--publish never",
	].join(" "),
);

// 4) Clear the quarantine xattr when this copy is launched; ad-hoc signing is
//    not notarization, so a copied app can still carry the download marker.
if (existsSync(APP)) step(`xattr -cr "${APP}"`);

console.log("[desktop:dist:x64] done — app:", APP);
