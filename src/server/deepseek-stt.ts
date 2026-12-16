import { DICTATION_SAMPLE_RATE } from "../core/dictation.ts";
import type { DictationSettings } from "../core/settings.ts";
import { customSttKey } from "./custom-stt-key.ts";

type Config = Required<DictationSettings>;
const RESPONSE_LIMIT = 1024 * 1024;
const DEEPSEEK_BASE_URLS = new Set(["https://api.deepseek.com", "https://api.deepseek.com/v1"]);
export const DEEPSEEK_ASR_ENDPOINT = "https://api.deepseek.com/v1/tools/asr";

const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const failure = (message: string, status = 400) => response({ message }, status);

/** DeepSeek's native ASR endpoint is not OpenAI-compatible. Recognizing its
 * Base URL lets the Custom dictation engine use it without a new engine. */
export function isDeepSeekCustomBaseUrl(baseUrl: string): boolean {
	return DEEPSEEK_BASE_URLS.has(baseUrl);
}

function wav(pcm: Uint8Array<ArrayBuffer>): Blob {
	const header = new ArrayBuffer(44);
	const view = new DataView(header);
	const ascii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	ascii(0, "RIFF"); view.setUint32(4, 36 + pcm.byteLength, true); ascii(8, "WAVE");
	ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
	view.setUint16(22, 1, true); view.setUint32(24, DICTATION_SAMPLE_RATE, true);
	view.setUint32(28, DICTATION_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
	ascii(36, "data"); view.setUint32(40, pcm.byteLength, true);
	return new Blob([header, pcm], { type: "audio/wav" });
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

/** Handle a DeepSeek request entirely inside the Custom dictation branch.
 * DeepSeek accepts only the multipart `file` field on its native ASR path. */
export async function deepSeekCustomTranscription(input: {
	pcm: Uint8Array<ArrayBuffer>;
	config: Config;
	signal: AbortSignal;
	requestSignal: AbortSignal;
	fetchFn: typeof fetch;
}): Promise<Response> {
	const { pcm, config, signal, requestSignal, fetchFn } = input;
	const key = customSttKey(config.customBaseUrl);
	if (!key?.trim()) return failure("DeepSeek dictation needs an API key in Settings.", 503);
	try {
		signal.throwIfAborted();
		const form = new FormData();
		form.append("file", wav(pcm), "dictation.wav");
		const upstream = await fetchFn(DEEPSEEK_ASR_ENDPOINT, {
			method: "POST", redirect: "error", cache: "no-store", signal,
			headers: { Authorization: `Bearer ${key.trim()}` },
			body: form,
		});
		if (!upstream.ok) {
			void upstream.body?.cancel().catch(() => undefined);
			return failure(`DeepSeek transcription failed (${upstream.status}).`, 502);
		}
		const result = JSON.parse(await readText(upstream, RESPONSE_LIMIT, signal)) as { text?: unknown } | null;
		if (!result || typeof result.text !== "string") return failure("DeepSeek returned an invalid transcription.", 502);
		return response({ text: result.text });
	} catch {
		if (requestSignal.aborted) return failure("Dictation cancelled.", 499);
		if (signal.aborted) return failure("Transcription timed out.", 504);
		return failure("Transcription could not be completed. Check your dictation provider settings and try again.", 502);
	}
}
