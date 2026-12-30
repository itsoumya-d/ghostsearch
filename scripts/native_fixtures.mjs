// Runs the original `validateIntranetRecord` of this repo and writes fixtures/validate_intranet_record.json.
// The Rust core in rust/validate_intranet_record must give the same answer for every case.
import { mkdirSync, writeFileSync } from "node:fs";
import * as original from "../src/intranet-portal.ts";

const validateIntranetRecord = original.validateIntranetRecord ?? original.default?.validateIntranetRecord;

// Each case: ["short_name", [first argument, second argument, ...]].
const CASES = [
  ["directory_basic", [{ id: "dir-1", kind: "directory", title: " Alice Chen ", body: "Staff Engineer", allowedRoles: [" employee ", "admin"], updatedAtMs: 1700000000000 }]],
  ["knowledge_doc", [{ id: "doc-2", kind: "knowledge_doc", title: "Runbook", body: "Restart steps", allowedRoles: ["sre"], updatedAtMs: 1700000100000 }]],
  ["announcement", [{ id: "ann-3", kind: "announcement", title: "All Hands", body: "Friday 10am", allowedRoles: ["all"], updatedAtMs: 1700000200000 }]],
  ["approval_request", [{ id: "apr-4", kind: "approval_request", title: "Budget", body: "Q1 spend", allowedRoles: ["finance", "vp"], updatedAtMs: 1700000300000 }]],
  ["onboarding_flow", [{ id: "onb-5", kind: "onboarding_flow", title: "Day 1", body: "Laptop setup", allowedRoles: ["new_hire"], updatedAtMs: 1700000400000 }]],
  ["trimmed_id_body", [{ id: "  rec-6  ", kind: "directory", title: "Bob", body: "  Payments  ", allowedRoles: ["  eng  "], updatedAtMs: 1700000500000 }]],
  ["empty_roles", [{ id: "e-1", kind: "directory", title: "T", body: "B", allowedRoles: [], updatedAtMs: 100 }]],
  ["zero_timestamp", [{ id: "z-1", kind: "knowledge_doc", title: "Genesis", body: "Initial doc", allowedRoles: ["reader"], updatedAtMs: 0 }]],
  ["limit_max_safe_ts", [{ id: "l-1", kind: "announcement", title: "Far future", body: "Boundary", allowedRoles: ["all"], updatedAtMs: 9007199254740991 }]],
  ["negative_timestamp", [{ id: "n-1", kind: "directory", title: "Past", body: "Bad ts", allowedRoles: ["all"], updatedAtMs: -1 }]],
  ["unicode_fields", [{ id: "u-1", kind: "knowledge_doc", title: "日本語タイトル", body: "Résumé — café 🚀", allowedRoles: ["全球"], updatedAtMs: 42 }]],
  ["invalid_kind", [{ id: "i-1", kind: "secret_vault", title: "Oops", body: "Wrong kind", allowedRoles: ["admin"], updatedAtMs: 10 }]],
];

// Calls the original function with the arguments of one case.
function call(args) {
  return validateIntranetRecord(...args);
}

const cases = CASES.map(([name, args]) => {
  const given = JSON.parse(JSON.stringify(args));
  try {
    return { name, args: given, expected: call(args) ?? null };
  } catch (error) {
    return { name, args: given, error: error.name };
  }
});
const data = { unit: "validate_intranet_record", source: "src/intranet-portal.ts:validateIntranetRecord", cases };
mkdirSync(new URL("../fixtures/", import.meta.url), { recursive: true });
writeFileSync(new URL("../fixtures/validate_intranet_record.json", import.meta.url), JSON.stringify(data, null, 2) + "\n");
process.stdout.write(`${cases.length} cases written to fixtures/validate_intranet_record.json\n`);
