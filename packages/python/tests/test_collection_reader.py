"""Caller-owned sources use the same collection binding and refresh semantics."""

from __future__ import annotations

from dataclasses import replace

from softschema import CollectionFile, CollectionListing, CollectionScan, scan_collection_reader

_SCHEMA = b'{"type":"object","x-softschema":{"contract":"example:Item/v1"},"properties":{"name":{"type":"string"}}}'
_RECORD = b"softschema: example:Item/v1\nname: one\n"
_DIRECT = (
    b"softschema:\n  contract: example:Item/v1\n  schema: ../schemas/item.schema.json\nname: one\n"
)


class MemoryReader:
    identity = "memory:collection"

    def __init__(self) -> None:
        self.contents = {
            "schemas/item.schema.json": _SCHEMA,
            "records/direct.yaml": _DIRECT,
            "records/fallback.yaml": _RECORD,
        }
        self.files = tuple(
            CollectionFile(path, f"opaque:{index}", len(data))
            for index, (path, data) in enumerate(self.contents.items())
        )
        self.complete = True
        self.reads: list[tuple[str, int]] = []

    def list_files(self, *, max_entries: int) -> CollectionListing:
        return CollectionListing(
            self.files[:max_entries],
            self.complete and len(self.files) <= max_entries,
            () if self.complete else ({"path": "missing", "code": "object_unavailable"},),
        )

    def read_file(self, file: CollectionFile, *, max_bytes: int) -> bytes | None:
        self.reads.append((file.path, max_bytes))
        data = self.contents.get(file.path)
        assert data is None or len(data) <= max_bytes
        return data


def test_incomplete_reader_binds_observed_pointer_but_defers_unique_fallback() -> None:
    reader = MemoryReader()
    reader.complete = False
    partial = scan_collection_reader(reader)
    assert not partial.complete
    assert partial.problems == ({"path": "missing", "code": "object_unavailable"},)
    direct, fallback = partial.records
    assert direct.schema == "schemas/item.schema.json"
    assert direct.state == "valid"
    assert fallback.schema is None
    assert fallback.errors == ({"kind": "schema_discovery_incomplete"},)

    reader.complete = True
    reader.reads.clear()
    ready = scan_collection_reader(reader, previous=partial)
    assert ready.complete
    assert [record.state for record in ready.records] == ["valid", "valid"]
    assert reader.reads == []


def test_opaque_revisions_reuse_reads_and_rebind_changed_schemas() -> None:
    reader = MemoryReader()
    initial = scan_collection_reader(reader)
    restored = CollectionScan.from_snapshot_json(initial.snapshot_json())
    reader.reads.clear()
    unchanged = scan_collection_reader(reader, previous=restored)
    assert reader.reads == []
    assert unchanged.changed == ()

    name = "schemas/item.schema.json"
    reader.contents[name] = _SCHEMA.replace(b'"string"', b'"integer"')
    reader.files = tuple(
        replace(file, fingerprint="different opaque revision", size=len(reader.contents[name]))
        if file.path == name
        else file
        for file in reader.files
    )
    updated = scan_collection_reader(reader, previous=unchanged)
    assert updated.changed == (name,)
    assert [path for path, _ in reader.reads] == [name]
    assert [record.state for record in updated.records] == ["invalid", "invalid"]
    reader.identity = "memory:another-policy"
    reader.reads.clear()
    scan_collection_reader(reader, previous=updated)
    assert len(reader.reads) == len(reader.files)


def test_reader_limits_are_applied_before_payload_reads() -> None:
    reader = MemoryReader()
    partial = scan_collection_reader(reader, max_file_bytes=len(_RECORD))
    assert not partial.complete
    assert reader.reads == [("records/fallback.yaml", len(_RECORD))]
    assert {issue["code"] for issue in partial.problems} == {"file_too_large"}
    reader.reads.clear()
    partial = scan_collection_reader(reader, max_total_bytes=len(_DIRECT))
    assert not partial.complete
    assert reader.reads == [("records/direct.yaml", len(_DIRECT))]
    assert partial.problems[0]["code"] == "total_byte_limit"
    reader.reads.clear()
    partial = scan_collection_reader(reader, max_entries=2)
    assert not partial.complete
    assert len(reader.reads) == 2
    assert partial.records[0].state == "valid"


def test_partial_listing_does_not_invent_removals() -> None:
    reader = MemoryReader()
    initial = scan_collection_reader(reader)
    reader.files = reader.files[:1]
    reader.complete = False
    partial = scan_collection_reader(reader, previous=initial)
    assert partial.removed == ()
    reader.complete = True
    final = scan_collection_reader(reader, previous=partial)
    assert final.removed == ("records/direct.yaml", "records/fallback.yaml")


def test_unavailable_or_mismatched_bytes_never_produce_a_bound_verdict() -> None:
    class BrokenReader(MemoryReader):
        body: bytes | None = None

        def read_file(self, file: CollectionFile, *, max_bytes: int) -> bytes | None:  # pyright: ignore[reportImplicitOverride]
            if file.path.endswith("schema.json"):
                return self.body
            return super().read_file(file, max_bytes=max_bytes)

    reader = BrokenReader()
    for body in (None, b"short", b"x" * (len(_SCHEMA) + 1), b"\xff" * len(_SCHEMA)):
        reader.body = body
        scan = scan_collection_reader(reader)
        assert not scan.complete
        assert scan.problems == ({"path": "schemas/item.schema.json", "code": "file_unreadable"},)
        assert all(record.execution == "not_run" for record in scan.records)
        assert all(
            record.errors == ({"kind": "schema_discovery_incomplete"},) for record in scan.records
        )


def test_reader_contract_rejects_ambiguous_paths_and_invalid_metadata() -> None:
    import pytest

    for path in (
        "",
        "/absolute.yaml",
        "../escape.yaml",
        "a/../b.yaml",
        "a//b.yaml",
        "./a.yaml",
        "a\0b.yaml",
    ):
        with pytest.raises(ValueError, match="relative POSIX"):
            CollectionFile(path, "opaque", 0)
    for size in (-1, True, 1.5, 2**53):
        with pytest.raises(ValueError, match="safe integer"):
            CollectionFile("file.yaml", "opaque", size)  # pyright: ignore[reportArgumentType]
    with pytest.raises(ValueError, match="fingerprint"):
        CollectionFile("file.yaml", "", 0)

    class DuplicateReader(MemoryReader):
        def list_files(self, *, max_entries: int) -> CollectionListing:  # pyright: ignore[reportImplicitOverride]
            return CollectionListing((self.files[0], self.files[0]), True)

    with pytest.raises(ValueError, match="duplicate"):
        scan_collection_reader(DuplicateReader())
    reader = MemoryReader()
    reader.identity = ""
    with pytest.raises(ValueError, match="identity"):
        scan_collection_reader(reader)


def test_logical_names_are_preserved_without_host_path_resolution() -> None:
    reader = MemoryReader()
    names: tuple[str, ...] = ("récords/a b.yaml", "C:literal.yaml", "literal\\name.yaml")
    reader.contents.clear()
    reader.contents.update(dict.fromkeys(names, _RECORD))
    reader.files = tuple(CollectionFile(name, name, len(_RECORD)) for name in names)
    result = scan_collection_reader(reader)
    assert result.complete
    assert {record.path for record in result.records} == set(names)
    assert {path for path, _ in reader.reads} == set(names)


def test_reader_cancellation_is_not_converted_to_partial_success() -> None:
    import pytest

    class CancelledReader(MemoryReader):
        def read_file(self, file: CollectionFile, *, max_bytes: int) -> bytes | None:  # pyright: ignore[reportImplicitOverride]
            raise RuntimeError("cancelled by caller")

    with pytest.raises(RuntimeError, match="cancelled by caller"):
        scan_collection_reader(CancelledReader())


def test_reader_suffixes_handle_multiple_leading_dots_consistently() -> None:
    reader = MemoryReader()
    names: tuple[str, ...] = ("..json", "...md", ".json", ".md", "nested/...yaml")
    reader.contents.clear()
    reader.contents.update(dict.fromkeys(names, _RECORD))
    reader.files = tuple(CollectionFile(name, name, len(_RECORD)) for name in names)
    scan = scan_collection_reader(reader)
    assert {record.path for record in scan.records} == {"..json", "...md", "nested/...yaml"}


def test_listing_diagnostics_are_bounded_before_they_are_copied() -> None:
    class NoisyReader(MemoryReader):
        def list_files(self, *, max_entries: int) -> CollectionListing:  # pyright: ignore[reportImplicitOverride]
            return CollectionListing(
                self.files,
                True,
                tuple(
                    {"path": f"unavailable-{index}", "code": "object_unavailable"}
                    for index in range(10)
                ),
            )

    scan = scan_collection_reader(NoisyReader(), max_entries=3)
    assert not scan.complete
    assert len(scan.problems) == 4
    assert scan.problems[-1] == {"path": ".", "code": "problem_limit"}
    assert scan.records[0].state == "valid"
    assert scan.records[1].errors == ({"kind": "schema_discovery_incomplete"},)
