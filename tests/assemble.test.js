import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDict, PDFHexString, PDFString } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { PRODUCER, assemble, loadSource } from "../src/assemble.js";
import { describe, makeEncryptedPdf, makePdf, makePdfWithInternalLink } from "./fixtures.js";

/** Every string in the dictionaries of a document, decoded. */
function collectStrings(doc) {
  const found = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const dict = object instanceof PDFDict ? object : object.dict;
    if (!(dict instanceof PDFDict)) continue;
    for (const [, value] of dict.entries()) {
      if (value instanceof PDFString || value instanceof PDFHexString) found.push(value.decodeText());
    }
  }
  return found;
}

async function sources(entries) {
  const map = new Map();
  for (const [id, bytes] of Object.entries(entries)) map.set(id, (await loadSource(bytes)).doc);
  return map;
}

test("loadSource reports size and own rotation of each page", async () => {
  const { pages } = await loadSource(await makePdf({ count: 3, rotations: [0, 90, 0] }));
  assert.deepEqual(pages, [
    { width: 200, height: 300, rotation: 0, box: { x: 0, y: 0, width: 200, height: 300 } },
    { width: 210, height: 300, rotation: 90, box: { x: 0, y: 0, width: 210, height: 300 } },
    { width: 220, height: 300, rotation: 0, box: { x: 0, y: 0, width: 220, height: 300 } },
  ]);
});

test("loadSource rejects protected files without the password, and broken files, with a code", async () => {
  await assert.rejects(loadSource(makeEncryptedPdf()), { code: "password", wrong: false });
  await assert.rejects(loadSource(makeEncryptedPdf(), { password: "guess" }), { code: "password", wrong: true });
  await assert.rejects(loadSource(new TextEncoder().encode("not a pdf")), { code: "invalid" });
});

test("assemble reorders, rotates and drops pages", async () => {
  const docs = await sources({ a: await makePdf({ count: 4 }) });
  const bytes = await assemble(docs, [
    { sourceId: "a", index: 3, rotation: 0 },
    { sourceId: "a", index: 0, rotation: 90 },
    { sourceId: "a", index: 2, rotation: 270 },
  ]);
  const { pages, pageObjects } = await describe(bytes);
  assert.deepEqual(pages, [
    { width: 230, rotation: 0 },
    { width: 200, rotation: 90 },
    { width: 220, rotation: 270 },
  ]);
  assert.equal(pageObjects, 3, "no page objects left over from dropped pages");
});

test("assemble adds the user's rotation to the page's own rotation", async () => {
  const docs = await sources({ a: await makePdf({ count: 2, rotations: [90, 270] }) });
  const { pages } = await describe(
    await assemble(docs, [
      { sourceId: "a", index: 0, rotation: 90 },
      { sourceId: "a", index: 1, rotation: 180 },
    ]),
  );
  assert.deepEqual(pages.map((page) => page.rotation), [180, 90]);
});

test("assemble merges several files in any order", async () => {
  const docs = await sources({
    a: await makePdf({ count: 2, firstWidth: 200 }),
    b: await makePdf({ count: 2, firstWidth: 400 }),
  });
  const { pages } = await describe(
    await assemble(docs, [
      { sourceId: "b", index: 1, rotation: 0 },
      { sourceId: "a", index: 0, rotation: 0 },
      { sourceId: "b", index: 0, rotation: 0 },
    ]),
  );
  assert.deepEqual(pages.map((page) => page.width), [410, 200, 400]);
});

test("a link to a deleted page does not pull that page into the result", async () => {
  const docs = await sources({ a: await makePdfWithInternalLink() });
  const bytes = await assemble(docs, [{ sourceId: "a", index: 0, rotation: 0 }]);
  const { pages, pageObjects, doc } = await describe(bytes);
  assert.equal(pages.length, 1);
  assert.equal(pageObjects, 1, "pages 2 and 3 must not be in the file at all");
  const annots = doc.getPages()[0].node.Annots();
  assert.equal(annots.size(), 1, "the link annotation itself is kept");
});

test("the result takes the metadata of the first page's file", async () => {
  const docs = await sources({
    a: await makePdf({ count: 1, title: "Report" }),
    b: await makePdf({ count: 1, title: "Appendix" }),
  });
  const { doc } = await describe(
    await assemble(docs, [
      { sourceId: "b", index: 0, rotation: 0 },
      { sourceId: "a", index: 0, rotation: 0 },
    ]),
  );
  assert.equal(doc.getTitle(), "Appendix");
  assert.equal(doc.getProducer(), PRODUCER);
});

test("loadSource reads title, author, subject and keywords, with empty strings for missing ones", async () => {
  const { metadata } = await loadSource(await makePdf({ count: 1, title: "Report" }));
  assert.deepEqual(metadata, { title: "Report", author: "", subject: "", keywords: "" });
});

test("the document properties of the result can be set and cleared", async () => {
  const docs = await sources({ a: await makePdf({ count: 1, title: "Jane Doe: medical report" }) });
  const metadata = { title: "", author: "Clinic Ülm", subject: "Befund", keywords: "lab results" };
  const bytes = await assemble(docs, [{ sourceId: "a", index: 0, rotation: 0 }], { metadata });
  const { doc } = await describe(bytes);
  assert.equal(doc.getTitle(), undefined, "a cleared title is not written");
  assert.equal(doc.getAuthor(), "Clinic Ülm");
  assert.equal(doc.getSubject(), "Befund");
  assert.equal(doc.getKeywords(), "lab results");
  assert.ok(!collectStrings(doc).some((text) => text.includes("Jane")), "the old title is not left in the file");
});

test("the document properties of a password-protected download can be read with the password", async () => {
  const docs = await sources({ a: await makePdf({ count: 1 }) });
  const metadata = { title: "Ülm report", author: "", subject: "", keywords: "" };
  const bytes = await assemble(docs, [{ sourceId: "a", index: 0, rotation: 0 }], { metadata, password: "pw" });
  assert.deepEqual((await loadSource(bytes, { password: "pw" })).metadata, metadata);
});

test("assemble refuses an empty page list", async () => {
  await assert.rejects(assemble(new Map(), []), /no pages/);
});
