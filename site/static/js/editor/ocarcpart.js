// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// OCARC repeaters in the Codeplug Editor: a button on the Channels tab's action bar fetches ocarc.ca's whole
// catalogue once (cached for the rest of the page's life) and opens a dialog to pick which to add, each as an FM
// channel - sources/output.js's addOcarcChannels sorts the picked repeaters into zones by band automatically (a
// band over the zone channel limit splits into more than one), so there is nothing to ask the user here beyond
// which repeaters. One undoable change.

import { register } from "./extensions.js";
import { h, button, progressBar } from "../flasher/dom.js";
import * as diag from "../diag.js";
import * as ocarc from "../codeplug/sources/ocarc.js";
import { addOcarcChannels } from "../codeplug/sources/output.js";

let cache = null; // repeaters fetched this page's life, or null until the first fetch succeeds

register({
	tableActions(tab, api) {
		if (tab !== "channels") return [];
		return [button(api.t("editor.ocarc.add_from"), () => open(api), { quiet: true })];
	},
});

async function open(api) {
	const { t } = api;
	if (!cache) {
		const ctrl = new AbortController();
		const bar = progressBar({ stay: false });
		const d = api.dialog(t("editor.ocarc.fetching"), [bar.el], null, null, () => ctrl.abort(), { cancel: t("editor.stop") });
		try {
			cache = await ocarc.fetchRepeaters({ signal: ctrl.signal });
		} catch (e) {
			d.close();
			if (e?.name === "AbortError" || ctrl.signal.aborted) return;
			const rec = diag.error("ocarc fetch", e);
			return api.say(t("editor.ocarc.fetch_failed", { error: e?.message || String(e) }), "bad", { report: rec });
		}
		d.close();
	}
	picker(api, cache);
}

function picker(api, repeaters) {
	const { t } = api;
	const selected = new Set();
	const summary = h("p", { class: "small muted" });
	const rows = h("div", { class: "table-wrap" });
	const row = (r, i) => h("tr", {}, h("td", {},
		h("label", {}, h("input", { type: "checkbox", checked: selected.has(i), onchange: (e) => {
			if (e.target.checked) selected.add(i);
			else selected.delete(i);
			summary.textContent = t("editor.ocarc.selected", { n: selected.size });
		} }), ` ${r.callsign} ${r.name}`)),
		h("td", { class: "small muted" }, ocarc.describe(r)),
		h("td", { class: "small muted" }, `${r.location} · ${r.band}`));
	rows.replaceChildren(h("table", {}, h("tbody", {}, ...repeaters.map(row))));
	summary.textContent = t("editor.ocarc.selected", { n: 0 });

	api.dialog(t("editor.ocarc.title"), [
		h("p", { class: "small muted" }, t("editor.ocarc.lead"), " ", h("a", { href: ocarc.SITE, target: "_blank", rel: "noopener" }, "OCARC"), "."),
		rows, summary,
	], t("editor.ocarc.add"), (close) => {
		const chosen = [...selected].sort((a, b) => a - b).map((i) => repeaters[i]);
		if (!chosen.length) return api.say(t("editor.ocarc.none_selected"), "bad");
		let r = null;
		api.change(t("editor.ocarc.undo"), () => {
			r = addOcarcChannels(api.model, chosen);
		});
		close();
		const parts = [t("editor.ocarc.added", { n: r.added })];
		if (r.zones) parts.push(t("editor.ocarc.zones", { n: r.zones }));
		if (r.full) parts.push(t("editor.ocarc.full"));
		if (r.unzoned) parts.push(t("editor.ocarc.unzoned", { n: r.unzoned }));
		api.say(parts.join(" "), r.full || r.unzoned ? "warn" : "ok");
	}, () => {}, { cancel: t("editor.cancel") });
}
