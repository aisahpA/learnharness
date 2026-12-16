import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { DictationSettings } from "../src/core/settings.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-qwen-audio-custom-stt-"));
const authFile = path.join(tmp, "auth.json");
process.env.LH_AUTH_FILE = authFile;
process.env.LH_DATA_DIR = path.join(tmp, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(authFile, "{}");
const { batchTranscriptionPost } = await import("../src/server/batch-stt.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { writeCustomSttAuth } = await import("../src/store/auth.ts");

const model = "qwen-audio-3.0-asr-flash";
const baseUrls = [
	"https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
	"https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
] as const;
const defaults: Required<DictationSettings> = {
	engine: "custom", language: "en", customBaseUrl: baseUrls[0], customModel: model, groqModel: "whisper-large-v3-turbo",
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

test("千问两个 Base URL 都改写到原生接口并发送 base64 WAV", async () => {
	const endpoints = [
		"https://token-plan.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
		"https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
	];
	for (const [index, baseUrl] of baseUrls.entries()) {
		const config = { ...defaults, customBaseUrl: baseUrl };
		writeSettings({ version: 1, dictation: config });
		writeCustomSttAuth({ baseUrl, key: "qwen-secret" });
		let calls = 0;
		const result = await batchTranscriptionPost(recording(config), "custom", {
			fetchFn: async (url, init) => {
				calls++;
				assert.equal(String(url), endpoints[index]);
				assert.equal(init?.method, "POST");
				assert.equal(init?.redirect, "error");
				assert.equal(init?.cache, "no-store");
				const headers = new Headers(init?.headers);
				assert.equal(headers.get("authorization"), "Bearer qwen-secret");
				assert.equal(headers.get("content-type"), "application/json");
				assert.equal(headers.get("x-dashscope-sse"), "disable");
				const body = JSON.parse(String(init?.body)) as {
					model: string;
					input: { messages: { role: string; content: { type: string; input_audio: { data: string } }[] }[] };
					parameters: { format: string; sample_rate: string };
				};
				assert.equal(body.model, model);
				const message = body.input.messages[0];
				assert.ok(message);
				assert.equal(message.role, "user");
				const content = message.content[0];
				assert.ok(content);
				assert.equal(content.type, "input_audio");
				assert.match(content.input_audio.data, /^data:audio\/wav;base64,/);
				const encoded = content.input_audio.data.split(",")[1];
				assert.ok(encoded);
				const wav = Buffer.from(encoded, "base64");
				assert.equal(wav.toString("ascii", 0, 4), "RIFF");
				assert.equal(wav.readUInt16LE(22), 1);
				assert.equal(wav.readUInt32LE(24), 16000);
				assert.equal(wav.readUInt32LE(40), pcm.length);
				assert.deepEqual(wav.subarray(44), Buffer.from(pcm));
				assert.deepEqual(body.parameters, { format: "wav", sample_rate: "16000" });
				return Response.json({ text: "你好", output: { text: "你好" }, request_id: "req" });
			},
			local: never,
		});
		assert.equal(calls, 1);
		assert.equal(result.status, 200);
		assert.equal(result.headers.get("cache-control"), "no-store");
		assert.deepEqual(await result.json(), { text: "你好" });
	}
});

test("千问响应也可以从 output.text 取文本", async () => {
	writeCustomSttAuth({ baseUrl: defaults.customBaseUrl, key: "qwen-secret" });
	const result = await batchTranscriptionPost(recording(), "custom", {
		fetchFn: async () => Response.json({ output: { text: "你好" } }),
		local: never,
	});
	assert.equal(result.status, 200);
	assert.deepEqual(await result.json(), { text: "你好" });
});

test("千问自定义地址缺少密钥时返回 503", async () => {
	const result = await batchTranscriptionPost(recording(), "custom", { fetchFn: never, local: never });
	assert.equal(result.status, 503);
	assert.match((await result.json()).message, /Qwen dictation needs an API key/);
});

test("千问上游失败时不暴露响应正文", async () => {
	writeCustomSttAuth({ baseUrl: defaults.customBaseUrl, key: "qwen-secret" });
	for (const status of [400, 429]) {
		const result = await batchTranscriptionPost(recording(), "custom", {
			fetchFn: async () => new Response("private upstream detail", { status }),
			local: never,
		});
		assert.equal(result.status, 502);
		const { message } = await result.json();
		assert.equal(message, `Qwen transcription failed (${status}).`);
		assert.doesNotMatch(message, /private/);
	}
});

test("千问响应缺少文本字段时返回 502", async () => {
	writeCustomSttAuth({ baseUrl: defaults.customBaseUrl, key: "qwen-secret" });
	const result = await batchTranscriptionPost(recording(), "custom", {
		fetchFn: async () => Response.json({ output: {} }),
		local: never,
	});
	assert.equal(result.status, 502);
	assert.equal((await result.json()).message, "Qwen returned an invalid transcription.");
});
