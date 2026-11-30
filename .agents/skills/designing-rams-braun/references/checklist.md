# Final QA: the ten principles, made checkable

Run after the subtraction pass. Every item must pass. The principles are the verdict; the tokens got you here.

1. **Innovative**: Did the layout come from this content's functional grouping, or was a template filled in? Zones must map 1:1 to real task groups.
2. **Useful**: Can every element on screen answer "what task do I serve"? Anything that only answers "I look nice" was missed in the subtraction pass.
3. **Aesthetic**: Is ≥95% of the surface neutral? Does every gap come from a spacing role, with one density per screen or container?
4. **Understandable**: Is every control's state visible at rest, without hover or interaction? Would a first-time user know what the accent element does within one second? Does every text pass 4.5:1 and every control boundary 3:1 against its background?
5. **Unobtrusive**: Does chroma appear only on the primary operation, its indicators, and error states? Does nothing animate without a user cause?
6. **Honest**: No fake progress, no manufactured urgency, no dark patterns, no implied capabilities the product lacks?
7. **Long-lasting**: Nothing from the anti-patterns longevity list? Would this screen look reasonable in 1995 and 2035?
8. **Thorough down to the last detail**: One radius everywhere? All UI text lowercase, with acronyms and names kept in their case? Tabular numerals on every figure? Hairlines exactly 1px? Does each accent mean the same function on every view?
9. **Environmentally friendly** (screen translation): Do system-font fallbacks work? No multi-MB hero media? Does motion respect `prefers-reduced-motion`?
10. **As little design as possible**: Was the subtraction pass actually run? Try removing one more element now; if nothing breaks, remove it and run this list again.
