# Anti-patterns (the forbidden list)

If any of these appear, the output is not Rams, however clean it looks. This list states the principles that tokens cannot carry (honesty, longevity, unobtrusiveness) as enforceable negatives.

## Color & contrast
- More than one accent hue on a view (error red marking a validation state is not an accent)
- Chroma on anything that is not an operation or its indicator (colored headings, colored icons, colored borders, tinted backgrounds)
- The same accent meaning different functions on different views
- Pure black `#000` or pure white `#FFF` as chassis (Braun neutrals are warm)
- Color as the only carrier of state
- Text under 4.5:1 or control boundaries under 3:1 against their background

## Surface & shape
- Gradients of any strength, glassmorphism, neumorphism, frosted blur
- Shadow stacks, colored glows, "elevation systems" with 5 levels
- Pill buttons, or any radius other than the global `4px` (perfect circles for 1:1 round controls excepted)
- Fake materials: wood, brushed metal, leather, speaker-grille textures, dials that don't turn

## Typography
- All-caps styling: `text-transform: uppercase`, small caps, letter-spaced capital headings (real acronyms keep their case)
- Weights ≥600, italics, decorative or serif display faces
- More than 2 font sizes in a zone or 4 on a page; any text above 32px
- Centered paragraphs

## Motion & behavior
- Bounce, spring, parallax, pulse, shimmer skeletons, hover scale >1.02
- Hover-only affordances; hidden gestures; controls that don't show current state
- Auto-playing carousels

## Honesty (principle 6, enforced)
- Fake progress bars, fake countdown timers, fake scarcity ("3 left!")
- Dark patterns: confirm-shaming, pre-checked boxes, buried unsubscribe
- Decorative "AI sparkle" icons implying magic where there is a function

## Longevity (principle 7, enforced)
- Any effect identifiable with a design season (glass 2021, gradient mesh 2023, etc.)
- Trend-driven asymmetry, brutalist noise, sticker-style illustration

## Excess (principle 10, enforced)
- Icon + label where one suffices
- Divider lines where spacing already separates
- A second CTA "just in case"
- Onboarding tooltips explaining what a visible label already says
