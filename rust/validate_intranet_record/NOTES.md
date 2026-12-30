# Notes: validate_intranet_record

Validates and trims intranet portal records against required non-empty strings, allowed record kinds, non-empty role arrays, and non-negative millisecond timestamps, matching `validateIntranetRecord` in `src/intranet-portal.ts`.

## Design decisions

1. Typed `ValidationError` enum with `Display` and `Error` impls replaces loosely typed error strings so callers can match each failure reason without parsing messages.
2. Zero external dependencies and `#![forbid(unsafe_code)]` keep the crate self-contained and free of unsafe blocks, panics, or runtime I/O.
3. Exact `i64` representation for `updated_at_ms` accepts zero and `Number.MAX_SAFE_INTEGER` (`9007199254740991`) while rejecting negative values.

## Interviewer questions

1. Q: Why trim fields inside validation instead of assuming callers sanitize them?
   A: Whitespace-only identifiers, titles, bodies, or roles pass simple length checks; trimming once and storing the cleaned values matches the TypeScript function and prevents blank records entering the index.
2. Q: How do you guarantee parity with the TypeScript implementation?
   A: `scripts/native_fixtures.mjs` runs the original TypeScript function on 12 normal and edge-case inputs to generate `fixtures/validate_intranet_record.json`, and `tests/parity.rs` asserts identical results and error rejections.
3. Q: What happens if a caller passes a floating-point or non-string field in JSON?
   A: The parity adapter rejects missing or mismatched JSON types before calling the core, and the Rust API enforces `&str`, `&[&str]`, and `i64` at compile time.
