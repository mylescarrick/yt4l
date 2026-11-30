# Components

Every component follows one law from Braun hardware: the control's form displays its state at rest. If you must interact to learn the state, the component is wrong.

## Buttons

- Shape: rectangle with `--radius`, or a perfect circle (1:1) for icon-only controls, the round Braun key.
- Height `40px` (visual) with ≥44px hit area. Horizontal padding `16px`.
- Label: lowercase, `13–15px`, weight 500.
- Variants:
  - primary (at most one per view): fill `var(--accent)`, text `var(--on-accent)`.
  - standard: fill `--charcoal`, text `--chassis-white` (light mode), the black key.
  - quiet: transparent, `1px` `--control-line` border, text `--charcoal`.
- Pressed state: translate `1px` down, like a key travelling. Keep fill and label colors unchanged so contrast holds. No glow, no ripple.
- Never: pills, gradient fills, icons purely for decoration beside the label.

## Toggle / switch

- Physical metaphor: track `36×20px` with `1px` `--control-line` border and `4px` radius (not a pill), thumb `16×16px` with `--radius`, displacing left or right.
- State is shown by displacement plus a text label ("on"/"off" or the actual value), never by color alone. Accent may reinforce the on-state only if this toggle is the view's primary operation.

## Slider

- Track: `2px`, `--control-line`. Filled portion: `--charcoal` (accent only if primary).
- Thumb: `16px` circle or `8×20px` rectangular tab (the Braun fader).
- Tick marks at meaningful stops (`1px × 6px` hairlines) with `11px` labels at the extremes. A slider without a visible scale is decoration, not an instrument.
- Current value always rendered as text near the control, with tabular numerals.

## Inputs & forms

- Field: `--chassis-warm` fill, `1px` `--control-line` border, `--radius`, height `40px`, padding `0 12px`.
- Label above the field, `13px`, lowercase, `--text-secondary`. Never placeholder-as-label.
- Focus: border becomes `--charcoal`, plus a `2px` offset outline in `--charcoal`. No colored glow.
- Validation: message in `--signal-red` text (`--error-on-dark` in dark mode) plus a `1px` border in the same color. Error red is a state color, not an accent, so it may appear alongside the view's accent. No shaking, no icons raining down.

## Cards / panels

- Fill `--chassis-white` on a `--chassis-warm` page (or the inverse), `1px` `--line-grey` hairline, `--radius`, padding `--space-group`, no shadow at rest.
- A card is one functional zone. If a card contains two unrelated functions, split it.

## Navigation

- Flat horizontal or left-rail list, lowercase, `13–15px`.
- Active item: `2px` `--charcoal` underline or left bar. Use the accent only if navigation is the view's primary operation, which it almost never is.
- Keep navigation visible when space allows; use a menu button only when it does not fit.

## Tables / data

- Hairline row separators only (no zebra stripes, no vertical lines).
- Header row: `13px`, lowercase, `--text-secondary`, weight 500.
- Numerals right-aligned, tabular. Row height `44px`.

## Icons

- Geometric, single stroke weight (`1.5px`), squared terminals, monochrome `--charcoal`.
- An icon exists only when it replaces a label or marks a function. No decorative icon next to every heading. No emoji in UI.

## Empty states / feedback

- Short, honest text: "no recordings yet". No illustrations, no mascots.
- Progress: a determinate hairline bar when the progress is knowable; plain "working…" text when it is not. Never a fake percentage.
