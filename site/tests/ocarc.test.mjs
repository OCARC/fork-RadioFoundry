// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// The editor's OCARC source (static/js/codeplug/sources/ocarc.js): the defensive JSON extraction (the real feed's
// trailing debug trace), record parsing, and the proxy (functions/api/ocarc-frequencies.js). Nothing here reaches
// the network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { extractArray, parseRepeaters, fetchRepeaters, describe, bandOf, regionOf, shortenPlaceName,
	dropQualifiers, SourceError } from "../static/js/codeplug/sources/ocarc.js";
import { addOcarcChannels } from "../static/js/codeplug/sources/output.js";
import { empty } from "../static/js/codeplug/model.js";
import { LIMITS } from "../static/js/codeplug/records.js";

// A realistic slice of ocarc.ca/frequencies.json's own shape, with the same leaked PHP/Symfony debug trace the
// real endpoint appends after its JSON array (confirmed live against ocarc.ca, not assumed).
const WIRE_WITH_TRACE = `[
{"field_callsign": "VE7RAA", "field_base_frequency": "146.940", "field_transmit_offset": "-0.60 MHz",
 "field_tx_tone": "103.5", "field_rx_tone": "103.5", "field_mode_1": "FM Voice", "field_lat_long": "49.888,-119.496",
 "field_s": "On Air", "field_location": "Kelowna", "title_1": "<a href=\\"/node/1\\">Kelowna</a>"},
{"field_callsign": "VA7DMR", "field_base_frequency": "443.825", "field_transmit_offset": "+5.00 MHz",
 "field_tx_tone": "", "field_rx_tone": "", "field_mode_1": "DMR, FM Voice", "field_lat_long": "49.900,-119.500",
 "field_s": "On Air*", "field_location": "Kelowna", "title_1": "<a href=\\"/node/2\\">Kelowna DMR</a>"},
{"field_callsign": "VE7OFF", "field_base_frequency": "146.760", "field_transmit_offset": "-0.60 MHz",
 "field_tx_tone": "", "field_rx_tone": "", "field_mode_1": "FM Voice", "field_lat_long": "49.700,-119.300",
 "field_s": "Off Air", "field_location": "Vernon", "title_1": "<a href=\\"/node/3\\">Vernon</a>"}
]
#0 Drupal\\Core\\EventSubscriber\\FinishResponseSubscriber->onKernelTerminate() called at [/var/www/html/vendor/symfony/event-dispatcher/EventDispatcher.php:xxx]`;

test("extractArray finds the array even with the trailing debug trace", () => {
	const records = extractArray(WIRE_WITH_TRACE);
	assert.equal(records.length, 3);
	assert.equal(records[0].field_callsign, "VE7RAA");
});

test("extractArray refuses text with no array, or one that never closes", () => {
	assert.throws(() => extractArray("not json"), SourceError);
	assert.throws(() => extractArray("[{\"a\": 1}"), SourceError);
});

test("extractArray is not fooled by brackets inside quoted fields", () => {
	const records = extractArray('[{"field_location": "Site [north]"}]');
	assert.equal(records[0].field_location, "Site [north]");
});

test("parseRepeaters: names from title_1, direct tone mapping, offline kept but flagged, no callsign or frequency dropped", () => {
	const repeaters = parseRepeaters(extractArray(WIRE_WITH_TRACE));
	assert.deepEqual(repeaters.map((r) => r.name), ["Kelowna", "Kelowna DMR", "Vernon"]);
	assert.deepEqual(repeaters.map((r) => r.operational), [true, true, false]);
	assert.equal(repeaters[0].txTone, "103.5");
	assert.equal(repeaters[0].rxTone, "103.5");
	assert.equal(repeaters[0].offsetMhz, -0.6);
	assert.equal(repeaters[1].offsetMhz, 5);
	assert.deepEqual(repeaters[1].modes, ["DMR", "FM"]);
	assert.deepEqual(repeaters[0].modes, ["FM"]);
	assert.equal(parseRepeaters([{ field_base_frequency: "146.5" }]).length, 0, "no callsign");
	assert.equal(parseRepeaters([{ field_callsign: "VE7X" }]).length, 0, "no frequency");
});

test("parseRepeaters: title_1's own HTML entities are decoded, not left as literal text", () => {
	const wire = `[{"field_callsign": "VE7X", "field_base_frequency": "146.5",
		"title_1": "<a href=\\"/x\\">Debeck&#039;s Hill (Squamish)</a>"}]`;
	assert.equal(parseRepeaters(extractArray(wire))[0].name, "Debeck's Hill (Squamish)");
});

test("bandOf: the feed's own five bands by frequency, anything else is Other", () => {
	assert.equal(bandOf(52), "6m");
	assert.equal(bandOf(146.94), "2m");
	assert.equal(bandOf(443.825), "70cm");
	assert.equal(bandOf(915), "33cm");
	assert.equal(bandOf(1270), "23cm");
	assert.equal(bandOf(29.6), "Other");
});

test("regionOf: the trailing club or callsign in parens dropped, nothing to drop left alone", () => {
	assert.equal(regionOf("Kelowna (OCARC)"), "Kelowna");
	assert.equal(regionOf("Cranbrook / Kimberley (EKARC)"), "Cranbrook / Kimberley");
	assert.equal(regionOf("Kelowna (OCARC )"), "Kelowna", "a trailing space inside the parens, seen live");
	assert.equal(regionOf("Manning Park"), "Manning Park");
});

test("shortenPlaceName: common words condensed the way a ham already would by hand", () => {
	assert.equal(shortenPlaceName("West Kelowna IRLP Simplex Node"), "W Kelowna IRLP Smplx Node");
	assert.equal(shortenPlaceName("Black Knight Mountain Packet Digi"), "Black Knight Mtn Packet Digi");
	assert.equal(shortenPlaceName("Southwest of Prince George"), "SW of Prince George");
});

test("dropQualifiers: a trailing parenthetical or a second name after a slash dropped", () => {
	assert.equal(dropQualifiers("Kelowna Packet Node (alternate access)"), "Kelowna Packet Node");
	assert.equal(dropQualifiers("Kelowna Packet Node / Gateway"), "Kelowna Packet Node");
	assert.equal(dropQualifiers("Mount Thomas (Haida Gwaii)"), "Mount Thomas");
});

test("describe: a shift and a tone, simplex with none, no tone", () => {
	const [kelowna, dmr] = parseRepeaters(extractArray(WIRE_WITH_TRACE));
	assert.equal(describe(kelowna), "146.9400 MHz -0.600 103.5");
	assert.equal(describe(dmr), "443.8250 MHz +5.000");
	assert.equal(describe({ mhz: 146.52, offsetMhz: 0, txTone: "" }), "146.5200 MHz");
});

test("fetchRepeaters: the proxy path, a network failure, and an error status all report plainly", async () => {
	const repeaters = await fetchRepeaters({ fetchImpl: async (url) => {
		assert.equal(url, "/api/ocarc-frequencies");
		return { ok: true, text: async () => WIRE_WITH_TRACE };
	} });
	assert.equal(repeaters.length, 3);
	await assert.rejects(fetchRepeaters({ fetchImpl: async () => {
		throw new Error("offline");
	} }), { code: "network" });
	await assert.rejects(fetchRepeaters({ fetchImpl: async () => ({ ok: false, status: 502 }) }), { code: "http" });
});

test("addOcarcChannels: output shifted by the offset, tones direct, zoned by band, the channel limit respected", () => {
	const m = empty();
	const repeaters = parseRepeaters(extractArray(WIRE_WITH_TRACE)).filter((r) => r.operational);
	const r = addOcarcChannels(m, repeaters);
	assert.deepEqual(r, { added: 2, full: 0, zones: 2, unzoned: 0 }, "the two kept repeaters are on different bands (2m, 70cm)");
	assert.equal(m.channels[0].name, "Kelowna");
	assert.equal(m.channels[0].rxHz, 146940000);
	assert.equal(m.channels[0].txHz, 146340000);
	assert.equal(m.channels[0].mode, "fm");
	assert.equal(m.channels[0].rxTone, "103.5");
	assert.equal(m.channels[0].txTone, "103.5");
	assert.equal(m.channels[1].txHz, 448825000, "the +5 MHz shift, not a flip");
	assert.equal(m.channels[1].rxTone, "", "no tone on the feed: receive stays open");
	assert.deepEqual(m.zones.map((z) => z.name).sort(), ["OCARC 2m", "OCARC 70cm"]);

	const big = empty();
	const many = Array.from({ length: 1030 }, (_, i) => ({ ...repeaters[0], callsign: `K${i}`, name: `K${i}`, band: "2m" }));
	assert.deepEqual(addOcarcChannels(big, many), { added: 1024, full: 6, zones: 13, unzoned: 0 },
		"1024 channels at 80 a zone is 13 zones (ceil(1024 / 80))");
});

test("addOcarcChannels: a band over the zone channel limit splits into several zones, region-sorted first", () => {
	const m = empty();
	// 90 repeaters on 2m across two regions, interleaved as the feed itself would list them (not pre-grouped) -
	// enough to force a second zone (LIMITS.zoneChannels is 80). Region names chosen so "Ashton" sorts before
	// "Kelowna" regardless of locale, to make the expected split unambiguous to compute by hand below
	const repeaters = Array.from({ length: 90 }, (_, i) => ({
		callsign: `VE7${i}`, name: `Site ${String(i).padStart(2, "0")}`, mhz: 146.5, band: "2m", offsetMhz: -0.6,
		txTone: "", rxTone: "", location: i % 2 === 0 ? "Ashton (OCARC)" : "Kelowna (OCARC)",
	}));
	const r = addOcarcChannels(m, repeaters);
	assert.deepEqual(r, { added: 90, full: 0, zones: 2, unzoned: 0 });
	assert.deepEqual(m.zones.map((z) => z.name), ["OCARC 2m 1", "OCARC 2m 2"]);
	assert.equal(m.zones[0].channels.length, LIMITS.zoneChannels);
	assert.equal(m.zones[1].channels.length, 10);
	// region-sorted first: every Ashton repeater (even i) comes before every Kelowna one (odd i) across both
	// zones put together, not an arbitrary interleave of however the feed happened to list them
	const order = [...m.zones[0].channels, ...m.zones[1].channels].map((c) => Number(c.name.slice(5)));
	assert.deepEqual(order, [...Array(45).keys()].map((n) => n * 2).concat([...Array(45).keys()].map((n) => n * 2 + 1)));
});

test("addOcarcChannels: a zone table already near its limit leaves the rest of a band unzoned, not dropped", () => {
	const m = empty();
	for (let i = 0; i < LIMITS.zones - 1; i++) m.zones.push({ name: `Z${i}`, channels: [] });
	const repeaters = Array.from({ length: 90 }, (_, i) => ({
		callsign: `VE7${i}`, name: `Site ${i}`, mhz: 146.5, band: "2m", offsetMhz: -0.6, txTone: "", rxTone: "",
		location: "Kelowna",
	}));
	const r = addOcarcChannels(m, repeaters);
	assert.equal(r.added, 90, "channels are still added even when they can't be zoned");
	assert.equal(r.zones, 1, "only one more zone slot was free");
	assert.equal(r.unzoned, 10, "the second 80-channel chunk had nowhere to go");
});

test("addOcarcChannels: names are condensed before being cut, and never collide", () => {
	const m = empty();
	const repeaters = [
		{ callsign: "VE7A", name: "Kelowna Packet Node (alternate access)", mhz: 146.5, band: "2m", offsetMhz: 0, txTone: "", rxTone: "", location: "Kelowna" },
		{ callsign: "VE7B", name: "Kelowna Packet Node / Gateway", mhz: 146.6, band: "2m", offsetMhz: 0, txTone: "", rxTone: "", location: "Kelowna" },
		{ callsign: "VE7C", name: "Debeck's Hill (Squamish)", mhz: 146.7, band: "2m", offsetMhz: 0, txTone: "", rxTone: "", location: "Squamish" },
	];
	addOcarcChannels(m, repeaters);
	const names = m.channels.map((c) => c.name);
	assert.equal(new Set(names).size, names.length, "every name is distinct");
	assert.ok(names.every((n) => n.length <= LIMITS.name), "every name fits the limit");
	assert.ok(names.includes("Debeck's Hill"), "a name that already fits is left alone, not needlessly cut");
	// the two Kelowna Packet Node variants agree up to the 16-character limit: one keeps the plain cut, the other
	// is pushed to make room for a disambiguating number
	assert.ok(names.some((n) => n === "Kelowna Packet N"));
	assert.ok(names.some((n) => /^Kelowna Packet \d$/.test(n)));
});

test("addOcarcChannels: a condensed name doesn't collide with a channel already in the codeplug", () => {
	const m = empty();
	m.channels.push({ number: 1, name: "Kelowna Packet N" });
	addOcarcChannels(m, [{ callsign: "VE7A", name: "Kelowna Packet Node (alternate access)", mhz: 146.5, band: "2m",
		offsetMhz: 0, txTone: "", rxTone: "", location: "Kelowna" }]);
	assert.equal(m.channels.length, 2);
	assert.notEqual(m.channels[1].name, "Kelowna Packet N");
});

test("OCARC proxy requests and serves uncached frequencies, and reports an upstream failure", async () => {
	const source = await readFile(new URL("../../functions/api/ocarc-frequencies.js", import.meta.url), "utf8");
	const { onRequestGet } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
	const oldFetch = globalThis.fetch;
	try {
		globalThis.fetch = async (url, options) => {
			assert.equal(url, "https://www.ocarc.ca/frequencies.json");
			assert.equal(options.cache, "no-store");
			return new Response(WIRE_WITH_TRACE);
		};
		const response = await onRequestGet();
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(await response.text(), WIRE_WITH_TRACE);
		globalThis.fetch = async () => new Response("", { status: 503 });
		assert.equal((await onRequestGet()).status, 502);
	} finally {
		globalThis.fetch = oldFetch;
	}
});
