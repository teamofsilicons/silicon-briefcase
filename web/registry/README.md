# Arc components in Briefcase

These components are installed from the [Arc public registry](https://uiarc.dev/r/registry.json) using the shadcn CLI. All installed items are free, open-source components under the MIT license reproduced in `LICENSE.txt`. Source: https://uiarc.dev/license. Retrieved September 30, 2026.

`components.json` registers `@uiarc` as `https://uiarc.dev/r/{name}.json`. The root layout imports `foundation.css` once. `lib/motion-tokens.ts` is the registry-provided re-export of `registry/motion-tokens.ts`.

Installed items: accordion, badge, breadcrumb, button, checkbox, copy-button, dialog, drawer, dropdown-menu, empty-state, file-dropzone, input, progress, search-field, segmented-control, select, skeleton, sortable-data-table, tabs, textarea, theme-switch, usage-meter.

The files preserve Arc's component implementation, CSS modules, accessibility behavior and motion tokens. Briefcase uses the components directly, or through adapters in `components/ui` that preserve existing domain callbacks and translate legacy props.

Small integration changes from the public source:

- Input, Textarea and Select accept an optional visible label. Existing associated HTML labels remain the accessible names, avoiding duplicate field labels.
- Select accepts `aria-label` and `aria-labelledby` for an existing compact, labelled control.
- Checkbox allows an external HTML label without overriding it with a generic accessible name.
- Registry sources use the current React `ComponentRef` type, explicit callback types and complete effect dependencies. The table formats arbitrary object data safely. Focused lint comments retain the accessible roles needed for custom animated visuals and responsive table semantics.
- CopyButton segments animated labels by grapheme for Unicode names; status output uses native output semantics. FileDropzone uses ordinary Motion transform hooks compatible with React Compiler.
- DropdownMenu supports a custom trigger, alignment and controlled open state. Arc still renders its menu, item highlighting, keyboard behavior and motion.

The optional Menubar component retains the previous Base UI implementation via `components/ui/legacy-dropdown-menu.tsx`. Arc's free action menu does not provide the nested/radio-menu API that Menubar requires. The Briefcase workspace uses Arc menus.

No Pro component source is included or reconstructed. Read the item documentation at `https://uiarc.dev/components/<item>/markdown` before extending a component. Reinstalling with `--overwrite` will replace the small integration changes listed above.
