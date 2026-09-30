# Create menu integration

Source: Bencho's public **Create menu** Code-pane export, retrieved October 1, 2026. Component id `liq-create`, source name `Create`, public bundle `https://bencho.dev/assets/blocks-DFQ8THjh.js`. Original TypeScript and CSS are retained under `upstream/` with their explanatory comments. The MIT licence is in `LICENSE.txt`.

The adapted component keeps the measured label/pill width, overlapping 60 ms press and 120 ms sink, the original `LIQUID_STILL` spring (stiffness 420, damping 30, mass 0.5), one expanding surface, concentric corner calculation and per-row highlight. It replaces the demonstration's fixed square stage with a compact toolbar anchor and portaled panel. The open panel aligns to the trigger's right edge and extends downward, with collision handling that can move it above.

Changes for Briefcase:

- Items are real `{ id, label, icon, onSelect, disabled? }` commands. Callers own asynchronous command results and errors.
- Existing Radix menu primitives, also used by Arc, provide menu roles, focus management, disabled-item skipping, typeahead, Arrow/Home/End navigation, Escape and outside dismissal.
- The originating trigger receives focus before a selected command is invoked, so programmatically opened dialogs can restore it after closing.
- Motion imports use the already installed `motion/react` runtime. Reduced motion removes the press delay and size/row animations.
- Targets are 44 px high. Colors, typography and interactive states use Briefcase's Arc tokens, including the brand primary token set to `#1F5FB8`.
- CSS is local to this component. No site chrome, photographs, brand assets or licensed typeface are copied.
