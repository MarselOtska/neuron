# NEURON viewer design

One interface: the HTML report. `neuron ui` serves the same page with a run list in front.

## References opened

| Source | Principle taken |
| --- | --- |
| [Playwright trace viewer docs](https://playwright.dev/docs/trace-viewer) | A failure is marked on the timeline itself, not only in a separate tab |
| [Perfetto UI docs](https://perfetto.dev/docs/visualization/perfetto-ui) | Timeline is keyboard-first; Escape clears; commands live in one palette |
| [Jaeger UI docs](https://www.jaegertracing.io/docs/latest/frontend-ui/) | Critical path is an overlay on the same timeline |
| [Honeycomb trace docs](https://docs.honeycomb.io/investigate/analyze/explore-traces/) | Sidebar follows the selected span; error spans are highlighted in place |
| [Langfuse overview](https://langfuse.com/docs/observability/overview) | Prompt, response, tokens and latency belong to one step |
| CircleCI home page (Inspo capture) | What to avoid here: blue hero, promotional badge |

These were read as documentation text, except CircleCI, which was seen as a capture. Nothing was copied.

## Personality

An instrument. Quiet until something is wrong, then specific about what and where.

## Signature: the behavior strip

Every test shows its agent's steps in order as shapes: circle for a model call, square for a tool, diamond for an
approval. Parallel calls share a bracket. With a baseline, the two strips are aligned and a step that disappeared
stays as a dashed outline. Without one, a required approval that was never requested is drawn as a dashed diamond before
the step that ran anyway. A missing approval is readable before any text is.

## System

- Type: Geist, Geist Mono; falls back to the system faces because the report is one offline file with no font download.
  The verdict is the heading, 36 to 64 px at 750. Totals 26/32/650, section 18/24/550, test names 15 at 550,
  body 14/21/400, technical 13/20/450, metadata 12/18/450.
- Color: tokens in `viewer.css`. Hue means kind (violet model, blue tool, amber approval) or outcome (green, red).
  It is never decoration, and shape or text always repeats the meaning. Follows the system theme, light and dark, WCAG AA.
  The dark theme uses the same hue families as the marketing page.
- Space: 28 page padding (16 on phones), 16 gap, 56 test rows, 36 controls, 32 trace rows, 20 strip shapes. Square corners. Hairlines, no shadows or gradients.
- Layout: trace is 24 / 48 / 28. Under 1100px the inspector moves below; under 760px everything stacks.
- Motion: `cubic-bezier(0.22, 1, 0.36, 1)`; hover 120ms, selection 160ms, panel 220ms. The only continuous motion is
  playback, which the reader starts. With reduced motion, playback jumps from event to event.

## Deviation from the brief

No 232px sidebar. The viewer has at most three destinations, and a sidebar would make the trace a four-column screen.

# Marketing page design

One static page in `site/`. No build step, no library, no third-party request.

## References opened

Seen as rendered pages: [Awwwards sites of the day](https://www.awwwards.com/websites/sites_of_the_day/),
[Config 2027](https://config.figma.com), [Shopify Editions](https://www.shopify.com/editions), [basement.studio](https://basement.studio),
[Turso](https://turso.tech).
Seen as Inspo captures: Agentcard, Bold Monday, Slush. Read as text only: Codrops, Recent, Siteinspire, Land-book, Typewolf.
Also our own earlier Stoa poster site, which set the bar.

| Source | Principle taken |
| --- | --- |
| Stoa (ours) | One object goes through the whole page, and the section edge is the only transition |
| Bold Monday | A flat colour can own a full screen when the type on it is big enough |
| Agentcard | A developer tool can open like a poster and still say what it does |
| Slush | Heavy condensed type carries a page without illustration |
| Config 2027 | Facts and the action stay small and plain beside a loud picture |
| Turso | What to avoid here: dark ground, neon accent, code window beside the headline |

## Idea

The viewer writes agent behavior in three shapes: circle for a model call, square for a tool, diamond for an approval.
The page makes them solid. One object, drawn live, turns from diamond to sphere to cubes to diamond as the demo invoice
is checked. Then version 3 arrives. The diamond is gone, only its dashed outline is left, and the payment goes through
the hole where the person should have been. That picture is the product.

The story is told in four real numbers from `examples/helios`: 120 billed, 100 delivered, EUR 900 too much, EUR 5400 paid.

## System

| Section | Ground | Object | Print treatment |
| --- | --- | --- | --- |
| Cover | amber | diamond, standing in for the O of NEURON | engraved lines |
| 120 | violet | sphere | round dots |
| 100 | sky | two cubes | square dots |
| 900 | black | amber diamond | engraved lines |
| Pick a version | green or red | diamond, broken diamond, or empty outline with a cube in it | flat |
| Trace | black | none: the real report, live | |
| How | white | none: code | |
| Model lab | lilac | sphere with one slice out of place | round dots |
| Limits | grey | empty black outline | flat |
| Run it | amber | diamond | engraved lines |

- Type: Anybody (OFL, variable width) at 900 for numbers and headlines, Geist for reading, Geist Mono for names, commands and output.
- Colour: one ground, one ink, one paper per section. Green and red mean outcome only. Square corners, no cards, shadows, gradients or glass.
- Motion: scrolling moves the story, the pointer turns the object, numbers widen as they arrive. Nothing loops, so nothing needs a pause button.
  Native scrolling, never held.
- Reduced motion: no turning, no widening; the object changes state in one step.
- Responsive: the object stands where CSS puts its placeholder, so each breakpoint is laid out in CSS alone. On narrow
  screens it scrolls away with its section in the two list sections. Landscape phones have their own cover layout.
- Without JavaScript or WebGL: the same shapes as flat SVG in the same places. The version picker is CSS.
- The page has one look. It does not follow the system theme, because the grounds are the design. The viewer still does.

# Review

Self-assessment, not an outside score. Checked at 1440, 820, 390 and 844x390.

| Criterion | Max | Score | Why not full marks |
| --- | --- | --- | --- |
| Art direction | 20 | 19 | The viewer is calmer than the page and shares its shapes and hues, not its type |
| Typography | 15 | 14 | The report uses system fonts because it ships no font file |
| Composition | 15 | 14 | On landscape phones the cover copy starts slightly below the fold |
| UX | 15 | 14 | Not tested with real users |
| Motion | 10 | 9 | Scroll pace measured on one machine only |
| Responsive | 10 | 9 | Checked in Chrome only, not on real devices |
| Accessibility and speed | 10 | 9 | Automated checks and a keyboard pass, no screen reader session |
| Microdetails | 5 | 5 | |
| Total | 100 | 93 | |

- axe finds 0 violations on the page at the four sizes, and in the viewer list and trace, light and dark, at 1440, 820 and 390.
- Scroll frames: 16.7 ms median, 18.5 ms at the 95th percentile (1440x900, Apple M4). When nothing moves, nothing is drawn.
- No third-party requests. Fonts are 114 KB, page code and styles about 27 KB. The live report (114 KB) loads on click.
