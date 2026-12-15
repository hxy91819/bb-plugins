# Safari 16.4 source lint

Run the root `lint:safari` script with the repository package manager for the fixtures and browser scan. Root `lint` includes it. Normal root install runs `prepare` to install a Git pre-commit hook checking staged sources. With existing hooks or a custom hooks path, add `node scripts/safari/staged.mjs` to the existing hook. After an install with scripts disabled use `node scripts/safari/install.mjs`.

The Oxlint JS rule uses MDN Safari support for direct calls and constructors, named globals and members, plus selected instance methods identified by name. It recognizes matching branch, early return and short-circuit checks. Prefer a local fallback such as `typeof el.checkVisibility === "function" ? el.checkVisibility() : visibleByLayout(el)`. It cannot prove fallback semantics, resolve aliases or distinguish every user-defined method. CSS, syntax, third-party code and dynamic module names are outside this check.

The scan starts at app sources and plugin manifest app entries, following runtime imports into workspace packages. Keep the scripts synchronized across bb and bb-plugins. Each repository owns its baseline. Each entry allows one exact call in one file with a reason. Temporary #35 entries are limited to the original source digest so changed files lose the waiver. Remove entries as fixes reach the branch base.
