// Destinations: where the links inside a PDF go. For the developer options only.
//
// sanitize() (assemble.js) cuts every link between pages when a file is opened, so readDestinations()
// must run before it: it keeps a description of what was there, which the editor shows next to
// the page. Runs in the worker and in Node for the tests.
//
// A destination (ISO 32000-2, 12.3.2) is an array [page /Fit …] or [page /XYZ left top zoom …],
// or a name that the catalog's /Dests dictionary (PDF 1.1) or the /Dests name tree in /Names
// resolves to such an array (or to a dictionary << /D array >>). Links use it in /Dest, or in a
// GoTo action /A << /S /GoTo /D … >>.

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString } from "../vendor/pdf-lib/pdf-lib.esm.min.js";

const name = (text) => PDFName.of(text); // as in content.js
const MAX_TREE_DEPTH = 32;

/**
 * Describes the destinations of `doc` (a pdf-lib document, not sanitized yet):
 *
 *   named  [{ name, page, view }]: the named destinations, sorted by name
 *   links  [[{ annot, page, view, name?, kind, uri?, file?, action?, source }]]: for every page,
 *          its annotations that go somewhere; `annot` is the index in the page's /Annots (the id
 *          "a<n>" of content.js), `source` the /Dest or /A entry as PDF source
 *
 * `page` is the index of the target page in `doc`, or null when the target can't be found;
 * `view` is the rest of the destination ("/XYZ 72 720 null"). `kind` is "goto" (a page of this
 * file), "uri" (a web address), "remote" (another file, in `file`) or "action" (`action` names
 * it, e.g. "Named /NextPage").
 */
export function readDestinations(doc) {
  const { context } = doc;
  const pages = doc.getPages();
  const pageIndex = new Map(pages.map((page, i) => [page.ref.tag, i]));
  const named = readNamedDestinations(doc);
  const resolve = (value) => resolveDestination(value, named, pageIndex, context);

  const links = pages.map((page) => {
    const found = [];
    const annots = page.node.lookup(name("Annots"));
    if (!(annots instanceof PDFArray)) return found;
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict)) continue;
      const link = describeLink(annot, resolve, context);
      if (link) found.push({ annot: i, ...link });
    }
    return found;
  });

  const list = [...named.keys()].sort((a, b) => a.localeCompare(b)).map((key) => ({ name: key, ...resolve(named.get(key)) }));
  return { named: list, links };
}

/** What an annotation's /Dest or /A says, or null when it goes nowhere. */
function describeLink(annot, resolve, context) {
  const dest = annot.get(name("Dest"));
  if (dest !== undefined) {
    return { kind: "goto", ...resolve(dest), source: `/Dest ${printEntry(dest, context)}` };
  }
  const action = annot.lookup(name("A"));
  if (!(action instanceof PDFDict)) return null;
  const source = `/A ${printEntry(annot.get(name("A")), context)}`;
  const type = action.lookup(name("S"));
  if (type === name("GoTo")) return { kind: "goto", ...resolve(action.get(name("D"))), source };
  if (type === name("URI")) return { kind: "uri", page: null, view: "", uri: decodeString(action.lookup(name("URI"))) ?? "", source };
  if (type === name("GoToR") || type === name("Launch")) {
    const file = action.lookup(name("F"));
    const fileName = file instanceof PDFDict ? decodeString(file.lookup(name("UF"))) ?? decodeString(file.lookup(name("F"))) : decodeString(file);
    return { kind: "remote", page: null, view: "", file: fileName ?? "", source };
  }
  const detail = type === name("Named") ? ` ${action.lookup(name("N"))?.toString() ?? ""}` : "";
  return { kind: "action", page: null, view: "", action: `${type instanceof PDFName ? type.decodeText() : "?"}${detail}`, source };
}

/** { page, view, name? } of a destination: an array, or a name or string that `named` resolves. */
function resolveDestination(value, named, pageIndex, context) {
  let object = context.lookup(value);
  let label;
  if (object instanceof PDFName || object instanceof PDFString || object instanceof PDFHexString) {
    label = object.decodeText();
    object = named.get(label);
    if (!object) return { name: label, page: null, view: "" };
  }
  const array = getDestinationArray(object, context);
  if (!array || array.size() === 0) return { ...(label ? { name: label } : {}), page: null, view: "" };
  const target = array.get(0);
  // A page of this file is a reference to its page object; a number is only right for other files.
  const page = target instanceof PDFRef ? (pageIndex.get(target.tag) ?? null) : null;
  const view = array.asArray().slice(1).map((entry) => context.lookup(entry)?.toString() ?? "null").join(" ");
  return { ...(label ? { name: label } : {}), page, view };
}

/** The array of a destination given as an array or as << /D array >>; null for anything else. */
function getDestinationArray(object, context) {
  const resolved = context.lookup(object);
  if (resolved instanceof PDFArray) return resolved;
  if (resolved instanceof PDFDict) {
    const inner = resolved.lookup(name("D"));
    return inner instanceof PDFArray ? inner : null;
  }
  return null;
}

/** Name → destination (array or dictionary), from the catalog's /Dests and the /Dests name tree. */
function readNamedDestinations(doc) {
  const { context, catalog } = doc;
  const named = new Map();
  const old = catalog.lookup(name("Dests"));
  if (old instanceof PDFDict) {
    for (const [key, value] of old.entries()) named.set(key.decodeText(), context.lookup(value));
  }
  const names = catalog.lookup(name("Names"));
  const tree = names instanceof PDFDict ? names.lookup(name("Dests")) : null;
  if (tree instanceof PDFDict) collectNameTree(tree, context, named, new Set(), 0);
  return named;
}

/** Walks a name tree (ISO 32000-2, 7.9.6): leaves have /Names [key value …], nodes /Kids. */
function collectNameTree(node, context, into, seen, depth) {
  if (depth > MAX_TREE_DEPTH) return;
  const entries = node.lookup(name("Names"));
  if (entries instanceof PDFArray) {
    for (let i = 0; i + 1 < entries.size(); i += 2) {
      const key = decodeString(entries.lookup(i));
      if (key !== undefined && !into.has(key)) into.set(key, context.lookup(entries.get(i + 1)));
    }
  }
  const kids = node.lookup(name("Kids"));
  if (!(kids instanceof PDFArray)) return;
  for (let i = 0; i < kids.size(); i++) {
    const ref = kids.get(i);
    if (ref instanceof PDFRef) {
      if (seen.has(ref.tag)) continue; // a broken file can make the tree a loop
      seen.add(ref.tag);
    }
    const kid = kids.lookup(i);
    if (kid instanceof PDFDict) collectNameTree(kid, context, into, seen, depth + 1);
  }
}

function decodeString(object) {
  if (object instanceof PDFString || object instanceof PDFHexString) return object.decodeText();
  if (object instanceof PDFName) return object.decodeText();
  return undefined;
}

/** An entry as PDF source; a reference also shows the object it points to. */
function printEntry(entry, context) {
  if (!(entry instanceof PDFRef)) return entry.toString();
  const object = context.lookup(entry);
  return `${entry.toString()} % → ${object?.toString() ?? "(missing)"}`;
}
