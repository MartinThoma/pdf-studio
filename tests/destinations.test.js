import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadSource } from "../src/assemble.js";
import { readDestinations } from "../src/destinations.js";
import { makePdf, makePdfWithInternalLink, makePdfWithNamedDestinations } from "./fixtures.js";

test("a link with an explicit destination is resolved to the index of its target page", async () => {
  const { links, named } = readDestinations(await PDFDocument.load(await makePdfWithInternalLink()));
  assert.deepEqual(named, []);
  assert.equal(links.length, 3);
  assert.deepEqual(links[0].map(({ annot, kind, page, view }) => ({ annot, kind, page, view })), [{ annot: 0, kind: "goto", page: 2, view: "/Fit" }]);
  assert.match(links[0][0].source, /^\/Dest \[ \d+ 0 R \/Fit \]$/);
  assert.deepEqual([links[1], links[2]], [[], []]);
});

test("named destinations are read from the name tree and the catalog's /Dests, and resolve links", async () => {
  const { links, named } = readDestinations(await PDFDocument.load(await makePdfWithNamedDestinations()));
  assert.deepEqual(named, [
    { name: "end", page: 3, view: "/Fit" },
    { name: "intro", page: 1, view: "/XYZ 0 300 null" },
    { name: "old", page: 2, view: "/FitH 250" },
  ]);
  const omitSource = (link) => {
    const { source, ...rest } = link;
    return rest;
  };
  assert.deepEqual(links[0].map(omitSource), [
    { annot: 0, kind: "goto", name: "intro", page: 1, view: "/XYZ 0 300 null" },
    { annot: 1, kind: "goto", name: "old", page: 2, view: "/FitH 250" },
    { annot: 2, kind: "goto", page: 3, view: "/Fit" },
    { annot: 3, kind: "uri", page: null, view: "", uri: "https://example.org/" },
  ]);
  assert.match(links[0][1].source, /^\/A <<\n\/S \/GoTo\n\/D \/old\n>>$/);
  assert.deepEqual(links[1].map(omitSource), [{ annot: 0, kind: "goto", name: "missing", page: null, view: "" }]);
});

test("loadSource reads the destinations before the links between pages are cut", async () => {
  const { doc, destinations } = await loadSource(await makePdfWithInternalLink());
  assert.equal(destinations.links[0][0].page, 2);
  assert.deepEqual(readDestinations(doc).links[0], [], "the loaded document no longer has the link");
});

test("a file without links has no destinations", async () => {
  const { destinations } = await loadSource(await makePdf({ count: 2 }));
  assert.deepEqual(destinations, { named: [], links: [[], []] });
});
