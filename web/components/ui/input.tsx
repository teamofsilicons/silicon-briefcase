'use client';

import {
  Input as ArcInput,
  type InputProps,
} from '@/registry/components/input/input';

/** Arc fields may use their own label or an existing Briefcase FieldLabel. */
function Input(props: InputProps & { ref?: React.Ref<HTMLInputElement> }) {
  return <ArcInput data-slot="input" {...props} />;
}

export { Input };
