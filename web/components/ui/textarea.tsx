'use client';

import {
  Textarea as ArcTextarea,
  type TextareaProps,
} from '@/registry/components/textarea/textarea';

function Textarea(
  props: TextareaProps & { ref?: React.Ref<HTMLTextAreaElement> },
) {
  return <ArcTextarea data-slot="textarea" {...props} />;
}

export { Textarea };
