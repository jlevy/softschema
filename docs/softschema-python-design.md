# softschema Python Design

The broader soft schema practice is explained in [softschema Guide](softschema-guide.md)
and specified in [softschema Spec](softschema-spec.md).

This document covers the Python package that implements the Markdown/YAML validation
slice of that practice.
It is the Python-specific design reference; the guide and spec remain language neutral.

`softschema` owns Python contracts for schema-bound Markdown and YAML artifacts.
Host packages own process orchestration, plugin loading, browser views, repair loops,
provider adapters, and domain models.

The package does not model process graphs or emit structure reports.
A host framework may build those reports by walking its own workflows and resolving
`Contract` objects, but that report shape is application-specific and stays outside the
core package.

## Public Modules

| Module | Purpose |
| --- | --- |
| `softschema.models` | Contract, metadata, status, profile, and warning models |
| `softschema.collection` | Bounded filesystem and caller-owned reader scans; see [Collection Design](softschema-collection-design.md#reader-contract) |
| `softschema.registry` | In-memory collection that resolves contracts by id |
| `softschema.validate` | Envelope resolution, structural validation, semantic validation, and artifact validation |
| `softschema.canonicalize` | Canonical JSON Schema profile shared with the TypeScript port |
| `softschema.enforcement` | Checked enforced-profile analysis and offline schema-resource graph preparation |
| `softschema.errors` | Engine-neutral structural error records and message templates |
| `softschema.compile` | Pydantic-to-JSON-Schema compilation |
| `softschema.cli` | Small command-line wrapper over the library |

The package root re-exports the common API:

```python
from softschema import Contract, Contracts, compile_model, validate_artifact
```

## Documentation Structure

The docs have two primary entry points:

| Document | Purpose |
| --- | --- |
| [softschema Guide](softschema-guide.md) | Standalone conceptual reference for humans and agents |
| [softschema Spec](softschema-spec.md) | Exact language-neutral artifact format |

The root README is a short subset of the guide.
It should orient a new visitor, show the main example, and point to the guide and spec
rather than repeating their content.

Template workflow docs keep template names: [development.md](development.md),
[installation.md](installation.md), and [publishing.md](publishing.md).
Package design details live in this document unless they grow large enough to justify a
separate reference.

`AGENTS.md` and `skills/softschema/SKILL.md` point agents to the guide first, then the
spec, then the example.
This keeps the agent entry points short while making the repo usable as a transferable
skill.

The CLI also bundles those docs and examples:

```bash
softschema docs --list
softschema docs --list --json
softschema docs guide
softschema docs spec
softschema docs example-artifact
softschema skill --brief
```

This follows the CLI-as-skill pattern: a short skill file can tell an agent which
command to run, and the CLI can print progressively larger reference material only when
needed. Example files remain copyable references.
The CLI does not include an `init-example` or other scaffolding command in the first
release.

## Contract Semantics

A `Contract` carries everything the validator needs to handle one artifact contract:

- `id`: stable contract id
- `model`: optional Pydantic model for semantic validation
- `envelope_key`: expected top-level payload key for normal artifacts
- `status`: `soft`, `permissive`, or `enforced`
- `profile`: storage profile such as `frontmatter-md` or `pure-yaml`
- `schema_path`: optional compiled JSON Schema

`Contracts` holds a collection of registered contracts, keyed by `id`. It does not
expose aliases, compatibility maps, or incremental registration helpers.

`SchemaMetadata` represents the document-level `softschema:` block (the self-description
quartet). Fields:

- `contract_id` (alias `contract`): the contract ID (required).
- `schema_ref` (alias `schema`): optional relative path to the compiled schema.
- `envelope`: optional declared envelope key.
- `status`: optional validation strictness (`soft`, `permissive`, `enforced`).

Serialized as `{contract, envelope, schema, status}` (the alias names).
`parse_schema_metadata` accepts both the compact string form (contract ID only) and the
expanded mapping.

## CLI Resolution

The CLI reads `softschema.contract`, `softschema.status`, and a single top-level
envelope key from the artifact by default.
`--contract`, `--status`, and `--envelope` are override and disambiguation flags.

**Profile resolution**: `--profile` flag > a `*.yaml`/`*.yml` file name > a fenceless
document whose root mapping carries a `softschema:` block > `frontmatter-md`. The name
is checked before the fence because a YAML document may open with the `---`
document-start marker, which the frontmatter reader would otherwise scan as a fence.
The content check requires the metadata block, so prose that happens to parse as YAML
stays `frontmatter-md` and still reports `no_frontmatter`. `validate` and `inspect`
resolve the profile identically, so the two never disagree about what a given file is.

**Schema precedence** (host over document): `--schema` flag > registry
`Contract.schema_path` (library only) > `softschema.schema` (document metadata) >
metadata-only (no structural validation).

**Envelope precedence**: `--envelope` flag > registry `envelope_key` >
`softschema.envelope` (document metadata) > single-key inference (the single
non-`softschema` top-level key; zero or several candidates are rejected as
`envelope_missing` / `envelope_ambiguous`). Inference and ambiguity rejection are
`frontmatter-md` only: the spec exempts `pure-yaml`, where an undesignated envelope
means the whole root minus the metadata block is the payload.

Document-declared `schema` paths are relative-only, resolved from the document’s
directory, bounded to the document directory and the current working directory.
Absolute paths and paths that escape both bounds are rejected as `schema_missing`.
Absolute paths require `--schema`.

Without `--model` or `--schema`, and when neither the registry nor the document binds a
schema, `validate` performs a metadata-only check: the frontmatter parses, the
`softschema:` block is well-formed (unknown keys and a malformed contract are errors),
and the envelope resolves; the structural and semantic layers are reported as skipped.
This makes the CLI useful from the `soft` stage, before any schema or model exists.
Passing `--model` or `--schema` adds the corresponding validation layers.

`softschema docs` and `softschema skill` are informational commands.
They print bundled Markdown resources to stdout so agents in installed environments can
discover the guide, spec, skill, and copyable examples without knowing the source
checkout layout. `softschema docs --list --json` exposes the same topic directory as
structured data for automation.

## Validation

The artifact format is language neutral.
The Python package validates at two layers:

- Structural validation with a compiled JSON Schema YAML file
- Semantic validation with a Pydantic model

Pydantic can express Python-only invariants.
JSON Schema carries the portable structural subset that another implementation can
reuse.

```python
from pathlib import Path

from softschema import Contract, SchemaStatus, validate_artifact

contract = Contract(
    id="example.movies:MoviePage/v1",
    model=MoviePage,
    schema_path=Path("examples/movie_page/movie-page.schema.yaml"),
    envelope_key="movie",
    status=SchemaStatus.enforced,
)

result = validate_artifact("examples/movie_page/spirited-away.md", contract=contract)
```

Validation fails on malformed frontmatter, invalid `softschema:` metadata, missing
envelopes, missing compiled schemas, JSON Schema errors, and Pydantic errors.

When the contract’s status is `enforced` and a structural schema is bound, the validator
checks the root and every supplied resource, prepares them as one offline graph, and
applies the checked undeclared-property rules in `softschema.enforcement`. At each
supported object location, it rejects a present property whose value is not evaluated by
any successful applicable schema.
Simple object sites use `additionalProperties`; composed and referenced sites use
`unevaluatedProperties`; reusable definitions stay open; and unsupported topologies
return a structured `enforcement_unsupported` error.
Structured `items` and disjoint `prefixItems`/`items` receive the rule independently,
while `contains` remains a matcher.
Sibling child evaluators and context-sensitive composition references are refused when
independently inserting that rejection rule could change authored semantics.
Caller-constructed graphs that reuse one mapping object at several schema locations
return `schema_invalid/shared_subschema`. The normative behavior and reason codes are in
the spec’s [support matrix](softschema-spec.md#support-matrix).
The overlay is validation-time only; compiled schemas never change.

`validate_structural` exposes the same behavior through `strict_extras=True` and accepts
an optional `resources` mapping.
`validate_values` accepts `status` and `resources`, so already-extracted values use the
same boundary policy.
Without a structural schema, an artifact with a Pydantic model preserves the existing
semantic-only path and reports structural validation as skipped with
`inferred_via_model`. A model-only `validate_values` call likewise runs Pydantic and
leaves the unrequested structural result successful.
If neither schema nor model is bound, artifact validation is metadata-only and reports
`no_schema`. `status` does not synthesize a schema or change the model’s `extra`
configuration.

Compiling a schema is a pure function of the schema text and `strict_extras`, so
`validate_structural` memoizes it rather than reparsing and recompiling on every call.
The cache is keyed on the schema text itself, not on the file’s path or stat, so a
regenerated schema can never be served from a stale entry and identical bytes at two
paths share one entry.
Validation that passes `resources` builds a fresh validator, because that mapping is
neither hashable nor cheap to fingerprint, and compile failures are not cached.
`clear_validator_cache` drops every entry, for a long-lived process that regenerates
compiled schemas in place; ordinary callers never need it.

There are two public entry points: `validate_artifact` (above) for Markdown/YAML
documents, and `validate_values` for an already-extracted mapping (a body-form runtime,
a structured-output adapter, a fixture).
`load_artifact` wraps the first for consuming code: it returns the payload values and
raises `ArtifactInvalidError` on anything short of valid, with the whole result
attached. Use it where the artifact has already been validated once and invalidity is
exceptional. `validate_artifact` returns `values=None` on failure, so a consumer that
forgets to check `outcome` gets `None` where it expected a mapping and fails later,
naming neither the artifact nor the reason.
The envelope is resolved directly from the document: an explicit `envelope_key`, or the
single non-`softschema` top-level key when none is given (zero or several candidates are
rejected as `envelope_missing` / `envelope_ambiguous`, per the spec).
`infer_envelope_key` and `EnvelopeAmbiguityError` expose the same inference to callers,
and the CLI’s `--envelope` handling delegates to them.
There is no separate value-path resolver.
A relative `schema_path` is resolved against only the document directory and the current
working directory, so resolution is predictable and never binds to an unrelated compiled
schema in a parent directory.

### Portable YAML Parsing

`softschema._portable` owns frontmatter and pure-YAML value decoding after the document
boundary has been identified.
It preflights parser events for limits and unsupported YAML features, then checks the
constructed result against the JSON-compatible portable domain defined by the spec.

A document whose text is strict JSON is read with the standard library `json` module
instead, when ruamel is known to read that text to an identical value.
ruamel without its optional C extension is pure Python, so for a large JSON artifact the
YAML parse otherwise costs far more than the schema validation itself.
The JSON path is an optimization, not a second dialect: a JSON document still means what
YAML 1.2 says it means.
Every text on which the two can disagree goes to ruamel unchanged: duplicate keys, `NaN`
and `Infinity` (plain-scalar strings in YAML), a `<<` key, escaped surrogates, raw
characters ruamel rejects or treats as line breaks, tabs outside the root collection,
keys past YAML’s 1024-character implicit-key limit or with a line break before their
colon, and nesting past the depth limit.
Both paths finish with the same portable-value check, so values, types, key order, and
error codes and messages do not depend on which one ran.
The JSON path is compared with pure-Python ruamel, and it stays valid when ruamel’s C
extension is installed, because the ruamel path then still reads every text as pure
ruamel does. Its guards were derived from ruamel’s reader, scanner and resolver at 0.18
and 0.19 (`CHECKED_RUAMEL_VERSIONS`), so a later ruamel release turns the path off until
the comparison is rerun; that costs only speed.

ruamel’s optional C extension (`ruamel.yaml.clib`) is libyaml, a YAML 1.1 scanner and
parser; ruamel’s constructor and resolver stay in Python either way.
softschema uses it when ruamel’s `YAML()` parser comes from `ruamel.yaml.clib`
(`CHECKED_C_PARSER_MODULES`) and is the libyaml build the guards below were derived for
(`CHECKED_LIBYAML_VERSION`, on a ruamel release inside `CHECKED_RUAMEL_VERSIONS`), and
pure ruamel stays the definition of every result: `yaml_parser_mode()` reports
`"c-first"` then, and `"pure"` when the extension is absent, is another build (such as
`ruamel.yaml.clibz`, which bundles the same libyaml but is never admitted), runs on a
ruamel release outside the checked range, or `SOFTSCHEMA_PURE_YAML` is set to anything
but empty or `0`. `softschema doctor` reports the same with the reason from
`yaml_parser_reason()`, which also says when clibz is installed but unused.
On ordinary documents libyaml reads exactly what pure ruamel reads, several times
faster. Where the two differ, libyaml usually rejects what pure ruamel accepts (a URL
inside a flow sequence, a reserved directive) or words the error differently, so any
exception from the C attempt, including the preflight and the portable-value check,
discards it and pure ruamel reads the text again.
The fallback cannot catch the opposite direction, libyaml accepting a text pure ruamel
rejects or reading a different value, so texts with any shape where that was found go to
pure ruamel directly: a tab anywhere, NEL, LS, PS or a byte order mark, a line starting
with `%` (libyaml ignores `%YAML 1.1` when resolving values), a block scalar header with
a comment and no space or followed by a line of only spaces, a document that is a block
scalar, a colon after a space, line break or quote and before anything but a space or
line break (libyaml reads `["a":1]` and `[? a #c` + newline + `:x]` as mappings, YAML
1.2 does not), and a document end marker (libyaml skips a second `...`). The shapes were
found by comparing the two parsers over every text of up to four characters, templates,
generated and mutated documents, and every Basic Multilingual Plane code point, and
`test_c_parser.py` compares C-first, forced pure, and a process without the extension on
each of them. The guards run in linear time: each is a substring test or one pass whose
regex uses possessive quantifiers, and the space-line check visits each line of only
spaces once and looks back only as far as the line before it, so a block scalar with
thousands of indented blank lines costs one short step per line.
`test_c_parser.py` pins the routing of adversarial inputs such as a long `#` banner
comment, thousands of `| #` on one line and a hundred thousand space-only lines, counts
the characters the space-line loop hands to `rfind` and the header search (a
deterministic bound of three per character of text, so the gate cannot flake on a shared
runner), and times the guard’s growth over a hundredfold input in the `slow` tier, where
a quadratic would cost a hundred times the linear ratio.
softschema’s routed list is shorter than the one frontmatter-format uses for the same
idea, and that is sufficient only because of softschema’s portable domain: the other
shapes on which libyaml reads a value pure ruamel rejects (`[? ]]`, `&a: 1`, `k: !`) all
give libyaml a reading with an anchor, a tag or a non-string key, which the event
preflight (`yaml_alias`, `yaml_custom_tag`) or the portable-value check
(`yaml_non_string_key`) raises on, so the C attempt falls back.
If the portable domain ever admits anchors, tags or non-string keys, the routed list
must grow to cover them.
The differential search behind the guards is `devtools/yaml_parser_fuzz.py`; rerun it
after any ruamel or `ruamel.yaml.clib` bump before widening either checked range.
`compile` writes the schema through ruamel’s pure-Python emitter whether or not the
extension is installed, because libyaml’s emitter escapes astral characters and breaks
long lines differently.

ruamel.yaml normally constructs implicit date- and timestamp-shaped scalars as Python
`date` and `datetime` objects.
The softschema parser assigns a private `SafeConstructor` subclass that returns the
decoded scalar content for the timestamp tag.
The override is registered on the subclass, not through a `YAML` instance, because an
instance registration mutates inherited constructor state and changes unrelated
ruamel.yaml consumers in the same process.
Parsed dates therefore remain strings without timezone normalization or fractional
precision loss.

The constructed-value guard still rejects host-native `date` and `datetime` objects that
reach an internal portable metadata path.
`validate_values` accepts already-extracted host data and does not parse or normalize it
as YAML.

`read_frontmatter_doc` and `read_yaml_doc` are the public decoders, exported so a caller
that wants to parse an artifact once and pass the root to `validate_artifact` as
`document` gets the same portable decoding the disk path applies.
A supplied `document` is trusted, so it is the caller’s only way to stay equivalent: a
root decoded by ruamel or PyYAML directly keeps none of these rules.

Structural validation constructs `Draft202012Validator` without a `FormatChecker`. This
preserves the canonical profile’s annotation-only treatment of `format`; a portable
`pattern` remains an ordinary structural assertion.

### Engine-Neutral Structural Errors

Structural validation runs through `jsonschema`, but the error records it returns are
synthesized by softschema, not passed through from the library.
Each violation becomes
`{kind: "schema_violation", code, path, property?, validator, validator_value, value, message}`
where `message` comes from a shared template keyed on the JSON Schema keyword
(`softschema.errors`). Missing and undeclared-field records carry `property`, with one
record per affected field.
Missing required fields are derived from the structured `required` array and instance.
The `unevaluatedProperties` message remains jsonschema’s only per-field source, so its
current aggregate message shape has explicit canary coverage.
Records are sorted by `(path, validator, property)`. The TypeScript port returns the
same verdict and structured meaning through Ajv; exact record-set differences are
allowed only when pinned in the shared vectors as documented engine deviations.
Semantic model errors remain implementation-specific.

For field repair, match `{kind, code, path, property}`. `validator`, `validator_value`,
and `value` name engine mechanisms and diagnostic context rather than the stable repair
category.

`ArtifactValidationResult.outcome` is the stable boundary discriminator: `valid`,
`invalid`, or `input_error`. Ordinary validation failures return this structured result;
unexpected model callback exceptions propagate.
Which failures reach a caller as a result and which as an error follows from the command
invoked, not from which options it was given.
`validate` reads: it refuses an artifact it cannot open with a one-line stderr message
and exit `2`, whether or not a contract was named.
`repair` checks: an unreadable artifact is its ordinary input, so the failure comes back
as a record in the result at exit `1`, under no contract when the document declares none
legibly. Readable results map to exits `0` or `1` on both.

`StructuralResult.execution` and `SemanticResult.execution` independently report
`not_run`, `completed`, or `errored`, per the spec’s
[execution contract](softschema-spec.md#reporting-validation-execution).
The exported `ValidationExecution` alias uses plain strings.
Both frozen dataclasses require `execution` as a keyword-only constructor argument,
including hand-built fixtures.
No default may invent historical evidence.

`completed` means the layer returned a verdict; `ok` distinguishes pass from rejection.
A schema preparation failure is `not_run`. Preparation resolves every `$ref` that
evaluation could reach (`_check_references`), because jsonschema would otherwise resolve
a reference lazily and accept a payload that never reaches a dangling one, where Ajv
refuses the schema while compiling; an unresolvable reference is therefore `not_run`
with `schema_invalid` in both runtimes.
The walk follows the applicators both engines evaluate (the spec’s reach rule), enters a
structurally reached `$id` but not a `lookup()` target’s, skips definitions and
annotations neither engine evaluates, and leaves out the subschemas Ajv compiles nothing
for: an inert or impossible `contains`, `unevaluatedProperties` beside
`additionalProperties`, and `unevaluatedItems` beside `items` or a compiled `contains`.
`_check_dialect` refuses, before either engine runs, a `$schema` other than the
canonical 2020-12 URI and the keywords only Ajv honors (`dependencies`, `nullable`,
`$recursiveRef`, `$recursiveAnchor`); `_check_identities` holds the root `$id`, every
nested `$id`, and each supplied resource’s `$id` or key to the identity grammar in
`softschema._identity`, which `compile_model` applies to `schema_id` as well.
The engine differences that remain on degenerate schemas are pinned per runtime in the
`engine_deviations` list of the shared execution vectors.
An error raised during `iter_errors` itself is `errored` with the existing structural
error. Unexpected semantic callback exceptions propagate, so there is no returned result
to mark completed. `validate_values`, artifact validation, and repair share these
records. Older serialized records without this field have unknown execution and must not
be backfilled from skip reasons or a successful outcome.

`validate_artifact`, `load_artifact`, and `validate_values` accept
`require: Collection[Literal["structural", "semantic"]] = ()`, per the spec’s
[required checks](softschema-spec.md#required-checks).
Each required layer whose `execution` is not `completed` is rebuilt with
`dataclasses.replace` as `ok=False` with a `check_not_completed` error appended, and the
artifact result recomputes `outcome` from the new records, so `load_artifact` raises
`ArtifactInvalidError`. The empty default returns the original result object.
An unknown layer name raises `ValueError` before validation starts.
The CLI exposes the requirement as a repeatable
`validate --require structural|semantic`.

### Alignment with `python-cli-patterns`

The CLI follows the house Python-CLI conventions: exit codes `0` success / `1`
validation failure or drift / `2` usage error; structured data to stdout and diagnostics
to stderr; the package version comes from `importlib.metadata` via
`uv-dynamic-versioning`. Exit `2` also covers an artifact `validate` cannot read, which
is a usage error by that command’s posture: it is the consuming-side gate, and an
artifact it cannot open is not a failing artifact.
`repair` takes the other posture and reports the same condition as a record at exit `1`.
Which one applies follows from the command, never from which other options were passed.
The package installs two console scripts, `softschema` and `softschema-py` (the latter
pairs with `softschema-ts` in the shared golden corpus).

### Skill Resource and Mirrors

`skills/softschema/SKILL.md` is the source skill.
An explicit install writes the selected generated copies:

```bash
softschema skill --install --scope project --agent portable --agent claude
```

Project scope writes `.agents/skills/softschema/SKILL.md` and/or
`.claude/skills/softschema/SKILL.md`; personal scope writes the corresponding agent
directory under the user home.
`--dry-run` previews without writing.

The project intentionally uses generated copies rather than symlinks because agent
discovery paths and package registries do not share one portable symlink model.
Full copies are also easier for users and agents to inspect after installation.
The mirrors carry a `DO NOT EDIT` marker after the skill’s frontmatter and are
regenerated from the source skill; the drift tests
(`packages/python/tests/test_skill_mirror_drift.py` and
`packages/typescript/test/mirror-drift.test.ts`) compare each committed mirror with the
install payload byte for byte.

When adding another agent target, extend `SKILL_INSTALL_TARGETS`, regenerate from the
source skill, and update the drift test for the new managed target.

## Warning Codes

Non-fatal advisory issues surface as `SchemaWarning` entries on
`ArtifactValidationResult.warnings`. Every code is enumerated in the public
`WarningCode` enum and uses the `document-*` prefix, so downstream consumers can filter
the family with a single check:

```python
from softschema import WarningCode

if any(w.code.startswith("document-") for w in result.warnings):
    ...
```

| Code | When it’s emitted |
| --- | --- |
| `document-contract-mismatch` | Document declares a `softschema.contract` that doesn’t match the registered contract’s `id`, and the validator is running in advisory metadata mode. In enforced mode (the default) this is a structural error instead, with kind `document_contract_mismatch`. |
| `document-status-mismatch` | Document declares a `softschema.status` that doesn’t match the contract’s status. Always advisory: the contract’s resolved status, not the document’s claim, governs validation (including the `enforced` strict-extras overlay). |
| `document-enforcement-not-applied` | The effective mode is `enforced`, payload extraction succeeded, and neither structural nor semantic validation completed. |
| `document-enforcement-via-model-only` | The effective mode is `enforced`, structural validation did not complete, and semantic validation completed. This includes a model run after schema preparation failed. |

A regression test (`tests/test_warning_codes.py`) holds the table to the enum: any new
emitted code that isn’t a `WarningCode` member fails CI.

### Structural Error Kinds

`StructuralResult.errors[*].kind` uses a separate `snake_case` namespace because errors
are blocking, not advisory.
The current kinds:

| Kind | Meaning |
| --- | --- |
| `artifact_unreadable` | The artifact cannot be opened. |
| `artifact_invalid_utf8` | The artifact is not valid UTF-8. |
| `yaml_parse_error` | YAML or frontmatter could not be parsed, or uses a construct the two YAML engines read differently: a raw control or line-separator character, a tab in a plain scalar or block spacing, a glued flow indicator, an under-indented flow continuation line, an over-long implicit key, or a directive other than `%YAML 1.2` and `%TAG`. |
| `yaml_unsupported_scalar` | A plain scalar only one engine reads as a number (`1_000`, `0b101`, `-0x10`, `.5e3`), or a lone surrogate. |
| `yaml_duplicate_key`, `yaml_alias`, `yaml_merge_key`, `yaml_custom_tag`, `yaml_non_string_key` | A duplicate key, an anchor or alias, a `<<` merge key, an explicit tag, or a non-string key. |
| `yaml_limit` | More than 64 simultaneously open collections. |
| `number_out_of_range` | An integer outside the safe range (`abs < 2^53`), or a non-finite number. |
| `number_negative_zero` | A negative zero, integer or float. |
| `no_frontmatter` | Frontmatter block is missing in a Markdown artifact. |
| `frontmatter_not_mapping` | Frontmatter parsed but is not a mapping at the top level. |
| `yaml_not_mapping` | Pure-YAML artifact root is not a mapping. |
| `contract_unknown` | No contract registered for the requested contract ID. |
| `envelope_mismatch` | The contract’s `envelope_key` is not present in the frontmatter. |
| `envelope_ambiguous` | No `envelope_key` and multiple top-level non-`softschema` keys; the envelope must be designated explicitly. |
| `envelope_missing` | No `envelope_key` and zero non-`softschema` top-level keys (frontmatter-md only). |
| `envelope_not_mapping` | The resolved envelope value is present but is not a mapping. |
| `document_softschema_invalid` | `softschema:` metadata block is malformed (unknown keys, bad shape, invalid `contract`). |
| `document_contract_mismatch` | Document’s `softschema.contract` does not match the registered contract’s `id` (enforced metadata mode). |
| `schema_missing` | A compiled schema is bound (a `schema_path` or `softschema.schema`) but the file does not exist, is unreadable, or fails bounded resolution (absolute path or path escaping the document directory and working directory). |
| `schema_invalid` | The bound file is not a valid compiled schema (for example a non-mapping YAML root). A `reason` names the class where one applies: `dialect`, `pattern`, `reference`, `resource_identity`, or `shared_subschema`. |
| `enforcement_unsupported` | The schema is valid Draft 2020-12, but its topology is outside the checked enforced profile; `reason` and `schema_path` identify the boundary. |
| `schema_violation` | A JSON Schema validation error (engine-neutral; see Engine-neutral structural errors above). |
| `check_not_completed` | A layer named in `require` did not complete. It carries `layer` and `execution` and is appended after existing errors; a required semantic layer receives the same record in `SemanticResult.errors`. |

Structural error kinds are stable but do not currently carry a public enum; treat them
as the documented surface and open an issue if a consumer needs a typed constant.

## Schema Generation

`softschema compile` emits JSON Schema as YAML:

```bash
softschema compile examples.movie_page.model:MoviePage \
  --contract example.movies:MoviePage/v1 \
  --out examples/movie_page/movie-page.schema.yaml
```

The emitted schema includes:

- `$schema` for JSON Schema 2020-12
- `$id` only when the separate optional `--schema-id` resource URI is supplied; compile
  refuses an id outside the identity grammar (`softschema._identity.check_root_id`, the
  check validation applies to a root `$id`)
- an `x-softschema` annotation block with `contract` and `schema_sha256` (a
  deterministic SHA-256 over the canonical JSON form of the schema).
  The block is deliberately language-neutral; it carries no `generated_from` provenance,
  since a Pydantic/Zod import path would leak the implementation and break the
  cross-language content identity and equal `schema_sha256`.

Before hashing and serialization, the raw `model_json_schema()` output is run through
`softschema.canonicalize.canonicalize_json_schema`, which preserves annotations,
normalizes an exact nullable `oneOf` to `anyOf`, sorts the set-like `required` array,
and removes only documented Zod/Pydantic representation differences.
This is the canonical JSON Schema profile: a schema compiled from a Pydantic model and
one compiled from the equivalent Zod schema converge to the same canonical schema
content with an equal `schema_sha256` (the hashed canonical JSON is byte-identical; the
YAML serialization bytes may differ).

This identity covers the structural contract only.
Pydantic coercion and other semantic model behavior that does not appear in JSON Schema
can change accepted values without changing the compiled sidecar or its digest.
Cross-runtime projects that require the same semantic accept set must align and test
their Pydantic and Zod validators.

`x-softschema` is annotation metadata, not a second validation language.
Implementation-specific invariants belong in Pydantic for Python and in Zod refinements
for the TypeScript package.

### Field Annotations (`SoftField`)

`SoftField` is a thin wrapper over Pydantic’s `Field` that records per-field authoring
metadata under `json_schema_extra`. The compiler propagates that block verbatim into the
compiled JSON Schema as a per-property `x-softschema:` block; the runtime never reads it
for validation.

`SoftField` is optional.
Reach for it per field, only when a specific downstream consumer reads a specific
metadata key. A model whose only consumer is `validate_artifact()` should stay on plain
`Field`; the metadata would land in the compiled schema with no reader.
Blanket-annotating every field with `SoftField` ahead of any consumer is per-field
clutter that never pays back.
The movie example annotates only `genres` (one field of ten) for that reason.

```python
from softschema import SoftField

genres: list[str] = SoftField(
    description="Genre labels for the film.",
    group="taxonomy",
    owner="agent",
    tier="constrained",
    instruction="Pick from the standard IMDb genre vocabulary; at least one.",
    min_length=1,
)
```

Recognized keys:

| Key | Type | Meaning |
| --- | --- | --- |
| `group` | `str` | Authoring group label; used to filter generated sections and to bucket QA. |
| `order` | `int` | Display order within a group. |
| `tier` | `hard_fact` / `constrained` / `narrative` | How rigorously reviewers and QA should treat the field. |
| `owner` | `agent` / `postprocess` / `system` / `human` | Who or what produces the value at runtime. Default `agent`. |
| `instruction` | `str` | Short directive aimed at the agent that fills the field. |
| `examples` | `list[Any]` | Example values for prompts and documentation. Omitted from the compiled schema when empty. |
| `aliases` | `dict[str, list[str]]` | Controlled-vocabulary repair table. Omitted when empty. |
| `repair` | `none` / `safe_coerce` / `suggest_alias` | How a future repair pass may handle near-miss values. Default `none`. |

The `SoftOwner`, `SoftTier`, and `RepairKind` `Literal` aliases (also exported from
`softschema`) make typos like `owner="agennt"` fail at type-check rather than at compile
time.

Field constraints (`ge`, `le`, `min_length`, etc.)
flow through the normal Pydantic path; pass them as additional kwargs to `SoftField`.

**When `SoftField` pays off.** Reach for `SoftField` on a field when one of these
consumers exists or is about to be wired:

- A **template generator** that emits section headers from `group` and inline format
  hints from `instruction` and `examples`. Eliminates drift between a hand-maintained
  authoring template and the Pydantic source.
- An **agent prompt builder** that filters by `owner`, so the agent only sees fields it
  owns, with `instruction` text rendered as guidance.
  Postprocess- and system-filled fields stay out of the prompt.
- A **tier-aware QA harness** that routes checks by `tier`: strict equality on
  `hard_fact`, enum or range on `constrained`, LLM-judged review on `narrative`.
- **Generated runbook sections** (`softschema generate`) keyed by `group` for
  `enum_table` and `field_list`, or by a specific pointer for `kind="vocab"`.

When none of those consumers exists or is on the roadmap, leave `Field` alone.
Add `SoftField` annotations field by field as the consumer that reads them lands.

### Repair and Conform

Two modules put back what a missing serializer would have done, and a third runs them in
order.

`softschema.repair` is schema-free and runs first, because a document that does not
parse has no values to validate.
`repair_artifact()` quotes a plain scalar whose text YAML would read as structure.
Its self-check is `parse_yaml`, not a bare YAML parse: the portable reader enforces
rules an ordinary parser does not, and a repair judged by the looser one would report
success and then fail validation.

`softschema.conform` needs the contract, and reads **both** validation layers rather
than one. The same defect has a spelling in each — JSON Schema reports
`{"validator": "type", "validator_value": "string"}`, Pydantic reports `string_type` —
and which is available depends on how the caller bound the contract.
The CLI binds a compiled schema and has no model; a host registering contracts as
Pydantic models binds no schema and gets `skipped_reason="no_schema"` from the
structural layer. Keying on either alone is a silent no-op for the other’s callers.

`softschema.pipeline.repair_and_validate_artifact()` runs the two and validates the
result, writing once.
It backs the `repair` command; `--dry-run` and `--check` both pass `write=False` and
differ only in the exit code the CLI derives.
`validate_artifact()` stays read-only: a function of that name must not rewrite the file
its caller passed.

The `repair` and `aliases` annotations on `SoftField` are related but not what this pass
reads. String coercion is unconditional, because restoring a missing serializer is
intent-free and a provably lossless fix should not need per-field opt-in.
`suggest_alias` and the `aliases` table remain reserved for non-mutating suggestions,
which no pass emits yet.

### Schema View

See the [Collection Design](softschema-collection-design.md) for schema inspection and
payload loading in a directory of records.

`SchemaView` is the single read-only navigator over a compiled JSON Schema.
Every downstream consumer (QA rules, agent prompts, comparison logic, generated
sections) goes through this one API instead of re-parsing the schema in each module.
That keeps drift out of the readers.

```python
from softschema import SchemaView

view = SchemaView.load(Path("examples/movie_page/movie-page.schema.yaml"))

view.contract_id            # "example.movies:MoviePage/v1"
view.schema_sha256          # 64-char hex digest

view.enum_values("/properties/mpaa_rating")
# ["G", "PG", "PG-13", "R", "NC-17", "NR"]

view.softmeta("/properties/genres")
# {"group": "taxonomy", "tier": "constrained", "owner": "agent", "instruction": "..."}

for field in view.fields_by_group("taxonomy"):
    print(field.name, field.json_type, field.required)
```

`iter_fields()` flattens through `$ref`s into `$defs`, yielding one `FieldInfo` per
leaf-ish field with its JSON Pointer, type, enum (if any), required flag, description,
and `x-softschema` block.
The reader handles Pydantic’s `anyOf: [{$ref: ...}, {type: null}]` shape for
`Foo | None` fields and the `anyOf: [{enum: ...}, {type: null}]` shape for
`Literal[...] | None` fields.

The first release ships the navigator.
`view(name)` (named query presets) and `load_urn` (repo-level URN resolution) are
deferred until a concrete consumer earns them.

Compiled schemas are validation artifacts.
They are distinct from companion data, which stores artifact payload values outside the
Markdown frontmatter.
The first Python release does not implement generic companion-data loading; callers
should keep consumed values in frontmatter unless a host project owns a clearer
companion-data convention.

softschema owns Markdown frontmatter extraction and portable YAML parsing.
The package uses `frontmatter-format`’s configured YAML writer when serializing compiled
schemas; that dependency does not own the artifact parsing boundary.
In particular, `frontmatter-format` readers may construct Python `date` and `datetime`
values from YAML timestamps, while softschema’s scoped parser retains their scalar text
as strings. Do not treat `frontmatter-format` as a generic softschema companion-data
runtime.

## Dependency Boundary

The standalone package depends only on the packages declared in `pyproject.toml`. It
must not import project-specific frameworks, domain packages, browser packages, GCP
libraries, or process-orchestration code.

Host packages own higher-level inventories such as process graph reports, browser views,
repair workflows, plugin discovery, and generated prompt sections.
`softschema` provides the contract and validation layer those hosts can call at file
boundaries.

## Accepted

- Keep the soft schema mental model and artifact format programming-language agnostic.
- Use `softschema.contract` for the public metadata key.
- Recommend namespace plus UpperCamelCase name plus version for contract IDs.
- Keep the first Python package at the repo root for uv and PyPI simplicity, while
  storing source under `packages/python`.
- Ship Python/Pydantic and TypeScript/Zod as two interchangeable packages held to exact
  behavioral parity (see [TypeScript Package Design](softschema-typescript-design.md)).
- Treat invalid `softschema:` metadata as a validation error.
- Do not carry private compatibility shims into the public repo.
- Bundle guide/spec/example/skill resources into the Python wheel and expose them with
  informational CLI commands.
- Keep examples as copyable source files, not generated scaffolding.

## Deferred

- Companion-data loading beyond compiled JSON Schemas.
- Agent tool APIs beyond the CLI docs and skill instructions.
- `softschema init-example` or other artifact scaffolding commands.
- Generic process graph or structure-report generation.
- Web docs.

## Rejected

- Preserving `legacy` status.
- Preserving alias resolution as public API.
- Making Python class names the required public contract IDs.
- Parsing Markdown body tables as the source of structured values.

<!-- This document follows common-doc-guidelines.md.
See github.com/jlevy/practical-prose and review guidelines before editing.
-->
