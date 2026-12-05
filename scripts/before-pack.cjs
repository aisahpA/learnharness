// electron-builder beforePack hook — macOS native-arch guard.
//
// WHY: a cross-arch Electron shell cannot repair the native modules already
// traced into .next/standalone (sharp / @napi-rs/canvas / @resvg/resvg-js /
// @next/swc all ship per-arch binaries, and `npm ci` only installs the host
// architecture). Packaging an x64 shell around an arm64 server payload — or
// the reverse — produces an app that installs but crashes the backend on
// first launch. Fail loudly before any artifact exists instead.
//
// Also callable on its own, so the local Intel build can assert BEFORE it
// deletes dist/ and .next/standalone:
//   node scripts/before-pack.cjs x64
const { execFileSync } = require("node:child_process");

function assertNativeMac(targetArch) {
	if (process.platform !== "darwin" || !["x64", "arm64"].includes(targetArch)) {
		throw new Error(`Native macOS packaging requires a macOS host and an x64 or arm64 target (got ${process.platform}/${targetArch}).`);
	}
	// Why not process.arch alone: it reports arm64 when this Node itself runs
	// under Rosetta, which is exactly the mismatch we must catch. hw.optional
	// .arm64 describes the real CPU; Intel macOS may omit it, so -i permits
	// the absent key and we read that absence as x64.
	const hostArch =
		execFileSync("/usr/sbin/sysctl", ["-in", "hw.optional.arm64"], { encoding: "utf8" }).trim() === "1" ? "arm64" : "x64";
	if (process.arch !== targetArch || hostArch !== targetArch) {
		throw new Error(
			`Refusing cross-architecture macOS packaging: target=${targetArch}, Node=${process.arch}, host=${hostArch}. ` +
				"Install dependencies and build the standalone server natively on the target architecture.",
		);
	}
}

module.exports = function beforePack(context) {
	if (context.electronPlatformName !== "darwin") return;
	assertNativeMac(require("builder-util").Arch[context.arch]);
};

if (require.main === module) {
	assertNativeMac(process.argv[2]);
}
