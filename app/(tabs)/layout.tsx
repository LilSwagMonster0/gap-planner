// Sizes against the root layout's h-dvh flex chain (see app/layout.tsx) —
// no hardcoded TabBar height, so scroll regions stay correct if the bar
// wraps or changes padding.
export default function TabsLayout({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-0 flex-col">{children}</div>;
}
