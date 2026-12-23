"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { Map as MapIcon, ListChecks, MessageSquare, Wallet, CalendarDays, Search } from "lucide-react";
import { SPRING_POP } from "@/lib/motion";
import { TodayPill } from "./TodayPill";
import { InsightsBell } from "./InsightsBell";
import { TripSelector } from "./TripSelector";

const tabs = [
  { href: "/map",      label: "MAP",      Icon: MapIcon },
  { href: "/calendar", label: "CALENDAR", Icon: CalendarDays },
  { href: "/tasks",    label: "TASKS",    Icon: ListChecks },
  { href: "/budget",   label: "BUDGET",   Icon: Wallet },
  { href: "/research", label: "RESEARCH", Icon: Search },
  { href: "/chat",     label: "CHAT",     Icon: MessageSquare },
];

export function TabBar() {
  const pathname = usePathname();
  return (
    <nav className="sticky top-0 z-40 border-b border-line bg-bg-base/80 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-2 gap-y-2 px-4 py-2.5 md:px-6 xl:flex-nowrap">
        <div className="flex min-w-0 flex-1 items-center gap-3 xl:flex-none">
          <Link
            href="/"
            title="Trip overview"
            className="flex items-center gap-2 rounded-md font-mono text-sm tracking-[.18em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cyan/40"
          >
            <span className="inline-block h-2 w-2 rounded-full bg-accent-cyan animate-pulseSoft" />
            <span className="text-text">SOL</span>
          </Link>
          <TripSelector />
        </div>
        <ul className="order-last flex w-full items-center justify-between gap-1 xl:order-none xl:w-auto">
          {tabs.map(({ href, label, Icon }) => {
            const active = pathname === href || pathname.startsWith(href + "/");
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-label={label}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex items-center gap-2 rounded-md px-3 py-1.5 font-mono text-xs tracking-[.14em] transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cyan/40",
                    // Ink does the talking; cyan is reserved for the
                    // indicator hairline below (interaction, not decoration).
                    active
                      ? "text-text"
                      : "text-text-dim hover:bg-bg-hover hover:text-text"
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="tab-indicator"
                      transition={SPRING_POP}
                      className="absolute inset-0 rounded-md border border-line-focus bg-bg-hover"
                      aria-hidden
                    >
                      {/* Cyan hairline that rides with the pill. */}
                      <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-accent-cyan" />
                    </motion.span>
                  )}
                  <Icon className="relative h-3.5 w-3.5" />
                  <span className="relative hidden md:inline">{label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-1.5">
          <TodayPill />
          <InsightsBell />
        </div>
      </div>
    </nav>
  );
}
