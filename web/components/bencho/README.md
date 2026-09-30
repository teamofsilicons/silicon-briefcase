# Bencho blocks in Briefcase

These are adaptations of components explicitly offered by [Bencho](https://bencho.dev) through its public Code pane. Their MIT licence is preserved in `LICENSE.txt`: copyright (c) 2026 Lorenzo Cabra. The [licence page](https://bencho.dev/licence) permits commercial use and modification of the blocks and their Code-pane exports. Retrieved October 1, 2026.

The website's surrounding application, Bencho name/mark, photographs, and Maison Neue font are not part of this permission and are not included. Briefcase keeps its own branding and Arc theme tokens.

Components:

- **Create menu:** `create-menu.tsx` and `create-menu.module.css`. Original exports are preserved under `upstream/Create.*.txt`. See `README.create-menu.md` for integration details.
- **Upload dropzone:** adapted from [Bencho Upload dropzone](https://bencho.dev/blocks/upload-dropzone). Uses real controlled file selection, dropping and pasting while preserving its inhale, gulp, card and shake interactions. Domain upload handling remains with Briefcase, and actions compose Arc buttons. Original exports are preserved under `upstream/Upload.*.txt`.
- **Progress ticks:** `progress-ticks.tsx` and `progress-ticks.module.css`, adapted from Bencho's public `Progress` export. Preserves its 34-tick chart, percentage display and tick-height pattern, while replacing the demonstration's fixed value and hover preview with actual upload progress. The component adds a labelled progressbar and reduced-motion support. Original exports are preserved under `upstream/Progress.*.txt`.

The deployed public export bundle is `https://bencho.dev/assets/blocks-DFQ8THjh.js`; the website's Code pane extracts the component source and CSS from its `BLOCKS` export. This is a copy-source integration, not an npm package. Bencho's linked GitHub repository was unavailable during this retrieval, so the site's explicit component exports are the source of record.
