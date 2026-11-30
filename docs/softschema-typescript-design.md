# softschema TypeScript Design

The soft schema practice is language-neutral (see
[softschema Guide](softschema-guide.md) and [softschema Spec](softschema-spec.md)). This
document covers the TypeScript package, `softschema`, which implements the same
Markdown/YAML validation slice as the [Python package](softschema-python-design.md)
using Zod instead of Pydantic.

The two implementations share the same commands, exit classes, structured result
meaning, and canonical compiled JSON Schema (content-identical with equal
`schema_sha256`; YAML presentation bytes may differ).
Only idiomatic surface details differ (snake_case ↔ camelCase, Pydantic ↔ Zod).
Parity is enforced by the shared golden corpus and a cross-implementation conformance
test; see the parity development process in [development.md](development.md).

## Modules

| Module | Purpose |
| --- | --- |
| `models` | `Contract`, status/profile unions, `SchemaMetadata`, `WarningCode`, `parseSchemaMetadata` |
| `portable` | Strict UTF-8 reading and portable YAML value decoding |
| `registry` | `Contracts`: resolve contracts by id |
| `canonicalize` | The shared canonical JSON Schema profile (same rules as Python) |
| `enforcement` | Checked enforced-profile analysis and offline schema-resource graph preparation |
| `compile` | `compileSchema`: Zod → canonical JSON Schema YAML file and `schema_sha256` |
| `errors` | Engine-neutral structural error records and ajv normalization |
| `validate` | `validateArtifact`, `loadArtifact`, `validateValues`, `validateStructural`, `validateSemantic`, `clearValidatorCache`, the `readFrontmatterDoc`/`readYamlDoc` decoders that produce a `document` root, and `resolveBoundSchema` |
| `schemaView` | `SchemaView`/`FieldInfo`: read-only navigation over a compiled schema |
| `softField` | `softField()`: per-field `x-softschema` annotations via Zod `.meta()` |
| `repair` | `repairArtifact`/`repairYamlText`: schema-free quoting of scalars YAML reads as structure |
| `conform` | `conformArtifact`: retype a scalar to the string its contract declares, reading both validation layers |
| `repairValidate` | `repairAndValidateArtifact`: the escalating pass, writing once |
| `generate` | `parseSections`/`regenerate`: deterministic generated Markdown sections |
| `cli` | `commander` program: `validate`, `repair` (with `--dry-run`/`--check`), `compile`, `inspect`, `docs`, `generate`, `prime`, `doctor`, `skill` |

## Idiomatic Zod Choices

- Source schemas are Zod; `z.strictObject()` ↔ Pydantic `extra="forbid"`.
- Validation uses `safeParse` (never throws on validation failure).
- Per-field annotations use `softField(schema, {...})`, attaching an `x-softschema`
  block via Zod `.meta()`, the same emitted block as Python’s `SoftField`.
- The compiled schema is produced with
  `z.toJSONSchema({ target: "draft-2020-12", io: "input", reused: "inline" })`; nested
  objects carry `.meta({ id })` so `$defs` keys match the Pydantic class names.
  The shared `canonicalizeJsonSchema` then normalizes the rest.
- Resources (docs/skill) are bundled into the package (`resources/`, copied at build)
  and served from there (never read from the working directory), mirroring the Python
  wheel.

## Portable YAML Parsing

`parsePortableYaml` preflights the `yaml` syntax tree for limits and unsupported YAML
features, converts it to JavaScript values, and checks the result against the shared
portable domain. The configured parser already decodes implicit date- and
timestamp-shaped scalars as strings, so softschema does not apply a separate lexical
rejection or timestamp constructor.

Before parsing, `checkPortableText` rejects the raw characters the two engines read
differently, the same preflight Python runs, and `checkDirectives` admits only
`%YAML 1.2` and `%TAG`. The checks over the parsed tree then refuse what ruamel would
read differently or refuse: a tab in a plain scalar or block spacing, a glued flow
indicator, a number form outside the YAML 1.2 core schema, a long or multi-line implicit
flow-mapping key, spaces past an explicit block-scalar indentation indicator, an entry
the `yaml` package would compose with content left out, and nesting past 64 collections.
Duplicate keys are found in one pass with a set per mapping, with `uniqueKeys: false`
passed to the parser, because the `yaml` package’s own check compares each key with
every earlier key and is quadratic in a mapping’s width.
The `yaml` package is pure JavaScript, so the reader gives the same results under Node
and Bun at similar speed, and it has no separate JSON path: JSON-syntax text is parsed
as YAML like any other.

Host-native JavaScript objects are outside the portable domain and are rejected when
programmatic field metadata is checked.
Arrays, plain objects, and null-prototype objects remain portable; values such as
`Date`, `Map`, `Set`, `RegExp`, `Error`, `URL`, and class instances do not silently
collapse to empty JSON objects.
For semantic validation of portable temporal strings, use `z.iso.date()`,
`z.iso.datetime()`, `z.iso.time()`, or `z.iso.duration()`. `z.date()` and
`z.coerce.date()` produce JavaScript `Date` values and cannot represent the package’s
portable artifact boundary or compile to its JSON Schema output.

These Zod schemas define their own accepted string spellings and are not semantic
equivalents of Pydantic’s temporal types.
Cross-runtime projects that need identical semantic acceptance must align and test model
validators in both implementations.

Zod emits intrinsic regex patterns when its ISO temporal schemas are converted to JSON
Schema, while Pydantic emits only a format annotation.
The compiler’s `toJSONSchema` override identifies `z.ZodISODate`, `z.ZodISODateTime`,
`z.ZodISOTime`, and `z.ZodISODuration` nodes through their public classic-schema
`def.pattern` and removes the intrinsic pattern before canonicalization.
An authored `z.string().regex(...)` pattern remains intact, including when its metadata
also declares a date format.

Zod 4.5 and later also rewrite a union of bare type branches, which is what
`.nullable()` and a union of plain primitives produce, from
`anyOf: [{type: "string"}, {type: "null"}]` to `type: ["string", "null"]`. Pydantic
emits the `anyOf` form, so the compiler expands every `type` array in a subschema
position back into ordered `anyOf` branches before canonicalization.
Zod creates a `type` array only through that rewrite, so the expansion changes nothing
else.

Zod 4.6 also writes the name of its `.startsWith()`, `.endsWith()`, and `.includes()`
checks (`starts_with`, `ends_with`, and `includes`) as the string’s `format`, replacing
any format an earlier check wrote.
Those names are not formats: the emitted `pattern` already carries each constraint.
The `toJSONSchema` override removes the name and restores the format Zod derives from
the schema’s other checks, which leaves the `pattern`-only form a Pydantic
`Field(pattern=...)` emits.
An authored `.meta({ format })` is kept whatever its name, and every other string
`format` is left as Zod writes it.

Zod 4.6 lists a `.catch()` field in `required`, because its inner type is required,
although Zod’s runtime fills an absent key with the catch value.
Its Pydantic mirror is a defaulted field, so the override removes such a field from an
object’s `required`, including behind a `z.preprocess()` transform.
For the same reason it drops `required` from a record whose value has a `.catch()`,
since a Pydantic `dict` never requires its keys, and it restores the catch value as
`default` where Zod 4.6 dropped it because the caught type transforms.
A tuple element with a `.catch()` keeps counting toward `minItems`, as an element of
Pydantic’s `tuple[...]` does.
Every `.default()`, `.prefault()`, `.catch()`, and authored `default` value is checked
before Zod’s final JSON copy, which would turn NaN or ±Infinity into `null`: a
non-finite number or a BigInt fails compilation, as it does in Python.

Zod 4.4 and 4.6 also drop the value of a `.default()` over a type that transforms, as in
`z.string().transform(f).default("x")` or a `.default()` over `z.preprocess()`. Its
Pydantic mirror, a defaulted field with an `AfterValidator` or `BeforeValidator`, keeps
its `default`, so the override restores that value as it does a catch value.
Zod drops an authored `.meta({ default })` or `.meta({ examples })` the same way, and
the Pydantic mirror (`Field(examples=[...])` or `json_schema_extra`) keeps it, so the
override restores those too.
A schema’s own value wins over one it inherits from a transforming inner type, as it
does without a transform.
Only a key Zod dropped is restored: one that is absent, or that holds a value inherited
from a transforming inner type.
A key Zod kept is left as Zod wrote it, so a schema without a transform keeps the
`default` and `examples` Zod writes.
Zod also leaves a key out of a `$ref` node when the entry the node refers to carries the
same value, which only the finished `$defs` shows.
A dropped key on a `$ref` node is therefore settled after compilation: it is left out
when the first entry along the `$ref` chain that has the key carries the same value.
Zod compares only the entry a node refers to directly and the entry of the schema it was
cloned from. So where it writes a `default` or `examples` beside a `$ref` whose chain
already carries the same value (an alias, a wrapper between the field and its `$ref`, or
a second `.describe()` or `.meta()` clone), the transforming twin leaves that value out.
The two validate alike, and such shapes have no Pydantic mirror.
`test/compile-digests.test.ts` pins both behaviors over a corpus of shapes.

A closed `z.tuple([...])` emits `items: false` beside a `maxItems` that already rejects
every element past `prefixItems`. Pydantic’s `tuple[...]` omits it, so the compiler
drops `items: false` whenever `maxItems` is at most the number of `prefixItems`; a rest
tuple keeps its `items` schema.
An empty tuple also drops `prefixItems: []`, and `z.tuple([])` spells out `minItems: 0`,
matching `tuple[()]`. The compiler also drops `type: "string"` from a record’s key
schema, which every JSON key satisfies and Pydantic never emits there.

Zod ISO datetime options such as offset, local-time, and precision affect semantic
validation but are not represented in the canonical compiled schema or `schema_sha256`.
The digest proves structural parity; it does not prove identical semantic accept sets.

Ajv runs with `validateFormats: false`, matching JSON Schema Draft 2020-12’s default
Format-Annotation vocabulary and the Python runtime.
Calendar-aware rejection belongs in the Zod semantic model; an explicit portable
`pattern` remains a structural assertion.
`validateValues` accepts already-extracted host data and does not parse or normalize it
as YAML.

## Checked Enforced Profile

When `status` is `enforced` and a structural schema is bound, Ajv applies the checked
undeclared-property policy described below.
Without a structural schema, `validateArtifact` runs Zod only when the call supplies a
`semanticModel`, and then reports structural validation as skipped with
`inferred_via_model`. A `Contract.model` label alone supplies no validator.
`validateValues` runs a supplied Zod schema and leaves its unrequested structural result
successful. If the call supplies neither a schema nor a semantic model, artifact
validation is metadata-only and reports `no_schema`. `status` does not synthesize JSON
Schema or change whether a Zod object strips, passes through, or rejects unknown keys.

Before Ajv compilation, `prepareSchemaGraph` checks the root and every supplied resource
as one offline graph.
It validates the Draft 2020-12 schemas and portable regular expressions, indexes URI
identities, resolves the supported static `$ref` forms, and rejects undeclared
properties at each object location where annotation flow makes the overlay safe.
A property is undeclared when no successful applicable schema evaluates its value at
that location. Reusable definitions and resources stay open; structured reference
application sites receive the rule independently.
Structured `items` and disjoint `prefixItems`/`items` also receive it independently,
while `contains` remains a matcher.
Sibling child evaluators and context-sensitive composition references are refused when
independently inserting that rejection rule could change authored semantics.
Caller-constructed graphs that reuse one object at several schema locations return
`schema_invalid/shared_subschema`. Unsupported topologies return a structured
`enforcement_unsupported` record rather than a document verdict produced by a partial
rewrite. The normative rules, reference boundary, and reason codes are in the spec’s
[support matrix](softschema-spec.md#support-matrix).

The overlay is validation-time only and does not affect the compiled schema or
`schema_sha256`. `validateStructural` accepts supplied `resources`, and `validateValues`
accepts both `status` and `resources`. Calls with resources bypass the
compiled-validator cache because the graph is neither cheap nor safe to identify by the
root schema alone. Before returning a cache hit for an enforced call, graph preparation
and the `shared_subschema` check run again: shared in-memory identity is not represented
by the content-addressed cache key.

## Library API Parity

Names are idiomatic per language; result meaning, verdicts for the checked profile,
error `kind`s, and warning codes are identical.
Native engines may emit different structural record sets only for deviations pinned
explicitly in the shared vectors.

The [Collection Design](softschema-collection-design.md) covers the shared eager scanner
and the proposed optional library operations for large trees.

| Python | TypeScript | Notes |
| --- | --- | --- |
| `validate_artifact` | `validateArtifact` | same result fields, `outcome`, per-layer `execution`, error kinds, and warnings; `require=` ↔ `require` option |
| `load_artifact` | `loadArtifact` | strict consuming call: returns the payload values, raises/throws `ArtifactInvalidError` on anything short of valid, with the result attached; accepts the same `require` |
| `validate_values` | `validateValues` | combined structural and semantic on a values mapping; both accept `status`, offline `resources`, and `require` |
| `validate_structural` | `validateStructural` | jsonschema ↔ Ajv; shared record shape and meaning, with pinned native-engine deviations |
| `clear_validator_cache` | `clearValidatorCache` | drop memoized compiled validators; both cache on schema content, keyed with the enforced overlay, and skip the cache when `resources` are supplied |
| `validate_semantic` | `validateSemantic` | Pydantic ↔ Zod; errors impl-specific |
| `compile_model` | `compileSchema` | content-identical canonical compiled schema, equal `schema_sha256` |
| `Contracts` | `Contracts` | `register`/`resolve`/`all`; dup-id error |
| `SchemaView` / `FieldInfo` | `SchemaView` / `FieldInfo` | same navigation and filters |
| `scan_collection` | `scanCollection` | same eager scan semantics and shared CLI summary, with runtime-local snapshot formats |
| `scan_collection_reader` | `scanCollectionReader` | same synchronous [reader contract](softschema-collection-design.md#reader-contract), opaque file fingerprints, and incomplete-discovery semantics |
| `SoftField` | `softField` | same emitted `x-softschema` block and omit-empty rules |
| `parse_schema_metadata` | `parseSchemaMetadata` | same accepted shapes and errors |
| `SchemaMetadata` | `SchemaMetadata` | quartet: `contract_id`/`schema_ref`/`envelope`/`status` (Python); `contractId`/`schema`/`envelope`/`status` (TS); serialized as `{contract, envelope, schema, status}` |
| `_resolve_metadata_schema` | `resolveMetadataSchema` | bounded relative-path resolution from document directory + cwd |
| `repair_artifact` | `repairArtifact` | byte-identical repaired output; same records |
| `conform_artifact` | `conformArtifact` | same structural source; the model source is Pydantic ↔ Zod and per-language |
| `repair_and_validate_artifact` | `repairAndValidateArtifact` | same escalating pass, same single write, same `repairs` list |
| `resolve_bound_schema` | `resolveBoundSchema` | the one answer to which schema an artifact is judged against, shared by validation and repair |
| `regenerate` | `regenerate` | byte-identical marker bodies |
| `GeneratedSection` | `GeneratedSection` | parsed marker with `kind`, `schema`, `pointer` |
| `WarningCode` (`document-*`) | `WarningCode` union | same codes |
| `ValidationExecution` | `ValidationExecution` | same three execution-state definitions on each layer |
| `yaml_parser_mode` | none | Python only: whether ruamel’s optional C parser is in use (`doctor` reports it as `yaml_parser`, with `yaml_parser_reason`); results are identical either way, and TypeScript always parses with `yaml` |

## Result Shape and CLI Output

`validateArtifact` returns the portable fields `contract`, `contract_id`,
`document_metadata`, `outcome`, `path`, `profile`, `repairs`, `semantic`, `status`,
`structural`, `values`, and `warnings`. Each structural and semantic record requires
`execution`: `not_run`, `completed`, or `errored`, per the
[execution contract](softschema-spec.md#reporting-validation-execution).
`status` is the effective mode; each layer’s `ok` and errors describe its own verdict.
The JSON shape retains both checks when a schema accepts and a model rejects.

`Contract.model` is a descriptive label.
Only the actual `semanticModel` passed to `validateArtifact` invokes Zod: a label
without a validator reports semantic `not_run`, and a validator without a label records
its completed verdict.
Existing skip-reason strings remain for compatibility and must not be interpreted as
execution evidence.
Ajv compilation errors are `not_run`; exceptions after invocation are
`errored` under the existing structural error contract.
Unexpected semantic callback errors propagate.
Old serialized layer records without execution fields have unknown execution.

The `require` option of `validateArtifact`, `loadArtifact`, and `validateValues` takes
`"structural"` and `"semantic"`, per the spec’s
[required checks](softschema-spec.md#required-checks).
Each required layer whose `execution` is not `completed` becomes `ok: false` with a
`check_not_completed` error appended, and the artifact result recomputes `outcome` and
its non-enumerable `ok`, so `loadArtifact` throws `ArtifactInvalidError`. An omitted or
empty requirement returns the original result object.
An unknown layer name throws before validation starts.
The CLI exposes the requirement as a repeatable `validate --require structural|semantic`
and reports an unknown value as a usage error (exit `2`).

Structural errors use engine-neutral records
`{ kind, code, path, property?, validator, validator_value, value, message }`, sorted by
`(path, validator, property)`. `property` is present for missing and undeclared-field
records, with one record per affected field.
Library results use `valid` / `invalid` / `input_error`. Which failures reach a caller
as a result and which as an error follows from the command invoked, not from which
options it was given.
`validate` reads: it refuses an artifact it cannot open with a one-line stderr message
and exit `2`, whether or not a contract was named.
`repair` checks: an unreadable artifact is its ordinary input, so the failure comes back
as a record in the result at exit `1`, under no contract when the document declares none
legibly. Readable results map to exits `0` or `1` on both.
Cross-runtime tests compare JSON structurally; deterministic pretty printing is local
presentation, not a byte-level wire contract.

`normalizeAjvError()` reads `error.schema`/`error.data` (ajv runs with `verbose: true`),
the analogues of jsonschema’s `validator_value`/`instance`, and extracts Ajv’s affected
property detail into the shared `property` field.
It decodes each JSON Pointer against the validated instance so array positions in `path`
are numbers while numeric-looking object keys remain strings, matching Python.
Two ajv shapes are then normalized: `collapseUndeclaredProperties()` keeps one record
per object path and affected property for the `undeclared_property` code, and
`dropConditionalWrappers()` removes the `if` record Ajv adds alongside a failed
conditional’s real cause, which jsonschema never emits.
`code` is a pure function of `validator`, computed in the same shared layer as the
message table so the engines cannot drift.

The checked profile guarantees equal validation verdicts in Python and TypeScript.
It does not claim that arbitrary `jsonschema` and Ajv schemas produce the same native
error-record set. The few accepted record-set differences are exact, named entries in
`tests/vectors/hardening.yaml`’s `engine_deviations`; drift on either runtime still
fails. For field repair, the stable match surface is `{kind, code, path, property}`.
`validator`, `validator_value`, and `value` remain diagnostic details.

Values are restricted to the shared portable domain.
JSON object key order and runtime-native number spelling are not semantic; canonical
byte encoding is reserved for the compiled-schema digest.

## Toolchain

bun (runtime and package manager), `bunup` (build), `bun test` (unit), `biome` (lint and
format), `tsc --noEmit` (types).
Dependencies: `zod` (`^4.6.6`), `yaml`, `commander`, `ajv` (`ajv/dist/2020`), and
`atomically`. The shared `tests/golden/` corpus runs against this CLI via
`SOFTSCHEMA_IMPL=ts`.

## Packaging

`bunup` builds two entrypoints from `src/index.ts` (the library barrel) and `src/cli.ts`
(the executable). Two packaging decisions keep the library importable; both are guarded
by `test/library-entrypoint.test.ts`:

- **No `"sideEffects": false`.** On a pure re-export barrel, that hint makes Bun’s
  bundler tree-shake the re-exported implementations out of `dist/index.js` while
  leaving the `export { ... }` names, so `import { validateArtifact } from "softschema"`
  throws `SyntaxError: Export 'X' is not defined`. Without the hint, `index.js` and
  `cli.js` share one chunk and every public symbol resolves.
  Do not re-add the flag.
- **ESM-safe entrypoint check.** `cli.ts` runs the CLI only when it is the process
  entrypoint, detected by comparing `pathToFileURL(realpathSync(process.argv[1])).href`
  with `import.meta.url`. `import.meta.main` is a Bun-only global that the bundler
  lowers to an always-true CommonJS check, which would run the CLI on a plain `import`.
  `realpathSync` resolves the symlink that npm/npx install for the bin.

<!-- This document follows common-doc-guidelines.md.
See github.com/jlevy/practical-prose and review guidelines before editing.
-->
