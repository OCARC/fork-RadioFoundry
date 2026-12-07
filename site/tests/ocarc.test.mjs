// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// The editor's OCARC source (static/js/codeplug/sources/ocarc.js): the defensive JSON extraction (the real feed's
// trailing debug trace), record parsing, and the proxy (functions/api/ocarc-frequencies.js). Nothing here reaches
// the network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { extractArray, parseRepeaters, fetchRepeaters, describe, SourceError } from "../static/js/codeplug/sources/ocarc.js";
import { addOcarcChannels } from "../static/js/codeplug/sources/output.js";
import { empty } from "../static/js/codeplug/model.js";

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

test("addOcarcChannels: output shifted by the offset, tones direct, a zone, the channel limit respected", () => {
	const m = empty();
	const repeaters = parseRepeaters(extractArray(WIRE_WITH_TRACE)).filter((r) => r.operational);
	const r = addOcarcChannels(m, repeaters, { zoneName: "OCARC Repeaters" });
	assert.deepEqual(r, { added: 2, full: 0 });
	assert.equal(m.channels[0].name, "Kelowna");
	assert.equal(m.channels[0].rxHz, 146940000);
	assert.equal(m.channels[0].txHz, 146340000);
	assert.equal(m.channels[0].mode, "fm");
	assert.equal(m.channels[0].rxTone, "103.5");
	assert.equal(m.channels[0].txTone, "103.5");
	assert.equal(m.channels[1].txHz, 448825000, "the +5 MHz shift, not a flip");
	assert.equal(m.channels[1].rxTone, "", "no tone on the feed: receive stays open");
	assert.deepEqual(m.zones.map((z) => z.name), ["OCARC Repeaters"]);
	assert.deepEqual(m.zones[0].channels, m.channels);

	const big = empty();
	const many = Array.from({ length: 1030 }, (_, i) => ({ ...repeaters[0], callsign: `K${i}`, name: `K${i}` }));
	assert.deepEqual(addOcarcChannels(big, many), { added: 1024, full: 6 });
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
