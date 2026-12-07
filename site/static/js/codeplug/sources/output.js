// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// What a contacts source's users become in a codeplug: the DMR ID database, or private-call contacts. Both work on the
// editing model (model.js); the database is written into a new image that replaces the model's base, so undo can put
// the old one back.

import * as iddb from "../iddb.js";
import { LIMITS } from "../records.js";
import { newContact, newChannel, assignNumbers } from "../model.js";
import { format } from "./radioid.js";
import { foldLetters, parseTone, nameBytes } from "../fields.js";
import { regionOf, shortenPlaceName, dropQualifiers } from "./ocarc.js";

// The room for the ID database: a radio's codeplug end as an image address (radios.json codeplug {base, end})
export function iddbEnd(radio) {
	const cp = radio?.codeplug;
	return cp && cp.end > cp.base ? cp.end - cp.base : Infinity;
}

// The ID database's size for these records ([{id, text}]) and how many fit before end. Format N: textLen characters
// each; format C (iddb-compact.md): measured by laying the records out, so its size depends on the names
export function iddbSize(records, textLen, end, fmt = "N") {
	if (fmt === "C") return iddb.estimateCompact(records, end);
	const rec = iddb.recordSize(textLen);
	const fit = iddb.capacity(rec, end);
	return { rec, bytes: iddb.HEADER + Math.min(records.length, fit) * rec, fit };
}

// The records a database of these users holds
export function iddbRecords(users, { template, upper = false, textLen = 32 }) {
	return users.map((u) => ({ id: u.id, text: format(u, template, { upper, max: textLen }) }));
}

// Replace the model's ID database with these users, in format fmt ("C" for a radio that reads it, iddb-compact.md 6).
// Returns {count, dropped (no room), top}
export function writeIddb(m, users, { template, upper = false, textLen = 32, end = Infinity, fmt = "N" }) {
	const img = m.base.clone();
	const res = iddb.write(img, iddbRecords(users, { template, upper, textLen }), { format: fmt, textLen, end });
	m.base = img;
	m.iddb = iddb.readHeader(img.bytes);
	return res;
}

// The model's ID database written again in format fmt (iddb-compact.md 6): convert()'s answer ({count, dropped}),
// or null when there is none or it is in that format already
export function convertIddb(m, fmt, end = Infinity) {
	const img = m.base.clone();
	const r = iddb.convert(img, fmt, { end });
	if (!r) return null;
	m.base = img;
	m.iddb = iddb.readHeader(img.bytes);
	return r;
}

// The model's ID database cut to the records that fit before end, in its own format, each text as long as the longest
// needs (as convert() does): write()'s answer ({count, dropped}), or null when there is none, it fits already, or read()
// can't give its records back (format n, other programs' formats): those can only be removed
export function fitIddb(m, end) {
	const h = m.iddb;
	if (!h || (h.format !== "N" && h.format !== "C") || iddb.extent(m.base.bytes) <= end) return null;
	const img = m.base.clone();
	const records = iddb.read(img.bytes);
	const longest = records.reduce((n, r) => Math.max(n, r.text.length), 0);
	const textLen = iddb.TEXT_LENGTHS.find((n) => n >= longest) || iddb.TEXT_MAX;
	const res = iddb.write(img, records, { format: h.format, textLen, end, fresh: true });
	m.base = img;
	m.iddb = iddb.readHeader(img.bytes);
	return res;
}

export function eraseIddb(m) {
	const img = m.base.clone();
	iddb.erase(img);
	m.base = img;
	m.iddb = null;
}

// Names are stored in Latin-1: other characters lose their accents (Ł -> L) or are dropped
function latin1(s) {
	return [...s].map((c) => (c.charCodeAt(0) < 0x100 ? c : foldLetters(c))).map((c) => (c.charCodeAt(0) < 0x100 ? c : c.normalize("NFD").replace(/[^\u0000-\u00FF]/g, ""))).join("").replace(/\s+/g, " ").trim();
}

// Add users as private-call contacts. A user whose ID is already a private contact is skipped; when the contact list
// fills, the rest are left out. Returns {added, existing, full}
export function addContacts(m, users, { template, upper = false }) {
	const have = new Set(m.contacts.filter((c) => c.type === "private").map((c) => c.id));
	let added = 0, existing = 0, full = 0;
	for (const u of users) {
		if (have.has(u.id)) {
			existing++;
			continue;
		}
		if (m.contacts.length >= LIMITS.contacts) {
			full++;
			continue;
		}
		const name = latin1(format(u, template, { upper })).slice(0, LIMITS.name).trim() || u.call;
		m.contacts.push(newContact({ name, id: u.id, type: "private" }));
		have.add(u.id);
		added++;
	}
	return { added, existing, full };
}

// text, byte-cut to max without splitting a character (nameBytes measures the way putName/validate do, which isn't
// always one byte per character)
function cutToBytes(text, max) {
	let out = "", bytes = 0;
	for (const ch of text) {
		const n = nameBytes(ch);
		if (bytes + n > max) break;
		out += ch;
		bytes += n;
	}
	return out.trim();
}

// text condensed to fit within maxBytes the way a ham already would by hand - common words shortened
// (shortenPlaceName: "Mountain" -> "Mtn", a compass point to one letter, ocarc.js's own table), then a qualifier
// that only disambiguated two names dropped (dropQualifiers), before ever cutting it outright - then made unique
// against every name in used (which the caller seeds with the model's existing channel names), so two repeaters
// condensing to the same text don't collide into one indistinguishable channel. Confirmed worth doing, not just in
// theory: 74 of ocarc.ca's 240 repeaters (2026-12) have a title over the 16-character limit, the longest more than
// twice that, and some pairs ("Kelowna Packet Node (alternate access)" / "... Node / Gateway") agree on everything
// up to the point a plain cut would land
function fitName(text, maxBytes, used) {
	let name = shortenPlaceName(text);
	if (nameBytes(name) > maxBytes) name = cutToBytes(dropQualifiers(name), maxBytes) || cutToBytes(name, maxBytes);
	if (!used.has(name)) {
		used.add(name);
		return name;
	}
	for (let n = 2; n < 1000; n++) {
		const suffix = ` ${n}`;
		const candidate = cutToBytes(name, maxBytes - nameBytes(suffix)) + suffix;
		if (!used.has(candidate)) {
			used.add(candidate);
			return candidate;
		}
	}
	return name; // a thousand repeaters condensing to the same base name: give up disambiguating further
}

// Add OCARC repeaters (sources/ocarc.js's shape) as FM channels: mhz is the output (rxHz), offsetMhz shifts it for
// txHz, and the tones map straight across (ocarc.js: already the subscriber radio's own point of view). Each
// channel's name is condensed to fit (fitName), not just cut off. Channels are grouped into zones by band
// (ocarc.js's bandOf) - the one piece of the feed's own organization short enough to fit a zone's own 16-byte name
// on its own; field_location, the closer fit for "region", runs long and messy in the real data (confirmed live),
// so it can only ever be a sort key here, not a zone's own name. A band with more repeaters than the zone channel
// limit holds splits into several zones ("OCARC 2m 1", "OCARC 2m 2", ...), sorted by region first so each split
// stays geographically contiguous rather than an arbitrary slice.
//
// Stops adding channels at the channel limit; a zone that would exceed the zone-table limit instead leaves its
// channels unzoned (still added - just not grouped, same as chirp.js's own too-many-zones case). Returns
// {added, full, zones, unzoned}
export function addOcarcChannels(m, repeaters) {
	let added = 0, full = 0, unzoned = 0;
	const usedNames = new Set(m.channels.map((c) => c.name));
	const byBand = new Map();
	const sorted = [...repeaters].sort((a, b) =>
		regionOf(a.location).localeCompare(regionOf(b.location)) || a.name.localeCompare(b.name));
	for (const r of sorted) {
		if (m.channels.length >= LIMITS.channels) {
			full++;
			continue;
		}
		const c = newChannel({
			name: fitName(r.name || r.callsign, LIMITS.name, usedNames),
			rxHz: Math.round(r.mhz * 1e6), txHz: Math.round((r.mhz + r.offsetMhz) * 1e6), mode: "fm",
			rxTone: parseTone(r.rxTone) ?? "", txTone: parseTone(r.txTone) ?? "",
		});
		m.channels.push(c);
		added++;
		const band = r.band || "Other";
		if (!byBand.has(band)) byBand.set(band, []);
		byBand.get(band).push(c);
	}
	assignNumbers(m.channels, LIMITS.channels);

	let zones = 0;
	for (const [band, channels] of byBand) {
		const chunks = [];
		for (let i = 0; i < channels.length; i += LIMITS.zoneChannels) chunks.push(channels.slice(i, i + LIMITS.zoneChannels));
		chunks.forEach((chunk, i) => {
			if (m.zones.length >= LIMITS.zones) {
				unzoned += chunk.length;
				return;
			}
			const name = chunks.length > 1 ? `OCARC ${band} ${i + 1}` : `OCARC ${band}`;
			m.zones.push({ name: name.slice(0, LIMITS.name), channels: chunk });
			zones++;
		});
	}
	return { added, full, zones, unzoned };
}
