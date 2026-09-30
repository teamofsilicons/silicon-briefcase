'use client';

import * as React from 'react';
import {
  Tabs as ArcTabs,
  TabsList as ArcTabsList,
  TabsTrigger as ArcTabsTrigger,
  TabsContent as ArcTabsContent,
} from '@/registry/components/tabs/tabs';
import { cva } from 'class-variance-authority';

const tabsListVariants = cva('', {
  variants: { variant: { default: '', line: '' } },
  defaultVariants: { variant: 'default' },
});
function Tabs(props: React.ComponentProps<typeof ArcTabs>) {
  return <ArcTabs data-slot="tabs" {...props} />;
}
function TabsList({
  variant: _variant,
  ...props
}: React.ComponentProps<typeof ArcTabsList> & {
  variant?: 'default' | 'line';
}) {
  return <ArcTabsList data-slot="tabs-list" {...props} />;
}
function TabsTrigger(props: React.ComponentProps<typeof ArcTabsTrigger>) {
  return <ArcTabsTrigger data-slot="tabs-trigger" {...props} />;
}
function TabsContent(props: React.ComponentProps<typeof ArcTabsContent>) {
  return <ArcTabsContent data-slot="tabs-content" {...props} />;
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };
