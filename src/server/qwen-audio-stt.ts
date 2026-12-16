import { DICTATION_SAMPLE_RATE } from "../core/dictation.ts";
import type { DictationSettings } from "../core/settings.ts";
import { customSttKey } from "./custom-stt-key.ts";

type Config = Required<DictationSettings>;
const RESPONSE_LIMIT = 1024 * 1024;
const QWEN_AUDIO_ENDPOINTS = new Map([
	["https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1", "https://token-plan.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation"],
	["https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", "https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"],
]);

const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const failure = (message: string, status = 400) => response({ message }, status);

/** qwen-audio-3.0-asr-flash 只提供原生 DashScope 接口；识别这两个 Token Plan
 * Base URL，让 Custom 引擎在不新增引擎的情况下使用它。 */
export function isQwenAudioCustomBaseUrl(baseUrl: string): boolean {
	return QWEN_AUDIO_ENDPOINTS.has(baseUrl);
}

function wav(pcm: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(44 + pcm.byteLength);
	const view = new DataView(bytes.buffer);
	const ascii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF"); view.setUint32(4, 36 + pcm.byteLength, true); ascii(8, "WAVE");
	ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
	view.setUint16(22, 1, true); view.setUint32(24, DICTATION_SAMPLE_RATE, true);
	view.setUint32(28, DICTATION_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
	ascii(36, "data"); view.setUint32(40, pcm.byteLength, true);
	bytes.set(pcm, 44);
	return bytes;
}

class BodyLimitError extends Error {}

async function readText(upstream: Response, limit: number, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	if (Number(upstream.headers.get("content-length")) > limit) {
		void upstream.body?.cancel().catch(() => undefined);
		throw new BodyLimitError();
	}
	if (!upstream.body) return "";
	const reader = upstream.body.getReader();
	const cancel = () => { void reader.cancel().catch(() => undefined); };
	signal.addEventListener("abort", cancel, { once: true });
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			total += value.byteLength;
			if (total > limit) throw new BodyLimitError();
			chunks.push(value);
		}
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return new TextDecoder().decode(bytes);
}

/** 在 Custom 分支内完成 Qwen-Audio 请求。Token Plan 的 compatible-mode
 * Base URL 需要改写到同源的原生 multimodal-generation 接口。 */
export async function qwenAudioCustomTranscription(input: {
	pcm: Uint8Array<ArrayBuffer>;
	config: Config;
	signal: AbortSignal;
	requestSignal: AbortSignal;
	fetchFn: typeof fetch;
}): Promise<Response> {
	const { pcm, config, signal, requestSignal, fetchFn } = input;
	const endpoint = QWEN_AUDIO_ENDPOINTS.get(config.customBaseUrl);
	if (!endpoint) return failure("Transcription could not be completed. Check your dictation provider settings and try again.", 502);
	const key = customSttKey(config.customBaseUrl);
	if (!key?.trim()) return failure("Qwen dictation needs an API key in Settings.", 503);
	try {
		signal.throwIfAborted();
		const audio = `data:audio/wav;base64,${Buffer.from(wav(pcm)).toString("base64")}`;
		const upstream = await fetchFn(endpoint, {
			method: "POST", redirect: "error", cache: "no-store", signal,
			headers: {
				Authorization: `Bearer ${key.trim()}`,
				"Content-Type": "application/json",
				"X-DashScope-SSE": "disable",
			},
			body: JSON.stringify({
				model: config.customModel,
				input: { messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: audio } }] }] },
				parameters: { format: "wav", sample_rate: "16000" },
			}),
		});
		if (!upstream.ok) {
			void upstream.body?.cancel().catch(() => undefined);
			return failure(`Qwen transcription failed (${upstream.status}).`, 502);
		}
		const result = JSON.parse(await readText(upstream, RESPONSE_LIMIT, signal)) as { text?: unknown; output?: { text?: unknown } | null } | null;
		const text = typeof result?.text === "string"
			? result.text
			: typeof result?.output?.text === "string" ? result.output.text : undefined;
		if (typeof text !== "string") return failure("Qwen returned an invalid transcription.", 502);
		return response({ text });
	} catch {
		if (requestSignal.aborted) return failure("Dictation cancelled.", 499);
		if (signal.aborted) return failure("Transcription timed out.", 504);
		return failure("Transcription could not be completed. Check your dictation provider settings and try again.", 502);
	}
}
