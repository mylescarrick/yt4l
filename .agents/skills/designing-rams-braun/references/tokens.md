# Tokens

Hex values approximate Braun products (SK4, TP1, ET66, T3, TG60, regie 510, MPZ 2) and Vitsoe 606 from photographs. They are internally consistent approximations, not official Braun specifications. Contrast ratios below are WCAG 2.x and were checked for every pair listed.

## Color

### Neutrals (the chassis)

- `--chassis-white` `#F2EFE9`: SK4 / KM3 off-white. Page and card background in light mode.
- `--chassis-warm` `#E9E5DC`: secondary surface, inset areas, input fills.
- `--panel-grey` `#D6D3CC`: tertiary surface, disabled fills.
- `--line-grey` `#BDBAB2`: decorative hairlines only: dividers, table rows, card edges.
- `--control-line` `#86837C`: the boundary of any control a user must find: inputs, quiet buttons, toggle and slider tracks. 3.3:1 on `--chassis-white`, 3.0:1 on `--chassis-warm`.
- `--text-secondary` `#67655F`: secondary labels, captions. 5.1:1 on `--chassis-white`, 4.6:1 on `--chassis-warm`.
- `--charcoal` `#221F1A`: primary text and dark chassis (TG60 matte black is warm, never `#000`). 14.3:1 on `--chassis-white`.

### Dark mode (the black-unit line: TG60, regie 510)

- `--chassis-dark` `#232220`
- `--panel-dark` `#2C2B28`
- `--line-dark` `#413F3B`: decorative hairlines only.
- `--control-line-dark` `#7A776F`: control boundaries. 3.6:1 on `--chassis-dark`, 3.2:1 on `--panel-dark`.
- `--text-on-dark` `#E9E5DC`: 12.6:1 on `--chassis-dark`.
- `--text-secondary-dark` `#959189`: 5.1:1 on `--chassis-dark`, 4.5:1 on `--panel-dark`.
- `--error-on-dark` `#E8735A`: validation text and borders in dark mode. 5.3:1 on `--chassis-dark`, 4.7:1 on `--panel-dark`.

### Accents (function colors)

Braun coded functions by color. A Braun color chart for audio units assigned FM keys blood orange, phono keys honey yellow, and power keys leaf green, and the regie 500 repeated its orange FM key's color on the matching scale digits. The ET22 calculator gave yellow to one key only, the result key. On screen this becomes: an accent always means the same function across the product, and each view has one accent, on its primary operation.

Each label pair is given as WCAG 2 ratio / APCA Lc.

- `--braun-orange` `#CC461A`, label text `#FFFFFF` (4.7:1 / Lc 77): blood orange of the FM key, deepened from the brighter photographic `#E8501E` because no label color passes both measures on that. Default primary action.
- `--function-green` `#46704F`, label text `#FFFFFF` (5.7:1 / Lc 84): leaf green of the power keys. Start, on, confirm.
- `--signal-yellow` `#F2A900`, label text `--charcoal` (8.2:1 / Lc 63): the ET22 / ET66 result key, and honey yellow of the phono keys. Compute, execute.
- `--signal-red` `#C02820`, label text `#FFFFFF` (5.9:1 / Lc 83): no documented Braun function; red follows the modern convention for destructive actions, recording, and errors. 5.1:1 on `--chassis-white` and 4.7:1 on `--chassis-warm`, so it also serves as error text.

Rules:

- Pick the accent by the semantics above; when unsure, orange. Set `--accent` to its hex and `--on-accent` to its label text color.
- Accent may appear on the primary action's fill, an indicator tied to that action (a dot, a line, a slider thumb, matching scale digits). It never appears on headings, decorative icons, backgrounds, borders of other elements, or links in body copy (links are `--charcoal` and underlined).
- When an accent fill is under 3:1 against its chassis, give it a 1px border in the view's primary text color: yellow on light chassis (1.8:1), green and red on dark chassis (2.8:1 and 2.7:1).

## Typography

- Stack: `"Neue Haas Grotesk", "Helvetica Now Text", Helvetica, Inter, Arial, sans-serif`. Use Akzidenz-Grotesk if licensed; it is the Braun face.
- UI text is lowercase: labels, buttons, nav, and zone headings, set with `text-transform: lowercase`. Body prose (paragraph content) uses sentence case. Acronyms and proper names (people, organisations, places, products), such as `NSW`, `iOS`, or `Knox Grammar School`, keep their case: add the `keep-case` class to that element or the span around the word. Never style text in all caps.
- Scale (px): `11, 13, 15, 18, 24`, plus `32` for one page title. Braun labeling is small; resist inflating.
- Use at most 2 sizes within a zone and 4 on a page, including the page title.
- Weights: `400` and `500` only. Hierarchy comes from size and position, not weight. No `600+`, no italics.
- Letter-spacing: `0.01em` at ≥15px; `0.03em` at ≤13px labels.
- Line-height: `1.5` body, `1.2` labels and headings.
- Numerals: `font-variant-numeric: tabular-nums` wherever numbers appear (Braun dials are instruments; figures align).

## Spacing & layout

- Every gap comes from the scale `4, 8, 12, 16, 24, 32, 40, 64` px and is set through a spacing role, never a literal value.
- Functional grouping (the core Braun structural rule): the gap between zones is 2–3× the gap inside them.
- Spacing roles, as default / compact:
  - `--space-tight` `8px` / `4px`: a label to its value
  - `--space-in` `12px` / `8px`: between controls or lines inside a zone
  - `--space-row` `16px` / `12px`: padding of list rows
  - `--space-group` `24px` / `16px`: between related blocks; card padding
  - `--space-zone` `32px` / `24px`: between zones; large panel padding
  - `--space-panel` `40px` / `32px`: padding of a hero or lead panel
  - `--space-section` `64px` / `40px`: between page sections
- Use the default density. Use compact, which moves every role one step down the scale, for dense task screens such as dashboards, data tables, admin views, and long forms; set `data-density="compact"` on the root or on a container.
- Narrow screens (≤760px): use the next role down for zone gaps and panel padding, and `--space-zone` for section padding.
- Outer page margins: ≥`32px` desktop, ≥`20px` mobile, in either density.
- Alignment: strict orthogonal grid. Left-align text. No centered paragraphs; center only a lone element on an axis of symmetry (Braun centers dials, not copy).
- Max content width for text: `68ch`.
- Element budget: ≤7 interactive elements per zone; if exceeded, split the zone.

## Shape & surface

- Radius: `4px` global for inputs, buttons, cards, images, everything. Exception: perfect circles for 1:1 circular controls (round buttons, knobs). No pills.
- Borders: `--line-grey` hairlines for decoration, `--control-line` for control boundaries. Prefer spacing over lines; add a decorative border only when spacing alone fails to separate.
- Shadows: none at rest. Overlays and popovers only: `0 1px 3px rgba(0,0,0,0.12)`. Never stacked shadows, never colored glows.
- Surfaces are matte and flat. No gradients.

## Motion

- Duration `120–180ms`, `ease-out`. Properties: opacity and position only.
- No spring, no bounce, no parallax, no hover scale above `1.02`, no attention-seeking pulses.
- Mechanical honesty: a panel slides open the way a drawer does, in one direction, once.

## Paste-ready CSS

```css
:root {
  --chassis-white:#F2EFE9; --chassis-warm:#E9E5DC; --panel-grey:#D6D3CC;
  --line-grey:#BDBAB2; --control-line:#86837C;
  --text-secondary:#67655F; --charcoal:#221F1A;
  --accent:#CC461A; --on-accent:#FFFFFF; /* or #46704F/#FFFFFF, #F2A900/#221F1A, #C02820/#FFFFFF */
  --signal-red:#C02820;
  --radius:4px;
  --space-tight:8px; --space-in:12px; --space-row:16px; --space-group:24px;
  --space-zone:32px; --space-panel:40px; --space-section:64px;
  --shadow-overlay:0 1px 3px rgba(0,0,0,.12);
  --ease:cubic-bezier(0,0,.2,1); --t:150ms;
}
[data-density="compact"] {
  --space-tight:4px; --space-in:8px; --space-row:12px; --space-group:16px;
  --space-zone:24px; --space-panel:32px; --space-section:40px;
}
body {
  background:var(--chassis-white); color:var(--charcoal);
  font-family:"Neue Haas Grotesk","Helvetica Now Text",Helvetica,Inter,Arial,sans-serif;
  font-size:15px; line-height:1.5; letter-spacing:.01em;
  font-variant-numeric:tabular-nums;
}
button, label, nav, h1, h2, h3, .ui { text-transform:lowercase; }
.keep-case { text-transform:none; }
```
