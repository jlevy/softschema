import { expect, test } from "bun:test";
import {
  type CollectionFile,
  type CollectionListing,
  type CollectionReader,
  collectionFromSnapshotJson,
  collectionSnapshotJson,
  scanCollectionReader,
} from "./index.js";

const schema =
  '{"type":"object","x-softschema":{"contract":"example:Item/v1"},"properties":{"name":{"type":"string"}}}';
const record = "softschema: example:Item/v1\nname: one\n";
const direct =
  "softschema:\n  contract: example:Item/v1\n  schema: ../schemas/item.schema.json\nname: one\n";
const encode = (text: string) => new TextEncoder().encode(text);

class MemoryReader implements CollectionReader {
  identity = "memory:collection";
  contents = new Map([
    ["schemas/item.schema.json", encode(schema)],
    ["records/direct.yaml", encode(direct)],
    ["records/fallback.yaml", encode(record)],
  ]);
  files: CollectionFile[] = [...this.contents].map(([path, bytes], index) => ({
    path,
    fingerprint: `opaque:${index}`,
    size: bytes.length,
  }));
  complete = true;
  reads: [string, number][] = [];
  listFiles(maxEntries: number): CollectionListing {
    return {
      files: this.files.slice(0, maxEntries),
      complete: this.complete && this.files.length <= maxEntries,
      problems: this.complete ? [] : [{ path: "missing", code: "object_unavailable" }],
    };
  }
  readFile(file: CollectionFile, maxBytes: number): Uint8Array | null {
    this.reads.push([file.path, maxBytes]);
    const bytes = this.contents.get(file.path) ?? null;
    expect(bytes === null || bytes.length <= maxBytes).toBe(true);
    return bytes;
  }
}

test("incomplete reader binds explicit pointers and defers unique fallback", () => {
  const reader = new MemoryReader();
  reader.complete = false;
  const partial = scanCollectionReader(reader);
  expect(partial.complete).toBe(false);
  expect(partial.problems).toEqual([{ path: "missing", code: "object_unavailable" }]);
  expect(partial.records[0]?.schema).toBe("schemas/item.schema.json");
  expect(partial.records[0]?.state).toBe("valid");
  expect(partial.records[1]?.errors).toEqual([{ kind: "schema_discovery_incomplete" }]);
  reader.complete = true;
  reader.reads = [];
  const ready = scanCollectionReader(reader, { previous: partial });
  expect(ready.complete).toBe(true);
  expect(ready.records.map((r) => r.state)).toEqual(["valid", "valid"]);
  expect(reader.reads).toEqual([]);
});

test("opaque revisions reuse reads and rebind changed schemas", () => {
  const reader = new MemoryReader();
  const initial = scanCollectionReader(reader);
  const restored = collectionFromSnapshotJson(collectionSnapshotJson(initial));
  reader.reads = [];
  const unchanged = scanCollectionReader(reader, { previous: restored });
  expect(reader.reads).toEqual([]);
  expect(unchanged.changed).toEqual([]);
  const name = "schemas/item.schema.json";
  const bytes = encode(schema.replace('"string"', '"integer"'));
  reader.contents.set(name, bytes);
  reader.files = reader.files.map((f) =>
    f.path === name ? { ...f, fingerprint: "different opaque revision", size: bytes.length } : f,
  );
  const updated = scanCollectionReader(reader, { previous: unchanged });
  expect(updated.changed).toEqual([name]);
  expect(reader.reads.map(([path]) => path)).toEqual([name]);
  expect(updated.records.map((r) => r.state)).toEqual(["invalid", "invalid"]);
  reader.identity = "memory:another-policy";
  reader.reads = [];
  scanCollectionReader(reader, { previous: updated });
  expect(reader.reads.length).toBe(reader.files.length);
});

test("reader bounds are applied before payload reads", () => {
  const reader = new MemoryReader();
  let partial = scanCollectionReader(reader, { maxFileBytes: encode(record).length });
  expect(partial.complete).toBe(false);
  expect(reader.reads).toEqual([["records/fallback.yaml", encode(record).length]]);
  expect(partial.problems.every((p) => p.code === "file_too_large")).toBe(true);
  reader.reads = [];
  partial = scanCollectionReader(reader, { maxTotalBytes: encode(direct).length });
  expect(partial.complete).toBe(false);
  expect(reader.reads).toEqual([["records/direct.yaml", encode(direct).length]]);
  expect(partial.problems[0]?.code).toBe("total_byte_limit");
  reader.reads = [];
  partial = scanCollectionReader(reader, { maxEntries: 2 });
  expect(partial.complete).toBe(false);
  expect(reader.reads.length).toBe(2);
  expect(partial.records[0]?.state).toBe("valid");
});

test("partial listings preserve known membership", () => {
  const reader = new MemoryReader();
  const initial = scanCollectionReader(reader);
  reader.files = reader.files.slice(0, 1);
  reader.complete = false;
  const partial = scanCollectionReader(reader, { previous: initial });
  expect(partial.removed).toEqual([]);
  reader.complete = true;
  const final = scanCollectionReader(reader, { previous: partial });
  expect(final.removed).toEqual(["records/direct.yaml", "records/fallback.yaml"]);
});

test("unavailable, mismatched, or invalid bytes cannot produce a bound verdict", () => {
  class BrokenReader extends MemoryReader {
    body: Uint8Array | null = null;
    override readFile(file: CollectionFile, maxBytes: number): Uint8Array | null {
      return file.path.endsWith("schema.json") ? this.body : super.readFile(file, maxBytes);
    }
  }
  const reader = new BrokenReader();
  for (const bytes of [
    null,
    encode("short"),
    new Uint8Array(encode(schema).length + 1),
    new Uint8Array(encode(schema).length).fill(255),
  ]) {
    reader.body = bytes;
    const scan = scanCollectionReader(reader);
    expect(scan.complete).toBe(false);
    expect(scan.problems).toEqual([{ path: "schemas/item.schema.json", code: "file_unreadable" }]);
    expect(scan.records.every((r) => r.execution === "not_run")).toBe(true);
    for (const item of scan.records)
      expect(item.errors).toEqual([{ kind: "schema_discovery_incomplete" }]);
  }
});

test("reader contract rejects ambiguous paths and invalid metadata", () => {
  const reader = new MemoryReader();
  for (const path of [
    "",
    "/absolute.yaml",
    "../escape.yaml",
    "a/../b.yaml",
    "a//b.yaml",
    "./a.yaml",
    "a\0b.yaml",
  ]) {
    reader.files = [{ path, fingerprint: "opaque", size: 0 }];
    expect(() => scanCollectionReader(reader)).toThrow("relative POSIX");
  }
  for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    reader.files = [{ path: "file.yaml", fingerprint: "opaque", size }];
    expect(() => scanCollectionReader(reader)).toThrow("safe integer");
  }
  reader.files = [{ path: "file.yaml", fingerprint: "", size: 0 }];
  expect(() => scanCollectionReader(reader)).toThrow("fingerprint");
  reader.files = [
    { path: "file.yaml", fingerprint: "opaque", size: 0 },
    { path: "file.yaml", fingerprint: "opaque", size: 0 },
  ];
  expect(() => scanCollectionReader(reader)).toThrow("duplicate");
  reader.identity = "";
  expect(() => scanCollectionReader(reader)).toThrow("identity");
});

test("logical names remain unchanged without host path resolution", () => {
  const reader = new MemoryReader();
  const names = ["récords/a b.yaml", "C:literal.yaml", "literal\\name.yaml"];
  reader.contents = new Map(names.map((path) => [path, encode(record)]));
  reader.files = names.map((path) => ({ path, fingerprint: path, size: encode(record).length }));
  const result = scanCollectionReader(reader);
  expect(result.complete).toBe(true);
  expect(new Set(result.records.map((r) => r.path))).toEqual(new Set(names));
  expect(new Set(reader.reads.map(([path]) => path))).toEqual(new Set(names));
});

test("reader cancellation is not converted to partial success", () => {
  const reader = new MemoryReader();
  reader.readFile = () => {
    throw new Error("cancelled by caller");
  };
  expect(() => scanCollectionReader(reader)).toThrow("cancelled by caller");
});

test("reader suffixes recognize multiple leading dots consistently", () => {
  const reader = new MemoryReader();
  const names = ["..json", "...md", ".json", ".md", "nested/...yaml"];
  reader.contents = new Map(names.map((path) => [path, encode(record)]));
  reader.files = names.map((path) => ({ path, fingerprint: path, size: encode(record).length }));
  const scan = scanCollectionReader(reader);
  expect(new Set(scan.records.map((r) => r.path))).toEqual(
    new Set(["..json", "...md", "nested/...yaml"]),
  );
});

test("listing diagnostics are bounded before copying", () => {
  const reader = new MemoryReader();
  reader.listFiles = () => ({
    files: reader.files,
    complete: true,
    problems: Array.from({ length: 10 }, (_, index) => ({
      path: `unavailable-${index}`,
      code: "object_unavailable",
    })),
  });
  const scan = scanCollectionReader(reader, { maxEntries: 3 });
  expect(scan.complete).toBe(false);
  expect(scan.problems.length).toBe(4);
  expect(scan.problems.at(-1)).toEqual({ path: ".", code: "problem_limit" });
  expect(scan.records[0]?.state).toBe("valid");
  expect(scan.records[1]?.errors).toEqual([{ kind: "schema_discovery_incomplete" }]);
});
