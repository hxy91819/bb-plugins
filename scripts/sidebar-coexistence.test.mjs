import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResults } from "./sidebar-coexistence.mjs";

function sample() {
  return [
    "extras",
    "coexistence",
    "different-sort",
    "disabled-again",
    "explicit-full",
  ].map((id) => {
    const full = id === "explicit-full";
    return {
      id,
      initial: { compact: 1, full: Number(full) },
      switching: { compact: 0, full: 0 },
      renamed: { compact: 1, full: Number(full) },
      ui: {
        title: "Open Renamed " + id + " in Benchmark",
        opened: [0, 1, 0],
        loadMore: !full,
        destination: "Review",
        rows: [50, 50, 100, 112],
      },
    };
  });
}

test("rejects the extra full request from #28 in either phase", () => {
  checkResults(sample());
  for (const phase of ["initial", "renamed"]) {
    const results = sample();
    results[1][phase].full++;
    assert.throws(() => checkResults(results), /unexpected full/);
  }
});

test("requires the whole matrix, measured counts, actions and visible results", () => {
  for (const change of [
    (rows) => rows.pop(),
    (rows) => (rows[4].initial.full = 0),
    (rows) => (rows[2].renamed.compact = 0),
    (rows) => (rows[1].initial.full = null),
    (rows) => delete rows[0].renamed.compact,
    (rows) => (rows[1].ui.title = "Open Benchmark 1 in Benchmark"),
    (rows) => rows[1].ui.opened.pop(),
    (rows) => (rows[1].ui.rows = [50, 100, 112]),
    (rows) => (rows[3].ui.loadMore = false),
  ]) {
    const results = sample();
    change(results);
    assert.throws(() => checkResults(results));
  }
});
