// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// What a contacts source's users become in a codeplug: the DMR ID database, or private-call contacts. Both work on the
// editing model (model.js); the database is written into a new image that replaces the model's base, so undo can put
// the old one back.

import * as iddb from "../iddb.js";
import { LIMITS } from "../records.js";
import { newContact, newChannel, assignNumbers } from "../model.js";
import { format } from "./radioid.js";
import { foldLetters, parseTone } from "../fields.js";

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

// Add OCARC repeaters (sources/ocarc.js's shape) as FM channels: mhz is the output (rxHz), offsetMhz shifts it for
// txHz, and the tones map straight across (ocarc.js: already the subscriber radio's own point of view). Stops at
// the channel limit; the rest are left out. zoneName, given, puts the added channels in a new zone, up to the
// zone's own channel limit, unless the zone table is already full. Returns {added, full}
export function addOcarcChannels(m, repeaters, { zoneName = "" } = {}) {
	let added = 0, full = 0;
	const made = [];
	for (const r of repeaters) {
		if (m.channels.length >= LIMITS.channels) {
			full++;
			continue;
		}
		const c = newChannel({
			name: (r.name || r.callsign).slice(0, LIMITS.name),
			rxHz: Math.round(r.mhz * 1e6), txHz: Math.round((r.mhz + r.offsetMhz) * 1e6), mode: "fm",
			rxTone: parseTone(r.rxTone) ?? "", txTone: parseTone(r.txTone) ?? "",
		});
		m.channels.push(c);
		made.push(c);
		added++;
	}
	assignNumbers(m.channels, LIMITS.channels);
	if (zoneName && made.length && m.zones.length < LIMITS.zones) {
		m.zones.push({ name: zoneName.slice(0, LIMITS.name), channels: made.slice(0, LIMITS.zoneChannels) });
	}
	return { added, full };
}
