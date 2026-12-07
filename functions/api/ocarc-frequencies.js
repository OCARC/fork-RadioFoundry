// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors

const FEED_URL = "https://www.ocarc.ca/frequencies.json";
const MAX_BYTES = 2000000;

export async function onRequestGet() {
	try {
		const upstream = await fetch(FEED_URL, {
			cache: "no-store",
			headers: { Accept: "application/json", "User-Agent": "RadioFoundry site OCARC repeater lookup" },
		});
		if (!upstream.ok) return new Response("OCARC repeater directory is temporarily unavailable", { status: 502 });
		const body = await upstream.arrayBuffer();
		if (body.byteLength > MAX_BYTES) return new Response("OCARC repeater directory exceeds the size limit", { status: 502 });
		return new Response(body, {
			headers: {
				"Content-Type": "application/json; charset=utf-8",
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch {
		return new Response("OCARC repeater directory is temporarily unavailable", { status: 502 });
	}
}
