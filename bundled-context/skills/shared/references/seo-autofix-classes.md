# SEO fix classes: AUTO vs HUMAN

Used by `seo-autofix` and `seo-fix`, with `seo-rules.md`. Put every failing AuditHelm result and
active finding in exactly one class. **Unsure → HUMAN.** Anything that adds or changes a claim →
HUMAN.

## AUTO (allow-list)

An AUTO fix is deterministic, reversible, made in this pal's source, and adds no new factual claim.
Only these items are AUTO:

1. Title or meta description missing or the wrong length. Rewrite only from the page's existing
   visible content.
2. Canonical missing, wrong, or duplicate.
3. H1 missing or more than one H1.
4. Heading order (skipped levels).
5. `html lang` missing or wrong.
6. Viewport meta missing or wrong.
7. Image alt text missing: describe the image from its context. Never stuff keywords.
8. Broken internal link: point it to the correct existing URL.
9. Redirect chain in an internal link: point it to the final URL.
10. JSON-LD syntax or required-property errors, fixed with facts already visible on the page.
11. robots.txt, llms.txt, or sitemap correctness.
12. `noindex` on a page that must be indexed, only when the AuditHelm rule says so.
13. Mixed content (`http:` asset on an `https:` page) when the `https:` URL works.
14. Technical Lighthouse fixes (performance, accessibility, best practices, SEO) that do not change
    claims or content meaning: image size, format, `width`/`height`, and lazy loading; unused or
    render-blocking CSS/JS; font loading; color contrast in the existing palette; form labels,
    `aria-*` and accessible names from visible text; tap-target size; link and button names;
    console errors; deprecated APIs. A Lighthouse fix that changes visible text meaning, adds or
    removes content, or changes a claim is HUMAN.

An AUTO fix never adds `aggregateRating` or `review`, never replaces a `${...}` dynamic value with a
literal, and never changes text beyond what the item needs. If a fix needs a fact that is not on the
page, it is HUMAN.

## HUMAN (recommend, then wait for approval)

- Anything that adds or changes a claim: features, numbers, customers, certifications.
- Pricing and positioning.
- Testimonials, reviews, ratings (never add `aggregateRating`/`review` without visible ratings).
- New content or new pages; removal of pages.
- Keyword strategy and keyword cannibalization.
- External factors: backlinks, Google Search Console settings, hosting and Core Web Vitals
  infrastructure.
- Anything not on the AUTO list, and anything you are unsure of.
