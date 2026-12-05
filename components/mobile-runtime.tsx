"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { MobileAccessStatus } from "@/lib/mobile-access";

const QUERY = "(max-width: 767px), (pointer: coarse) and (max-width: 1023px)";
const subscribe = (callback: () => void) => {
	if (typeof window.matchMedia !== "function") return () => {};
	const query = window.matchMedia(QUERY);
	query.addEventListener("change", callback);
	return () => query.removeEventListener("change", callback);
};
const snapshot = () => !window.lh?.platform && typeof window.matchMedia === "function" && window.matchMedia(QUERY).matches;
const serverSnapshot = () => false;
export function useMobileLayout() { return useSyncExternalStore(subscribe, snapshot, serverSnapshot); }

export async function mobileStatus(): Promise<MobileAccessStatus> {
	if (window.lh?.mobile) return window.lh.mobile.status();
	const response = await fetch("/api/mobile-access", { cache: "no-store" });
	if (!response.ok) throw new Error("Mobile Access status is unavailable.");
	return response.json();
}
export async function mobileCommand(op: string, fields: Record<string, unknown> = {}): Promise<MobileAccessStatus> {
	const bridge = window.lh?.mobile;
	if (bridge) {
		if (op === "refresh") return bridge.refresh();
		if (op === "enable") return bridge.enable(fields.enabled === true);
		if (op === "preview") return bridge.preview(String(fields.size));
	}
	const response = await fetch("/api/mobile-access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op, ...fields }) });
	const reply = await response.json();
	if (!response.ok) throw new Error(reply.error || "Mobile Access could not be changed.");
	return reply;
}
/** Settings announces each Mobile Access status change so the home link stays current. */
export const MOBILE_STATUS_EVENT = "lh:mobile-access-status";
export function announceMobileStatus(status: MobileAccessStatus) { window.dispatchEvent(new CustomEvent<MobileAccessStatus>(MOBILE_STATUS_EVENT, { detail: status })); }
/** The link the home pill copies: only the direct link, since it needs no
 * Tailscale DNS on the phone. The HTTPS (ts.net) link is never shown, even
 * when Tailscale Serve still forwards it. Null hides the pill. */
export function mobileShareLink(status: MobileAccessStatus | undefined): string | null {
	if (!status?.available || !status.enabled || status.remote) return null;
	return status.directUrl || null;
}

export async function copyText(value: string): Promise<boolean> {
	try { await navigator.clipboard.writeText(value); return true; }
	catch { /* navigator.clipboard is absent on the plain-HTTP direct link. */ }
	const field = document.createElement("textarea");
	field.value = value; field.readOnly = true; field.style.position = "fixed"; field.style.opacity = "0";
	document.body.appendChild(field); field.select();
	const copied = (() => { try { return document.execCommand("copy"); } catch { return false; } })();
	field.remove();
	return copied;
}
/** The phone gets the mobile layout and viewport frame only. Native controls
 * (updates, subscription sign-in) stay on the PC and are not forged here. */
export function MobileRuntime() {
	const mobile = useMobileLayout();
	useEffect(() => {
		const root = document.documentElement;
		root.toggleAttribute("data-lh-mobile", mobile);
		if (!mobile) return;
		const viewport = window.visualViewport;
		const fit = () => {
			// Preserve pinch zoom; only the unzoomed keyboard changes our frame.
			if (viewport && viewport.scale !== 1) return;
			root.style.setProperty("--lh-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
			root.style.setProperty("--lh-viewport-top", `${viewport?.offsetTop ?? 0}px`);
		};
		fit();
		viewport?.addEventListener("resize", fit); viewport?.addEventListener("scroll", fit); window.addEventListener("resize", fit);
		return () => { root.removeAttribute("data-lh-mobile"); root.style.removeProperty("--lh-viewport-height"); root.style.removeProperty("--lh-viewport-top"); viewport?.removeEventListener("resize", fit); viewport?.removeEventListener("scroll", fit); window.removeEventListener("resize", fit); };
	}, [mobile]);
	return null;
}
