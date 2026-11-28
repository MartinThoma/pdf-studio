// Promise-based calls into pdf-worker.js.
//
//   add    { sourceId, bytes, password? } → { pages: [{ width, height, rotation }], metadata: { title, author, subject, keywords } }
//   export { pages, password?, privateMarks?, metadata? } → { bytes, warnings }   (pages: [{ sourceId, index, rotation, marks, … }];
//                                privateMarks: "redact" (default) or "annotate"; metadata: the document properties, see assemble.js)
//   objects { sourceId, index }           → { objects }  (what can be deleted, see content.js)
//   preview { sourceId, index, removed, edits } → { bytes }  (that page alone, objects deleted or changed)
//   inspect { sourceId, index, id } or { sourceId, index, mark, placeholder } → { source }  (PDF source, for developers)
//   destinations { sourceId }          → { named, links }  (where the links of the file went, for developers; see destinations.js)
//   reset  {}                    → {}
//
// A failed call rejects with an Error that carries the worker's `code` ("password", "encrypted",
// "invalid", "redaction"; for "password" also `wrong`: a password was given, but not the right one).

export class PdfWorker {
  constructor() {
    this.worker = new Worker(new URL("./pdf-worker.js", import.meta.url), { type: "module" });
    this.pending = new Map();
    this.nextCallId = 1;
    this.worker.addEventListener("message", ({ data }) => {
      const call = this.pending.get(data.callId);
      if (!call) return;
      this.pending.delete(data.callId);
      if (data.ok) {
        call.resolve(data.result);
      } else {
        call.reject(Object.assign(new Error(data.error.message), { code: data.error.code, wrong: data.error.wrong }));
      }
    });
    this.worker.addEventListener("error", (event) => {
      const error = new Error(event.message || "The PDF worker failed to start.");
      for (const call of this.pending.values()) call.reject(error);
      this.pending.clear();
    });
  }

  call(type, payload = {}, transfer = []) {
    const callId = this.nextCallId++;
    return new Promise((resolve, reject) => {
      this.pending.set(callId, { resolve, reject });
      this.worker.postMessage({ callId, type, ...payload }, transfer);
    });
  }
}
