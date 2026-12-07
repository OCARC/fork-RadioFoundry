// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// ocarc.ca/frequencies.json, the Okanagan Amateur Radio Club's BC Interior repeater list, as a channels source. One
// flat JSON array of every repeater: no regions, no paging, no login, so unlike radioid.js there is one whole-
// catalogue fetch, through this site's own /api/ocarc-frequencies proxy (functions/api/ocarc-frequencies.js;
// site/rfoundrysite/devserver.py's matching route for --serve), because the real endpoint sends no CORS headers and
// a page can't read it directly.
//
// The endpoint's own JSON array is followed by a leaked PHP/Symfony debug trace (confirmed live against ocarc.ca,
// not assumed): JSON.parse on the raw body throws, so extractArray walks the text tracking string/escape state to
// find the bracket that actually closes the array, and parses only that prefix.

export const ID = "ocarc";
export const PROXY = "/api/ocarc-frequencies";
export const SITE = "https://www.ocarc.ca/";

export class SourceError extends Error {
	constructor(code, params = {}) {
		super(code);
		Object.assign(this, { code, params });
	}
}

// The records inside text's JSON array, ignoring anything after the bracket that closes it (the real reply's
// trailing debug trace). Throws SourceError("bad_reply") if there is no well-formed array at all
export function extractArray(text) {
	const s = String(text ?? "");
	const start = s.indexOf("[");
	if (start < 0) throw new SourceError("bad_reply");
	let depth = 0, inStr = false, esc = false;
	for (let i = start; i < s.length; i++) {
		const c = s[i];
		if (esc) {
			esc = false;
			continue;
		}
		if (c === "\\" && inStr) {
			esc = true;
			continue;
		}
		if (c === '"') {
			inStr = !inStr;
			continue;
		}
		if (inStr) continue;
		if (c === "[") depth++;
		else if (c === "]") {
			depth--;
			if (depth === 0) {
				const parsed = JSON.parse(s.slice(start, i + 1));
				if (!Array.isArray(parsed)) throw new SourceError("bad_reply");
				return parsed;
			}
		}
	}
	throw new SourceError("bad_reply");
}

function num(text) {
	const n = Number.parseFloat(String(text ?? "").replace(/[^0-9.+-]/g, ""));
	return Number.isFinite(n) ? n : 0;
}

// A CTCSS tone as fields.js's parseTone would read it ("103.5"), or "" for none or anything else
function tone(text) {
	const s = String(text ?? "").trim();
	if (!s) return "";
	const n = Number.parseFloat(s);
	return Number.isFinite(n) && n > 0 ? n.toFixed(1) : "";
}

function latLon(text) {
	const parts = String(text ?? "").split(",").map((p) => Number.parseFloat(p.trim()));
	return parts.length === 2 && parts.every(Number.isFinite) ? { lat: parts[0], lon: parts[1] } : null;
}

function displayName(r) {
	const stripped = String(r.title_1 ?? "").replace(/<[^>]*>/g, "").trim();
	return stripped || String(r.field_location ?? "").trim();
}

function modesOf(text) {
	const s = String(text ?? "").toLowerCase();
	const out = [];
	const add = (needle, mode) => {
		if (s.includes(needle) && !out.includes(mode)) out.push(mode);
	};
	add("dmr", "DMR");
	add("d-star", "D-STAR");
	add("fusion", "Fusion");
	add("p25", "P25");
	add("nxdn", "NXDN");
	add("fm voice", "FM");
	return out.length ? out : ["FM"];
}

// Every repeater ocarc.ca's records describe: {callsign, name, mhz (output), offsetMhz, txTone, rxTone, modes,
// operational, location, lat, lon}. A record without a call sign or a positive frequency is left out.
//
// field_tx_tone/field_rx_tone are confirmed to already be the subscriber radio's own point of view (tx = what a
// radio transmits to access the repeater, rx = what it listens for), so neither is flipped here.
export function parseRepeaters(records) {
	const out = [];
	for (const r of records || []) {
		const callsign = String(r.field_callsign ?? "").trim().toUpperCase();
		const mhz = num(r.field_base_frequency);
		if (!callsign || !mhz) continue;
		const pos = latLon(r.field_lat_long);
		const status = String(r.field_s ?? "").trim();
		out.push({
			callsign, name: displayName(r) || callsign, mhz, offsetMhz: num(r.field_transmit_offset),
			txTone: tone(r.field_tx_tone), rxTone: tone(r.field_rx_tone), modes: modesOf(r.field_mode_1),
			operational: status === "On Air" || status === "On Air*",
			location: String(r.field_location ?? "").trim(), lat: pos?.lat ?? null, lon: pos?.lon ?? null,
		});
	}
	return out;
}

// fetchImpl is replaceable for tests
export async function fetchRepeaters({ fetchImpl = (...a) => fetch(...a), signal } = {}) {
	let res;
	try {
		res = await fetchImpl(PROXY, { signal, headers: { Accept: "application/json" } });
	} catch (e) {
		if (e?.name === "AbortError") throw e;
		throw new SourceError("network");
	}
	if (!res.ok) throw new SourceError("http", { status: res.status });
	return parseRepeaters(extractArray(await res.text()));
}

// "146.9400 MHz -0.600 103.5" style text for a list row
export function describe(r) {
	const shift = r.offsetMhz === 0 ? "" : ` ${r.offsetMhz > 0 ? "+" : "-"}${Math.abs(r.offsetMhz).toFixed(3)}`;
	const t = r.txTone ? ` ${r.txTone}` : "";
	return `${r.mhz.toFixed(4)} MHz${shift}${t}`;
}
