---
name: designing-rams-braun
description: "Applies a Dieter Rams / Braun (1955–1995) visual design system to web and app UI: warm neutral surfaces, one function-coded accent color, lowercase labels, functional grouping, one 4px radius, matte flat surfaces. Use when asked for Rams or Braun style, \"less but better\", Ulm-school functionalism, German industrial minimalism, or a calm instrument-like interface (拉姆斯风格) in HTML, CSS, or React. Not for generic minimal or flat design without a Rams brief, skeuomorphic product renders, or print and brand identity work."
license: MIT
metadata:
  source: https://github.com/yangyue1974/rams-braun-ui
  changes: Renamed; contrast-checked tokens, Braun color precedents from the rams foundation, and consistent rules across files.
---

# Designing Rams / Braun UI

Design the interface the way Braun's design department built products: as an instrument, not a poster. The rules below translate Braun hardware (SK4, TP1, ET22, ET66, T3, TG60, regie 500/510) and Vitsoe 606 to screen. Follow the numbers; they are what makes the result read as Rams instead of generic minimal.

## The style in one sentence

A large calm neutral chassis; controls grouped by function on a strict grid; text is small lowercase labeling, never a visual element; exactly one accent color per view, bound to the primary operation and meaning the same function everywhere; one small radius everywhere; matte, flat, mechanical.

## Build order (always in this sequence)

1. **Inventory and group.** List every piece of content and every control. Group by function (the task it serves), not by visual similarity. Each group becomes a zone on the panel.
2. **Grid the zones.** Orthogonal layout only. Set every gap through the spacing roles in `references/tokens.md`: `12px` inside a zone and `32px` between zones by default, or the compact density for dense task screens. The gap between zones is 2–3× the gap inside them; this ratio is the Braun look, and nothing else rescues a layout that breaks it.
3. **Build entirely monochrome.** Use only the neutral tokens in `references/tokens.md`. The design must work in monochrome: hierarchy comes from size, position, and grouping, never from color.
4. **Assign the accent.** Find the one primary operation of this view (play, save, submit, power) and give it the accent picked by function in `references/tokens.md`. Use the same accent for the same function on every view. If two things feel primary, the grouping is wrong; go back to step 1.
5. **Typography pass.** Lowercase all UI labels, buttons, nav, and zone headings, keeping acronyms and names in their case. At most 2 font sizes per zone and 4 per page. Weights 400 and 500 only.
6. **Subtraction pass.** Remove elements one at a time until a removal breaks a function. Decorative dividers, redundant labels, and icon-plus-text pairs where one suffices all go. Keep ≤7 interactive elements per zone.
7. **QA** against `references/checklist.md`, the ten principles made checkable.

## Hard rules

- ≥95% of the rendered surface is neutral (chassis whites, greys, charcoal).
- One accent hue per view, only on the primary operation and indicators tied to it. Color signals function, never decoration. Error red on a validation message is a state color, not a second accent.
- Text contrast ≥4.5:1 and control boundaries ≥3:1 against their background. Text on an accent fill must also reach APCA Lc 60, because WCAG 2 overrates dark text on saturated mid-tones: charcoal on a bright orange passes 4.5:1 yet reads weak. Use the label color paired with each accent and `--control-line` for control edges; `--line-grey` is for decorative hairlines only.
- Every control displays its current state at rest (slider position, toggle displacement, selected value visible). No hover-only affordances, no hidden gestures.
- One global corner radius (`4px`). Perfect circles only for 1:1 circular controls.
- No gradients, glassmorphism, shadow stacks, bounce animation, all-caps text, or weights above 500. Full list: `references/anti-patterns.md`.

## Reference files

- `references/tokens.md`: colors with contrast ratios, accent semantics and their Braun precedents, type scale, spacing, radius, shadow, motion, and a paste-ready CSS block. Read before writing any code.
- `references/components.md`: specs for buttons, toggles, sliders, inputs, cards, navigation, tables, icons, and feedback. Read when building or restyling a component.
- `references/anti-patterns.md`: the forbidden list. Read when reviewing a design.
- `references/checklist.md`: the final QA gate. Run at the end of every design.

## Scope

Output should be recognizably Braun but never skeuomorphic: no fake wood, speaker grilles, or dials that don't work as dials. The homage lives in the tokens and the discipline, not in props.
