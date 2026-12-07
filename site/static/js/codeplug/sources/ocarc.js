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
//
// band (bandOf) is read off each repeater's own frequency, not the feed's own free-text field_band: the five bands
// it actually uses (confirmed live) are clean, but matching them by numeric range needs no wording to ever agree
// with the feed's. output.js's addOcarcChannels groups imported channels into zones by this band, since it is the
// one piece of the feed's own organization short enough to fit the editor's 16-byte zone name on its own
// (field_location, the closer fit for "region", runs from 3 to 38 characters in the real data, confirmed live, so
// it can only ever be a sort key, not a zone's own name).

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

// The handful of entities actually seen in the live feed's title_1 (confirmed, e.g. "Debeck&#039;s Hill"), plus a
// general numeric fallback - not a full HTML-entity table, since title_1 is Drupal's own node title, not arbitrary
// markup
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(text) {
	return String(text ?? "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, body) => {
		if (body[0] === "#") {
			const cp = body[1]?.toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
			return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
		}
		return ENTITIES[body.toLowerCase()] ?? m;
	});
}

function displayName(r) {
	const stripped = decodeEntities(String(r.title_1 ?? "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
	return stripped || String(r.field_location ?? "").trim();
}

// The band a frequency falls in, by the same ranges the feed's own field_band text names (2 Meters, 70 Centimeters,
// ...; confirmed live, every record seen uses one of these five) - "Other" for anything outside them, rather than
// refusing the record: a repeater on some other band is still real, just not one of today's five
const BANDS = [[50, 54, "6m"], [144, 148, "2m"], [420, 450, "70cm"], [902, 928, "33cm"], [1240, 1300, "23cm"]];
export function bandOf(mhz) {
	for (const [lo, hi, name] of BANDS) if (mhz >= lo && mhz <= hi) return name;
	return "Other";
}

// field_location with its trailing "(...)" (the coordinating club, or just as often a bare callsign - "Kelowna
// (OCARC)", "Kelowna (VA7UN)" are both real, confirmed live) dropped, for grouping repeaters that cover the same
// area together - never shown on its own: at 3 to 38 characters in the real data it is the reason a zone can't just
// be named after one
export function regionOf(location) {
	return String(location ?? "").replace(/\s*\([^()]*\)\s*$/, "").trim();
}

// Common-word shortenings hams already write by hand (confirmed live: OCARC's own titles already shorten
// "Mountain" to "Mtn" on some records but not others) - tried before ever cutting a name short outright
const ABBREV = [
	[/\bMountain\b/gi, "Mtn"], [/\bMount\b/gi, "Mt"],
	[/\bNorthwest\b/gi, "NW"], [/\bNortheast\b/gi, "NE"], [/\bSouthwest\b/gi, "SW"], [/\bSoutheast\b/gi, "SE"],
	[/\bNorth\b/gi, "N"], [/\bSouth\b/gi, "S"], [/\bEast\b/gi, "E"], [/\bWest\b/gi, "W"],
	[/\bRepeater\b/gi, "Rptr"], [/\bGateway\b/gi, "GW"], [/\bStation\b/gi, "Sta"], [/\bJunction\b/gi, "Jct"],
	[/\bMemorial\b/gi, "Mem"], [/\bLookout\b/gi, "LO"], [/\bSimplex\b/gi, "Smplx"], [/\bMessaging\b/gi, "Msg"],
	[/\bSystem\b/gi, "Sys"],
];
export function shortenPlaceName(text) {
	let s = String(text ?? "");
	for (const [re, short] of ABBREV) s = s.replace(re, short);
	return s.replace(/\s+/g, " ").trim();
}

// A second pass, only worth trying once shortenPlaceName's result still doesn't fit: the qualifier that made two
// otherwise-identical names distinct ("Kelowna Packet Node (alternate access)" / "... / Gateway") dropped, since the
// base name is usually distinct enough on its own - output.js's fitName re-disambiguates if it turns out not to be
export function dropQualifiers(text) {
	return String(text ?? "").replace(/\s*\([^()]*\)\s*$/, "").replace(/\s*\/.*$/, "").trim();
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

// Every repeater ocarc.ca's records describe: {callsign, name, mhz (output), band, offsetMhz, txTone, rxTone,
// modes, operational, location, lat, lon}. A record without a call sign or a positive frequency is left out.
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
			callsign, name: displayName(r) || callsign, mhz, band: bandOf(mhz), offsetMhz: num(r.field_transmit_offset),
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
