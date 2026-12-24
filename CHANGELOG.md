# Changelog

All notable changes to this project are documented here. Versions follow semantic versioning.

## [Unreleased]

## [1.4.15] - 2026-12-24

### Fixed

- Dropped connections and timeouts during product and wishlist checks no longer appear on Chrome's extension Errors page. They are still retried, and unexpected failures are still reported.

## [1.4.14] - 2026-12-21

### Fixed

- Neutralize inline style and event attributes before parsing Amazon pages to prevent repeated Chrome extension errors while keeping the content security policy intact.
- Keep the last known price and retry missing product pages (HTTP 404) without logging an extension error.
- Retry notification image failures once with a smaller packaged icon and handle delivery failures.

## [1.4.13] - 2026-12-21

### Security

- Updated development dependencies to address moderate audit findings in glob, minimatch and semver. The extension's runtime code, permissions and data handling are unchanged.

## [1.4.12] - 2026-12-21

### Fixed

- Read the Kindle purchase price on Amazon.nl separately from savings percentages, regular prices and recommendations.
- Keep newer price checks when a paused wishlist sync resumes. Refresh open dashboard cards after sleep and background updates while preserving target drafts and expanded histories.
- Calculate displayed drops and discount alerts from the latest price when a baseline is known.

### Security

- Updated development dependencies to address audit findings. Extension permissions and network destinations are unchanged.

## [1.4.11] - 2026-10-25

### Fixed

- Price, discount, and restock notifications stayed in the notification center after their product left tracking (purchased, dropped from a synced wishlist, or deleted), and clicking them did nothing. Alerts for untracked or purchased products are now cleared whenever the tracked list changes and at startup, and a notification is dismissed once it is opened. The previous-target review notice is unaffected.

### Security

- Updated development-only dependencies (`puppeteer` 25.16.0, which moves `chromium-bidi` to a patched `zod`, and the `undici` override to 7.30.1) for GHSA-mrhx-c7xc-m3w5, GHSA-4qv8-2p9j-2685, and GHSA-f72v-6w45-q472. No runtime extension code is affected.

## [1.4.10] - 2026-10-13

### Fixed

- Wishlist price-drop parsing now recognizes Turkish Lira (`₺` and trailing `TL`) and localized "when added to list" / "price dropped" wording across all eight supported Amazon marketplaces (EN, NL, DE, FR, ES, IT, TR).
- Purchased-item detection now recognizes localized purchase phrasing across all supported marketplaces (`purchased`, `gekocht`, `gekauft`, `acheté`, `comprado`, `acquistato`, `satın alındı`) in both background and visible-tab extraction while continuing to ignore product titles and author bylines.

### Changed

- Consolidated price, currency, author, wishlist price-drop, and purchase-status parsing into the shared `src/utils/availability.js` utility used by both the offscreen parser and the content script.
- Background product and wishlist requests now send a marketplace-matched `Accept-Language` header derived from the validated Amazon hostname.

### Security

- Added a development-only dependency override (`source-map-js` 1.2.2) to resolve GHSA-68fv-2mgg-jv7q. No runtime extension code is affected.

## [1.4.9] - 2026-10-01

### Fixed

- Toolbar badge could count more items than the popup and dashboard: it measured discounts against Amazon's strike-through list price and applied the default discount where the others did not. Badge, discount notifications, popup, and dashboard now share one alert rule that measures from the price when tracking started and excludes purchased items.

### Changed

- Discount notifications now use the same measure, so an inflated strike-through list price no longer triggers a "Discount reached" alert.

### Security

- Updated development-only dependency overrides (`undici` 7.29.1, `brace-expansion` 1.1.21 / 2.1.7 / 5.0.12) for new high-severity advisories. No runtime extension code is affected.

## [1.4.8] - 2026-09-29

### Fixed

- Popup no longer renders blank when stored tracked items or tracked wishlists contain malformed (non-object) records; such tracked-item entries are ignored on read, and any other load failure shows an error banner with the dashboard still reachable. The dashboard's current-tab check also tolerates malformed tracked wishlist entries.

### Changed

- Popup no longer loads the full price history on open unless an item lacks a stored tracking-start price.

### Security

- Removed the unused `tabs` permission; Amazon tab URLs remain available through the existing Amazon host permissions, and non-Amazon tab URLs/titles are no longer readable.

## [1.4.7] - 2026-09-25

### Changed

- Price history charts now use a time-scaled step line with rounded price ticks, date labels, low/high/now markers, a target-price reference line, and a hover/touch/keyboard tooltip for each held price.
- Chart summary shows change since the first retained sample, low/high run dates, and target distance; the recent-samples list is replaced by collapsed newest-first price changes with per-change deltas.
- Dashboard product cards show the since-tracking change badge used by the popup and highlight a reached target.
- "View all entries" is now **Full price history** and lists grouped price periods (bounded to 500) instead of every raw sample.

### Fixed

- Dashboard toolbar no longer leaves a large empty gap under Search at narrow widths; Sort and Filter share a row.
- Yen prices no longer show `.00`; recognized currencies use their own minor units.
- Editing a target updates the reached state and an open chart immediately.
- Popup says "View Your 1 Item" instead of "View All 1 Items".
- Charts repaint after being hidden (target edits and theme changes no longer leave a stale image), use time labels when day labels would repeat, never show negative or duplicate price ticks, and respond to a tap on touch screens.
- Development dependency `js-yaml` is pinned to 3.15.2 to resolve GHSA-2883-xcg3-v3hh (not shipped in the extension).
- A storage compaction test no longer fails once its fixed fixture date ages past the 30-day retention window.

## [1.4.6] - 2026-09-05

### Fixed

- The real-Chrome user-intent test now clears deadline and browser-shutdown timers as soon as each operation settles, without changing timeout limits, click assertions, or forced-close coverage.

### Changed

- CI's locked install now skips duplicate dependency-audit work while `release:check` retains the explicit high/critical gate and full test chain.
- Release and QA guidance now uses one stable final candidate, behavior- and suite-based acceptance, affected-surface manual checks, and accurate visual-smoke boundaries; the README marketplace list now includes Amazon Turkey.

## [1.4.5] - 2026-09-01

### Fixed

- Complete, identity-validated manual and automatic wishlist syncs now stop tracking products Amazon marks as purchased, including products that were also tracked individually, while retaining their existing price history.
- Partial or interrupted wishlist reads remain non-destructive, and purchased words inside a product title or byline no longer count as purchase status.

### Security

- Updated the locked Browserslist development dependency and its browser-data helpers to resolve the current high-severity audit advisories; the release audit reports zero vulnerabilities.

## [1.4.4] - 2026-08-28

### Fixed

- Amazon.nl background wishlist pagination now accepts only same-origin, identity-bound `wishlist/slv/items` continuation URLs and recognizes Amazon's empty-token terminal sentinel, allowing large public lists to finish instead of falling back after the first 10 products.
- The release suite now drives Amazon.nl continuation HTML through the production scraper and offscreen parser together, covering the cross-layer pagination contract missed by the v1.4.3 mocks.

## [1.4.3] - 2026-08-28

### Fixed

- Manual import and sync once again use the complete bounded background paginator before considering visible-tab rows, preventing Amazon.nl's initially rendered 10 products from truncating wishlists with hundreds of items.
- Identity-bound visible rows remain available only as an explicitly partial fallback when the complete background read fails or is paused.

## [1.4.2] - 2026-08-28

### Fixed

- Manual sync now recognizes Amazon's signed-in generic `/wishlist` route and accepts its visible products only after their bounded `colid` matches the tracked wishlist, avoiding the failing unauthenticated background fallback.

## [1.4.1] - 2026-08-28

### Fixed

- Visible Amazon.nl wishlist sync now prefers the named product-title link over an earlier image-only link, preventing every rendered row from being discarded before the safe background fallback.

## [1.4.0] - 2026-08-26

### Added

- Amazon Turkey (`amazon.com.tr`) product-page, popup, background-fetch, and public/shared wishlist support.
- Turkish availability classification and Turkish lira price normalization across visible-page and offscreen parsing.
- Reproducible 16px and 32px browser-icon generation from size-specific SVG sources.
- Dashboard search by bounded author names extracted from Amazon product bylines, including multiple contributors.

### Changed

- Wishlist identity validation accepts bounded `=` characters observed in Amazon Turkey list IDs while retaining the existing HTTPS, host, path, redirect, and length restrictions.

### Security

- Amazon Turkey wishlist pages without a strong document-level list identity remain non-destructive: visible products can be imported or updated, but missing-item reconciliation stays fail-closed.
- Chrome Web Store publication remains outside this source release; no Amazon credentials, session cookies, backend, analytics, or remote scripts were added.

## [1.3.0] - 2026-08-26

### Added

- Regional English, Dutch, German, French, Spanish, and Italian availability classification shared by visible-page and offscreen parsing.
- Bounded price-history compaction with seven days of raw samples, daily low/high samples through one year, monthly low/high samples thereafter, and a durable tracking-start baseline.
- Backup format v2 with compaction metadata, unresolved wishlist-region state, restore-validator parity, a 32 MiB limit, and Blob URL downloads while retaining v1 and unversioned restore support.
- Sender-scoped `PATCH_SETTINGS` updates, locale-aware price formatting, Escape/focus restoration, a temporary target-reached dashboard filter, and correctness-focused ESLint gating.

### Changed

- Product and wishlist identity now use canonical Amazon helpers and preserve each supported regional origin instead of rewriting URLs through the first wishlist domain.
- Options, Dashboard, restore, legacy settings migration, and wishlist mutations now pass through serialized background/storage boundaries that preserve concurrent edits.
- Retained chart counts describe stored samples, and popup price-change copy distinguishes an exact tracking-start baseline from the earliest retained legacy sample.
- The local development baseline is Node.js 22.13 or newer.

### Fixed

- Negative availability phrases take precedence over misleading positive substrings across supported locales.
- Ambiguous legacy wishlist regions remain fail-closed without guessing `.com`, visibly request review, and resume automatic sync only after the real URL is supplied.
- First successful checks establish alert state without notifying when a target was already met.
- Temporary dashboard filter links no longer overwrite or reapply after the user chooses a persistent filter.
- Operation-deadline body timeouts retain the correct `max_elapsed` stop reason across timer-resolution differences on CI hosts.

### Security

- Backup export is validated through the same canonical restore boundary and bounded before download.
- Settings and wishlist mutation messages enforce top-level page ownership and field/value allowlists.
- Amazon permissions, network destinations, and storage areas remain unchanged.

## [1.2.1] - 2026-08-25

### Changed

- Raised the development and CI baseline to Node.js 22.12+, upgraded Puppeteer to 25.8.0, and moved the pinned checkout/setup-node actions to v7.
- Manual background wishlist reads now share the same serialized queue, persisted anti-bot pause, and offscreen-parser cleanup as scheduled checks.
- Price-history clearing now waits behind every already-started scrape or wishlist import that can append history.

### Fixed

- Partial manual wishlist results now preserve their safe items while disclosing CAPTCHA/rate-limit pause state and resume time.
- Restore E2E coverage now verifies durable completion state instead of racing a transient disabled button.

### Security

- Dashboard-only wishlist extraction and Options-only history clearing are authorized at the service-worker boundary.
- A confirmed history clear can no longer be followed by a stale sample from work that started before the clear.

## [1.2.0] - 2026-08-24

### Added

- Versioned JSON backups now include tracked products, price history, tracked wishlists, and supported preferences.
- Extension Settings can validate, preview, and restore a backup after an expiring two-step replacement confirmation.
- Public-repository CI, dependency update automation, issue forms, pull-request guidance, support information, and community standards.

### Security

- Backup files are treated as untrusted input at both the Options page and background-worker boundaries, with strict count, URL, identity, price, timestamp, and settings allowlists.
- Restore writes run under the tracked-item mutex, reset transient scrape state, and restore the previous Local snapshot if the Chrome Sync preference write fails.

## [1.1.0] - 2026-08-24

### Added

- Balanced adaptive price checking with visible cadence and next-check information.
- Resumable, bounded wishlist pagination with safe continuation scheduling.
- Dashboard filters, progressive 50-item rendering, and preserved list position.
- Inline per-product target editing and expiring two-step destructive confirmations.
- Public security, privacy, contribution, and release-validation documentation.
- Saved Signal logo and a cohesive navy/mint interface across the popup, dashboard, options, and in-page control.
- Dedicated security regression coverage for network parsing, storage migration, user intent, and bounded wishlist continuation.
- Explicit legacy-target review with one-time notification, persistent Dashboard warning, and latest-state single-currency migration.
- A reproducible synthetic visual-QA command covering popup, dashboard, settings, and resolved migration states.

### Changed

- Priority checking uses a separate two-minute queue.
- Wishlist sync reconciles removals only after a complete traversal and preserves products owned by another source.
- Popup highlights prioritize meaningful price changes while the dashboard owns full-list analysis.
- Global numeric target prices were replaced by per-product targets. Existing currencyless values remain paused until the user safely copies or acknowledges them.
- Price-history retention now strictly deletes expired entries.
- Large wishlist selection is paged at 50 items, while tracked-list rendering, charts, focus, and ARIA state remain responsive at hundreds of products.
- Wishlist continuation advances fairly between lists and resumes unfinished work after about 60 seconds, including after a browser restart.
- Popup, dashboard, and settings canvases use a calmer neutral soft-slate background while retaining the Saved Signal navy/mint identity and light/dark contrast.
- Short dashboard viewports use normal document scrolling so controls and wishlist import remain reachable at 200% browser zoom.

### Security

- Scrape jobs and tracked-item mutations are serialized to prevent stale writes and item resurrection.
- CAPTCHA and rate-limit backoff persists across Manifest V3 service-worker restarts.
- Release validation checks local extension assets, icon properties, metadata parity, and remote-code references.
- Amazon requests are HTTPS-only, redirect-bound, content-type checked, streamed under byte/time budgets, and parsed without loading remote subresources.
- CAPTCHA and wishlist-completeness decisions require structural evidence; partial or indeterminate pages never trigger removal reconciliation.
- Product tracking requires a genuine user action bound to the active product tab; legacy tracked items migrate from Sync only after durable local readback.
- Untrusted purchased text is never allowed to delete a tracked item or its history.
- Seller-controlled CAPTCHA words and image labels cannot trigger backoff without challenge-owned form/input evidence.
- Visible wishlist extraction, bulk import messages, stored navigation URLs, and the durable collection now have explicit validation and size limits.
- Wishlist completion is bound to a matching list or canonical document identity before removals are allowed.
- Final wishlist reconciliation preserves concurrent individual-tracking decisions and does not delete retained price history.
- Background checks merge newly observed price samples into the latest history so concurrent manual-sync samples are not lost.
- Popup-launched `?import=` dashboard sessions remain authorized without broadening bulk-import access to other extension pages.
- Later-page CAPTCHA/rate-limit results retain bounded wishlist continuation state while activating global backoff.
- Legacy-target copy and acknowledgement are bound to the top-level Options page and latest Chrome Sync value, preserving unrelated preferences when another browser updates settings.

## [1.0.0] - 2026-07-04

- Initial published release.
