import type { FilterChip, FilterField } from "@teamofsilicons/silicon-ui/filter-toolbar";

export const fileFields = [
  {
    id: "type", label: "Type",
    options: [
      { value: "is:folder", label: "Folders" },
      { value: "is:image", label: "Images" },
      { value: "is:document", label: "Documents" },
    ],
  },
  {
    id: "status", label: "Status",
    options: [
      { value: "is:self-destruct", label: "Self-destructing" },
      { value: "is:expiring", label: "Expiring shares" },
    ],
  },
] satisfies FilterField[];

/** Silicon UI returns the visible label. Only send the corresponding Briefcase predicates, in field order. */
export function fileFilterQuery(filters: FilterChip[]): string {
  return fileFields.map(field => {
    const chip = filters.find(filter => filter.id === field.id);
    return field.options.find(option => option.label === chip?.value)?.value;
  }).filter(Boolean).join(" ");
}
