import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { DictationSettings } from "../src/core/settings.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-deepseek-custom-stt-"));
const authFile = path.join(tmp, "auth.json");
process.env.LH_AUTH_FILE = authFile;
process.env.LH_DATA_DIR = path.join(tmp, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(authFile, "{}");
const { batchTranscriptionPost } = await import("../src/server/batch-stt.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { writeCustomSttAuth } = await import("../src/store/auth.ts");

const base = "https://api.deepseek.com/v1";
const defaults: Required<DictationSettings> = {
	engine: "custom", language: "en", customBaseUrl: base, customModel: "deepseek-asr", groqModel: "whisper-large-v3-turbo",
};
const pcm = new Uint8Array([0, 0, 1, 128, 255, 127]);
const never = async () => { assert.fail("unexpected transcription"); };

beforeEach(() => {
	fs.writeFileSync(authFile, "{}");
	writeCustomSttAuth(undefined);
	writeSettings({ version: 1, dictation: defaults });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function recording(config: Required<DictationSettings> = defaults) {
	return new Request(`http://localhost/api/stt/transcribe/${config.engine}`, {
		method: "POST", body: pcm,
		headers: { "content-type": "application/octet-stream", "x-dictation-config": encodeURIComponent(JSON.stringify(config)) },
	});
}

test("DeepSeek Base URL uses the native ASR endpoint with a file-only form", async () => {
	writeCustomSttAuth({ baseUrl: base, key: "deepseek-secret" });
	let calls = 0;
	const result = await batchTranscriptionPost(recording(), "custom", {
		fetchFn: async (url, init) => {
			calls++;
			assert.equal(String(url), "https://api.deepseek.com/v1/tools/asr");
			assert.equal(init?.method, "POST");
			assert.equal(init?.redirect, "error");
			assert.equal(init?.cache, "no-store");
			assert.equal(new Headers(init?.headers).get("authorization"), "Bearer deepseek-secret");
			const form = init?.body as FormData;
			assert.deepEqual([...form.keys()], ["file"]);
			const file = form.get("file") as File;
			assert.equal(file.type, "audio/wav");
			const wav = Buffer.from(await file.arrayBuffer());
			assert.equal(wav.toString("ascii", 0, 4), "RIFF");
			assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
			assert.equal(wav.readUInt16LE(22), 1);
			assert.equal(wav.readUInt32LE(24), 16000);
			assert.equal(wav.readUInt32LE(40), pcm.length);
			assert.deepEqual(wav.subarray(44), Buffer.from(pcm));
			return Response.json({ request_id: "req", text: "你好", duration_ms: 12 });
		},
		local: never,
	});
	assert.equal(calls, 1);
	assert.equal(result.status, 200);
	assert.equal(result.headers.get("cache-control"), "no-store");
	assert.deepEqual(await result.json(), { text: "你好" });
});

test("DeepSeek origin without /v1 is also recognized", async () => {
	const config = { ...defaults, customBaseUrl: "https://api.deepseek.com" };
	writeSettings({ version: 1, dictation: config });
	writeCustomSttAuth({ baseUrl: config.customBaseUrl, key: "deepseek-secret" });
	const result = await batchTranscriptionPost(recording(config), "custom", {
		fetchFn: async (url) => {
			assert.equal(String(url), "https://api.deepseek.com/v1/tools/asr");
			return Response.json({ text: "ok" });
		},
		local: never,
	});
	assert.deepEqual(await result.json(), { text: "ok" });
});

test("DeepSeek custom endpoint fails closed without a saved key", async () => {
	const result = await batchTranscriptionPost(recording(), "custom", { fetchFn: never, local: never });
	assert.equal(result.status, 503);
	assert.match((await result.json()).message, /DeepSeek dictation needs an API key/);
});

test("DeepSeek upstream failures do not expose the response body", async () => {
	writeCustomSttAuth({ baseUrl: base, key: "deepseek-secret" });
	for (const status of [400, 413, 429]) {
		const result = await batchTranscriptionPost(recording(), "custom", {
			fetchFn: async () => new Response("private upstream detail", { status }),
			local: never,
		});
		assert.equal(result.status, 502);
		const { message } = await result.json();
		assert.equal(message, `DeepSeek transcription failed (${status}).`);
		assert.doesNotMatch(message, /private/);
	}
});
